import mongoose from "mongoose";
import User from "../models/User.js";
import Profile from "../models/profileSchema.js";
import Preferences from "../models/Preferences.js";
import Interaction from "../models/Interaction.js";
import Match from "../models/Match.js";
import ChatThread from "../models/chatThread.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import axios from "axios";
import { sendSms } from "../services/twilioService.js";
import { calculateAge, formatDistance } from "../utils/helper.js";
import { getPresignedUrl, getPresignedUrls, getProfileImageUrls } from "../services/s3_Service.js";
import { getBlockedProfileIds } from "../utils/blockHelper.js";
import env from "../config/env.js";

const MIN_DISTANCE = 0.1;
const MAX_DISTANCE = 100;
const DEFAULT_DISTANCE = 5;
const PROFILE_LIMIT = 20;
const ONLINE_WINDOW = 5 * 60 * 1000;
const PAGE_SIZE = 10;

export const handleGetProfiles_v2 = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) return sendRes(res, 401, false, "Authentication required");
    if (!mongoose.Types.ObjectId.isValid(id)) return sendRes(res, 400, false, "Invalid user ID");

    const {
      minAge,
      maxAge,
      distance = DEFAULT_DISTANCE,
      onlyOnline = false,
      onlyVerified = false,
      page = 1,
      limit = PROFILE_LIMIT,
    } = req.body || {};
    // advance filter
    const { interests, lookingFor, gender, height, profession, reallyInto, drinking, smoking, workout } = req.body.advanced || {};
    console.log("advance:", req?.body?.advanced);

    const userId = new mongoose.Types.ObjectId(id);

    // Parse and validate pagination parameters
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageLimit = Math.max(1, Math.min(Number(limit) || PROFILE_LIMIT, 50));
    const skip = (pageNumber - 1) * pageLimit;

    // Validate distance
    let searchDistance = Number(distance);

    if (!Number.isFinite(searchDistance)) {
      searchDistance = DEFAULT_DISTANCE;
    }

    searchDistance = Math.max(MIN_DISTANCE, Math.min(searchDistance, MAX_DISTANCE));

    // Get current user's profile and location
    const currentProfile = await Profile.findOne({ userId })
      .select("location _id")
      .lean();

    if (!currentProfile?.location?.coordinates?.length) {
      return sendRes(res, 400, false, "Please update your location first");
    }

    const excludeProfiles = await getBlockedProfileIds(currentProfile._id);
    // Client-seen profile IDs allow authenticated Discover to continue where
    // the client left off after guest browsing or an app restart.
    const requestedExclusions = req.body?.excludeProfileIds;
    if (requestedExclusions !== undefined && (!Array.isArray(requestedExclusions)
      || requestedExclusions.length > 200
      || requestedExclusions.some((profileId) => !mongoose.Types.ObjectId.isValid(profileId)))) {
      return sendRes(res, 400, false, "excludeProfileIds must contain at most 200 valid profile IDs");
    }
    const clientExcludedProfiles = (requestedExclusions || []).map((profileId) => new mongoose.Types.ObjectId(profileId));
    const allExcludedProfiles = [...new Map(
      [...excludeProfiles, ...clientExcludedProfiles].map((profileId) => [String(profileId), profileId]),
    ).values()];

    const [longitude, latitude] = currentProfile.location.coordinates;

    // Base profile filters for $geoNear stage
    const geoQuery = {
      _id: { 
        $ne: currentProfile._id,
        // [DEPRECATED] The original discovery filter excluded only blocked profiles.
        // ...(excludeProfiles?.length ? { $nin: excludeProfiles } : {}),
        ...(allExcludedProfiles.length ? { $nin: allExcludedProfiles } : {}),
      }, // Exclude self
      status: "active",
    };

    // Gender filter
    if (gender) {
      const genders = Array.isArray(gender) ? gender : [gender];

      if (genders.length) {
        geoQuery.gender = { $in: genders };
      }
    }

    // Age filter validation & configuration
    if (minAge !== undefined || maxAge !== undefined) {
      const minAgeNumber = Number(minAge);
      const maxAgeNumber = Number(maxAge);

      if (
        minAge !== undefined &&
        (!Number.isFinite(minAgeNumber) || minAgeNumber < 18)
      ) {
        return sendRes(res, 400, false, "Invalid minimum age");
      }

      if (
        maxAge !== undefined &&
        (!Number.isFinite(maxAgeNumber) || maxAgeNumber < 18)
      ) {
        return sendRes(res, 400, false, "Invalid maximum age");
      }

      if (
        minAge !== undefined &&
        maxAge !== undefined &&
        minAgeNumber > maxAgeNumber
      ) {
        return sendRes(res, 400, false, "Minimum age cannot exceed maximum age");
      }

      const dobQuery = {};
      const today = new Date();

      if (minAge !== undefined) {
        const maxDob = new Date(today);
        maxDob.setFullYear(today.getFullYear() - minAgeNumber);
        dobQuery.$lte = maxDob;
      }

      if (maxAge !== undefined) {
        const minDob = new Date(today);
        minDob.setFullYear(today.getFullYear() - maxAgeNumber - 1);
        minDob.setDate(minDob.getDate() + 1);
        dobQuery.$gte = minDob;
      }

      geoQuery.dob = dobQuery;
    }

    const onlineSince = new Date(Date.now() - ONLINE_WINDOW);

    // Build the scalable aggregation pipeline using database-level anti-joins for exclusion
    const pipeline = [
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          key: "location",
          distanceField: "distance",
          maxDistance: searchDistance * 1000,
          spherical: true,
          query: geoQuery,
        },
      },
      // Scalable Anti-Join Lookup to exclude already interacted or mutually rejected profiles
      {
        $lookup: {
          from: "interactions",
          let: { targetProfileId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $or: [
                    // Exclude profiles the current user has already acted on (like, superlike, reject)
                    {
                      $and: [
                        { $eq: ["$fromUserId", currentProfile._id] },
                        { $eq: ["$toUserId", "$$targetProfileId"] },
                      ],
                    },
                    // Exclude profiles that rejected the current user (mutual exclusion)
                    {
                      $and: [
                        { $eq: ["$fromUserId", "$$targetProfileId"] },
                        { $eq: ["$toUserId", currentProfile._id] },
                        { $eq: ["$type", "reject"] },
                      ],
                    },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: "interactionCheck",
        },
      },
      // Filter out candidates that have a matched interaction record
      {
        $match: {
          interactionCheck: { $size: 0 },
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "userId",
          foreignField: "_id",
          as: "user",
        },
      },
      {
        $unwind: "$user",
      },
      {
        $match: {
          "user.status": "active",
        },
      },
    ];

    // Online filter
    if (onlyOnline === true || onlyOnline === "true") {
      pipeline.push({
        $match: {
          "user.lastActiveAt": {
            $gte: onlineSince,
          },
        },
      });
    }

    // Verified filter
    if (onlyVerified === true || onlyVerified === "true") {
      pipeline.push({
        $match: {
          $or: [
            { "user.isPhoneVerified": true },
            { "user.isEmailVerified": true },
          ],
        },
      });
    }

    pipeline.push(
      {
        $project: {
          _id: 1,
          userId: 1,
          images: 1,
          imageVariants: 1,
          fullName: 1,
          dob: 1,
          gender: 1,
          height: 1,
          location: 1,
          profession: 1,
          professionDetails: 1,
          interests: 1,
          lookingFor: 1,
          whatImReallyInto: 1,
          lifestyle: 1,
          prompts: 1,
          distance: 1,
          isOnline: {
            $gte: ["$user.lastActiveAt", onlineSince],
          },
          isVerified: {
            $or: [
              "$user.isPhoneVerified",
              "$user.isEmailVerified",
            ],
          },
        },
      },
      {
        $skip: skip,
      },
      {
        $limit: pageLimit,
      }
    );

    const profiles = await Profile.aggregate(pipeline);

    // Attach signed URLs and format details for each profile
    const formattedProfiles = await Promise.all(
      profiles.map(async (profile) => {
        const images = Array.isArray(profile.images) && profile.images.length > 0
          ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
          : [];
        // Legacy original-only URL path retained for rollback/reference.
        // const images = await getPresignedUrls({ keys: profile.images });

        const distanceVal = Number(profile.distance || 0);
        const age = profile.dob ? calculateAge(profile.dob) : null;

        return {
          id: profile._id,
          userId: profile.userId,
          fullName: profile.fullName,
          dob: profile.dob,
          age,
          distance: Number(distanceVal.toFixed(1)),
          display_distance: formatDistance(distanceVal),
          online: Boolean(profile.isOnline),
          profileVerified: Boolean(profile.isVerified),
          interests: profile.interests || [],
          images,
        };
      })
    );

    return sendRes(res, 200, true, "Profiles fetched successfully", {
      profiles: formattedProfiles,
      count: formattedProfiles.length,
      page: pageNumber,
      limit: pageLimit,
      hasMore: formattedProfiles.length === pageLimit,
      distance: searchDistance,
      maxDistance: MAX_DISTANCE,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch profiles"
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

const MAX_FILTER_VALUES = 20;

// Filter label -> values stored in profile.lookingFor
const RELATIONSHIP_GOAL_MAP = {
  "Long-term": ["Long-term partner", "A serious relationship"],
  "Short-term": ["Someone to date"],
  "Casual": ["Something casual"],
  "Friendship": ["New friends"],
  "Marriage": ["Marriage"],
  "Not sure yet": ["Not sure yet"],
};

// Accepts a string or array and always returns a clean array of unique strings.
// Dropping non-strings also blocks NoSQL operator injection like { $ne: null }.
const toStringArray = (value) => {
  const list = Array.isArray(value)
    ? value
    : value !== undefined && value !== null
      ? [value]
      : [];

  return [
    ...new Set(
      list
        .filter((item) => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    ),
  ].slice(0, MAX_FILTER_VALUES);
};

// "Prefer not to say" -> "prefer-not-to-say" (matches how the profile is saved)
const toSlug = (value) => value.toLowerCase().replace(/\s+/g, "-");

// Builds Mongo conditions from the advanced filters.
// Values inside one filter are OR ($in). Different filters are AND.
// Empty or missing filter means "Any" and is skipped.
const buildAdvancedConditions = (advanced = {}) => {
  const conditions = [];

  const addIn = (field, values) => {
    if (values.length) conditions.push({ [field]: { $in: values } });
  };

  addIn("gender", toStringArray(advanced.gender).map(toSlug));
  addIn("profession", toStringArray(advanced.profession).map(toSlug));
  addIn("height", toStringArray(advanced.height));
  addIn("interests", toStringArray(advanced.interests));
  addIn("lookingFor", toStringArray(advanced.lookingFor));
  addIn("whatImReallyInto", toStringArray(advanced.reallyInto));
  addIn("lifestyle.drinking", toStringArray(advanced.drinking));
  addIn("lifestyle.smoking", toStringArray(advanced.smoking));
  addIn("lifestyle.workout", toStringArray(advanced.workout));

  // relationshipGoal is stored in profile.lookingFor under different labels
  const goalValues = [
    ...new Set(
      toStringArray(advanced.relationshipGoal).flatMap(
        (goal) => RELATIONSHIP_GOAL_MAP[goal] || []
      )
    ),
  ];
  addIn("lookingFor", goalValues);

  // "languages" is ignored: there is no languages field in the Profile schema.

  return conditions;
};

export const handleGetProfiles = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) return sendRes(res, 401, false, "Authentication required");
    if (!mongoose.Types.ObjectId.isValid(id)) return sendRes(res, 400, false, "Invalid user ID");

    const {
      minAge,
      maxAge,
      distance = DEFAULT_DISTANCE,
      onlyOnline = false,
      onlyVerified = false,
      page = 1,
      limit = PROFILE_LIMIT,
    } = req.body || {};

    // Advanced filters (each value is an array of strings)
    const advanced =
      req.body?.advanced && typeof req.body.advanced === "object"
        ? req.body.advanced
        : {};

    const userId = new mongoose.Types.ObjectId(id);

    // Parse and validate pagination parameters
    const pageNumber = Math.max(1, Number(page) || 1);
    const pageLimit = Math.max(1, Math.min(Number(limit) || PROFILE_LIMIT, 50));
    const skip = (pageNumber - 1) * pageLimit;

    // Validate distance
    let searchDistance = Number(distance);

    if (!Number.isFinite(searchDistance)) {
      searchDistance = DEFAULT_DISTANCE;
    }

    searchDistance = Math.max(MIN_DISTANCE, Math.min(searchDistance, MAX_DISTANCE));

    // Get current user's profile and location
    const currentProfile = await Profile.findOne({ userId })
      .select("location _id")
      .lean();

    if (!currentProfile?.location?.coordinates?.length) {
      return sendRes(res, 400, false, "Please update your location first");
    }

    const excludeProfiles = await getBlockedProfileIds(currentProfile._id);
    // Client-seen profile IDs let Discover skip profiles already shown during
    // guest browsing and after an app restart.
    const requestedExclusions = req.body?.excludeProfileIds;
    if (requestedExclusions !== undefined && (!Array.isArray(requestedExclusions)
      || requestedExclusions.length > 200
      || requestedExclusions.some((profileId) => !mongoose.Types.ObjectId.isValid(profileId)))) {
      return sendRes(res, 400, false, "excludeProfileIds must contain at most 200 valid profile IDs");
    }
    const clientExcludedProfiles = (requestedExclusions || []).map((profileId) => new mongoose.Types.ObjectId(profileId));
    const allExcludedProfiles = [...new Map(
      [...excludeProfiles, ...clientExcludedProfiles].map((profileId) => [String(profileId), profileId]),
    ).values()];

    const [longitude, latitude] = currentProfile.location.coordinates;

    // Base profile filters for $geoNear stage
    const geoQuery = {
      _id: {
        $ne: currentProfile._id,
        // [DEPRECATED] The original discovery filter excluded only blocked profiles.
        // ...(excludeProfiles?.length ? { $nin: excludeProfiles } : {}),
        ...(allExcludedProfiles.length ? { $nin: allExcludedProfiles } : {}),
      }, // Exclude self
      status: "active",
    };

    // Advanced filters
    const advancedConditions = buildAdvancedConditions(advanced);

    if (advancedConditions.length) {
      geoQuery.$and = advancedConditions;
    }

    // Age filter validation & configuration
    if (minAge !== undefined || maxAge !== undefined) {
      const minAgeNumber = Number(minAge);
      const maxAgeNumber = Number(maxAge);

      if (
        minAge !== undefined &&
        (!Number.isFinite(minAgeNumber) || minAgeNumber < 18)
      ) {
        return sendRes(res, 400, false, "Invalid minimum age");
      }

      if (
        maxAge !== undefined &&
        (!Number.isFinite(maxAgeNumber) || maxAgeNumber < 18)
      ) {
        return sendRes(res, 400, false, "Invalid maximum age");
      }

      if (
        minAge !== undefined &&
        maxAge !== undefined &&
        minAgeNumber > maxAgeNumber
      ) {
        return sendRes(res, 400, false, "Minimum age cannot exceed maximum age");
      }

      const dobQuery = {};
      const today = new Date();

      if (minAge !== undefined) {
        const maxDob = new Date(today);
        maxDob.setFullYear(today.getFullYear() - minAgeNumber);
        dobQuery.$lte = maxDob;
      }

      if (maxAge !== undefined) {
        const minDob = new Date(today);
        minDob.setFullYear(today.getFullYear() - maxAgeNumber - 1);
        minDob.setDate(minDob.getDate() + 1);
        dobQuery.$gte = minDob;
      }

      geoQuery.dob = dobQuery;
    }

    const onlineSince = new Date(Date.now() - ONLINE_WINDOW);

    // Build the scalable aggregation pipeline using database-level anti-joins for exclusion
    const pipeline = [
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          key: "location",
          distanceField: "distance",
          maxDistance: searchDistance * 1000,
          spherical: true,
          query: geoQuery,
        },
      },
      // Scalable Anti-Join Lookup to exclude already interacted or mutually rejected profiles
      {
        $lookup: {
          from: "interactions",
          let: { targetProfileId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $or: [
                    // Exclude profiles the current user has already acted on (like, superlike, reject)
                    {
                      $and: [
                        { $eq: ["$fromUserId", currentProfile._id] },
                        { $eq: ["$toUserId", "$$targetProfileId"] },
                      ],
                    },
                    // Exclude profiles that rejected the current user (mutual exclusion)
                    {
                      $and: [
                        { $eq: ["$fromUserId", "$$targetProfileId"] },
                        { $eq: ["$toUserId", currentProfile._id] },
                        { $eq: ["$type", "reject"] },
                      ],
                    },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: "interactionCheck",
        },
      },
      // Filter out candidates that have a matched interaction record
      {
        $match: {
          interactionCheck: { $size: 0 },
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "userId",
          foreignField: "_id",
          as: "user",
        },
      },
      {
        $unwind: "$user",
      },
      {
        $match: {
          "user.status": "active",
        },
      },
    ];

    // Online filter
    if (onlyOnline === true || onlyOnline === "true") {
      pipeline.push({
        $match: {
          "user.lastActiveAt": {
            $gte: onlineSince,
          },
        },
      });
    }

    // Verified filter
    if (onlyVerified === true || onlyVerified === "true") {
      pipeline.push({
        $match: {
          $or: [
            { "user.isPhoneVerified": true },
            { "user.isEmailVerified": true },
          ],
        },
      });
    }

    pipeline.push(
      {
        $project: {
          _id: 1,
          userId: 1,
          images: 1,
          imageVariants: 1,
          fullName: 1,
          dob: 1,
          gender: 1,
          height: 1,
          location: 1,
          profession: 1,
          professionDetails: 1,
          interests: 1,
          lookingFor: 1,
          whatImReallyInto: 1,
          lifestyle: 1,
          prompts: 1,
          distance: 1,
          isOnline: {
            $gte: ["$user.lastActiveAt", onlineSince],
          },
          isVerified: {
            $or: [
              "$user.isPhoneVerified",
              "$user.isEmailVerified",
            ],
          },
        },
      },
      {
        $skip: skip,
      },
      {
        $limit: pageLimit,
      }
    );

    const profiles = await Profile.aggregate(pipeline);

    // Attach signed URLs and format details for each profile
    const formattedProfiles = await Promise.all(
      profiles.map(async (profile) => {
        const images = Array.isArray(profile.images) && profile.images.length > 0
          ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
          : [];
        // Legacy original-only URL path retained for rollback/reference.
        // const images = await getPresignedUrls({ keys: profile.images });

        const distanceVal = Number(profile.distance || 0);
        const age = profile.dob ? calculateAge(profile.dob) : null;

        return {
          id: profile._id,
          userId: profile.userId,
          fullName: profile.fullName,
          dob: profile.dob,
          age,
          distance: Number(distanceVal.toFixed(1)),
          display_distance: formatDistance(distanceVal),
          online: Boolean(profile.isOnline),
          profileVerified: Boolean(profile.isVerified),
          interests: profile.interests || [],
          images,
        };
      })
    );

    return sendRes(res, 200, true, "Profiles fetched successfully", {
      profiles: formattedProfiles,
      count: formattedProfiles.length,
      page: pageNumber,
      limit: pageLimit,
      hasMore: formattedProfiles.length === pageLimit,
      distance: searchDistance,
      maxDistance: MAX_DISTANCE,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch profiles"
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleGetSingleProfile_ = async (req, res) => {
  try {
    const {profileId} = req.params;
    const userId = req.user?.id;

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return sendRes(res, 401, false, "Unauthorized");
    }

    if (!profileId || !mongoose.Types.ObjectId.isValid(profileId)) {
      return sendRes(res, 400, false, "Invalid profile id");
    }

    const currentProfile = await Profile.findOne({
      userId,
      status: "active",
    })
      .select("location")
      .lean();

    if (!currentProfile?.location?.coordinates?.length) {
      return sendRes(res, 400, false, "Your location is not available");
    }

    const [longitude, latitude] = currentProfile.location.coordinates;

    const profiles = await Profile.aggregate([
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          key: "location",
          distanceField: "distanceMeters",
          spherical: true,
          query: {
            _id: new mongoose.Types.ObjectId(profileId),
            status: "active",
            userId: {
              $ne: new mongoose.Types.ObjectId(userId),
            },
          },
        },
      },
      {
        $lookup: {
          from: User.collection.name,
          localField: "userId",
          foreignField: "_id",
          pipeline: [
            {
              $match: {
                status: "active",
              },
            },
            {
              $project: {
                socketId: 1,
              },
            },
          ],
          as: "user",
        },
      },
      {
        $unwind: "$user",
      },
      {
        $addFields: {
          age: {
            $cond: [
              {$ne: ["$dob", null]},
              {
                $dateDiff: {
                  startDate: "$dob",
                  endDate: "$$NOW",
                  unit: "year",
                },
              },
              null,
            ],
          },
          distance: {
            $divide: ["$distanceMeters", 1000],
          },
        },
      },
      {
        $project: {
          userId: 1,
          images: 1,
          imageVariants: 1,
          fullName: 1,
          about: 1,
          dob: 1,
          gender: 1,
          height: 1,
          profession: 1,
          professionDetails: 1,
          interests: 1,
          lookingFor: 1,
          whatImReallyInto: 1,
          lifestyle: 1,
          prompts: 1,
          profileVerified: 1,
          age: 1,
          distance: 1,
          "user.socketId": 1,
        },
      },
    ]);

    const profile = profiles[0];

    if (!profile) {
      return sendRes(res, 404, false, "Profile not found");
    }

    const images = Array.isArray(profile.images)
      ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
      : [];
    // Legacy original-only URL path retained for rollback/reference.
    // const images = await getPresignedUrls({ keys: profile.images });

    const distance = Number(profile.distance || 0);

    const online = Boolean(
      profile.user?.socketId &&
        profile.user.socketId.trim(),
    );

    return sendRes(
      res,
      200,
      true,
      "Profile fetched successfully",
      {
        id: profile._id,
        userId: profile.userId,
        fullName: profile.fullName,
        about: profile.about,
        dob: profile.dob,
        age: profile.age,
        gender: profile.gender,
        height: profile.height,
        profession: profile.profession,
        professionDetails: profile.professionDetails,
        interests: profile.interests,
        lookingFor: profile.lookingFor,
        whatImReallyInto: profile.whatImReallyInto,
        lifestyle: profile.lifestyle,
        prompts: profile.prompts,
        images,
        profileVerified: Boolean(profile.profileVerified),
        online,
        distance: Number(distance.toFixed(1)),
        display_distance: formatDistance(distance),
      },
    );
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch single profile",
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

const getRelationship = ({ match, myInteraction, theirInteraction, thread }) => {
  // Active match -> unmatch + chat
  if (match?.status === "active") {
    const actions = ["unmatch"];
    if (thread?.status !== "blocked") actions.push("chat");

    return { current_status: "matched", actions };
  }

  // Previously unmatched: start fresh, ignore old interactions
  if (match?.status === "unmatched") {
    return { current_status: "none", actions: ["super_like", "reject"] };
  }

  // I already acted on them
  if (myInteraction) {
    if (myInteraction.type === "like") {
      return { current_status: "liked", actions: [] };
    }
    if (myInteraction.type === "superlike") {
      return { current_status: "super_liked", actions: [] };
    }
    if (myInteraction.type === "reject") {
      return { current_status: "rejected", actions: ["like"] };
    }
  }

  // They liked me (their rejects are intentionally ignored so they never leak)
  if (theirInteraction?.type === "like") {
    return { current_status: "liked_you", actions: ["accept", "reject"] };
  }
  if (theirInteraction?.type === "superlike") {
    return { current_status: "super_liked_you", actions: ["accept", "reject"] };
  }

  // Unknown
  return { current_status: "none", actions: ["super_like", "like", "reject"] };
};

export const handleGetSingleProfile = async (req, res) => {
  try {
    const { profileId } = req.params;
    const userId = req.user?.id;

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return sendRes(res, 401, false, "Unauthorized");
    }

    if (!profileId || !mongoose.Types.ObjectId.isValid(profileId)) {
      return sendRes(res, 400, false, "Invalid profile id");
    }

    const currentProfile = await Profile.findOne({
      userId,
      status: "active",
    })
      .select("_id location")
      .lean();

    if (!currentProfile?.location?.coordinates?.length) {
      return sendRes(res, 400, false, "Your location is not available");
    }

    const [longitude, latitude] = currentProfile.location.coordinates;

    const profiles = await Profile.aggregate([
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          key: "location",
          distanceField: "distanceMeters",
          spherical: true,
          query: {
            _id: new mongoose.Types.ObjectId(profileId),
            status: "active",
            userId: {
              $ne: new mongoose.Types.ObjectId(userId),
            },
          },
        },
      },
      {
        $lookup: {
          from: User.collection.name,
          localField: "userId",
          foreignField: "_id",
          pipeline: [
            {
              $match: {
                status: "active",
              },
            },
            {
              $project: {
                socketId: 1,
              },
            },
          ],
          as: "user",
        },
      },
      {
        $unwind: "$user",
      },
      {
        $addFields: {
          age: {
            $cond: [
              { $ne: ["$dob", null] },
              {
                $dateDiff: {
                  startDate: "$dob",
                  endDate: "$$NOW",
                  unit: "year",
                },
              },
              null,
            ],
          },
          distance: {
            $divide: ["$distanceMeters", 1000],
          },
        },
      },
      {
        $project: {
          userId: 1,
          images: 1,
          imageVariants: 1,
          fullName: 1,
          about: 1,
          dob: 1,
          gender: 1,
          height: 1,
          profession: 1,
          professionDetails: 1,
          interests: 1,
          lookingFor: 1,
          whatImReallyInto: 1,
          lifestyle: 1,
          prompts: 1,
          profileVerified: 1,
          age: 1,
          distance: 1,
          "user.socketId": 1,
        },
      },
    ]);

    const profile = profiles[0];

    if (!profile) {
      return sendRes(res, 404, false, "Profile not found");
    }

    // Interactions and match are keyed by Profile ids
    const myProfileId = currentProfile._id;
    const opponentProfileId = profile._id;

    const [myInteraction, theirInteraction, match] = await Promise.all([
      Interaction.findOne({
        fromUserId: myProfileId,
        toUserId: opponentProfileId,
      })
        .select("type")
        .lean(),

      Interaction.findOne({
        fromUserId: opponentProfileId,
        toUserId: myProfileId,
      })
        .select("type")
        .lean(),

      Match.findOne({
        $or: [
          { userOneId: myProfileId, userTwoId: opponentProfileId },
          { userOneId: opponentProfileId, userTwoId: myProfileId },
        ],
      })
        .select("_id status")
        .lean(),
    ]);

    let thread = null;

    if (match?.status === "active") {
      thread = await ChatThread.findOne({ matchId: match._id })
        .select("_id status")
        .lean();
    }

    const { current_status, actions } = getRelationship({
      match,
      myInteraction,
      theirInteraction,
      thread,
    });

    const images = Array.isArray(profile.images)
      ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
      : [];
    // Legacy original-only URL path retained for rollback/reference.
    // const images = await getPresignedUrls({ keys: profile.images });

    const distance = Number(profile.distance || 0);

    const online = Boolean(
      profile.user?.socketId && profile.user.socketId.trim(),
    );

    return sendRes(res, 200, true, "Profile fetched successfully", {
      id: profile._id,
      userId: profile.userId,
      fullName: profile.fullName,
      about: profile.about,
      dob: profile.dob,
      age: profile.age,
      gender: profile.gender,
      height: profile.height,
      profession: profile.profession,
      professionDetails: profile.professionDetails,
      interests: profile.interests,
      lookingFor: profile.lookingFor,
      whatImReallyInto: profile.whatImReallyInto,
      lifestyle: profile.lifestyle,
      prompts: profile.prompts,
      images,
      profileVerified: Boolean(profile.profileVerified),
      online,
      distance: Number(distance.toFixed(1)),
      display_distance: formatDistance(distance),

      // relationship with the viewer
      current_status,
      actions,
      matchId: match?.status === "active" ? match._id : null,
      chatThreadId: thread?._id || null,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch single profile",
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleNearbyProfiles = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return sendRes(res, 401, false, "Unauthorized");
    }

    const { cursor } = req.query;

    const [profile, preferences] = await Promise.all([
      Profile.findOne({ userId }).select("location _id").lean(),
      Preferences.findOne({ userId }).lean(),
    ]);

    if (!profile?.location?.coordinates?.length) {
      return sendRes(res, 400, false, "Your location is not available");
    }

    const excludeProfiles = await getBlockedProfileIds(profile._id);

    if (preferences?.showMeOnDiscovery === false) {
      return sendRes(res, 200, true, "Nearby profiles fetched successfully", {
        profiles: [],
        nextCursor: null,
        hasMore: false,
      });
    }

    const [longitude, latitude] = profile.location.coordinates;

    const maxDistance = Number(preferences?.maxDistanceMax ?? 50);
    const minAge = Number(preferences?.preferredAgeMin ?? 18);
    const maxAge = Number(preferences?.preferredAgeMax ?? 60);

    if (
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      longitude < -180 ||
      longitude > 180 ||
      latitude < -90 ||
      latitude > 90
    ) {
      return sendRes(res, 400, false, "Invalid location");
    }

    if (
      !Number.isFinite(maxDistance) ||
      maxDistance <= 0 ||
      !Number.isFinite(minAge) ||
      !Number.isFinite(maxAge) ||
      minAge > maxAge
    ) {
      return sendRes(res, 400, false, "Invalid discovery preferences");
    }

    // Keep the candidate exclusion in MongoDB. Loading a user's complete
    // interaction history into Node makes discovery cost grow without bound.
    const excludedIdsArray = [profile._id, ...excludeProfiles];

    let decodedCursor = null;

    if (cursor) {
      try {
        decodedCursor = JSON.parse(
          Buffer.from(cursor, "base64url").toString("utf8"),
        );

        if (
          !decodedCursor ||
          !Number.isFinite(Number(decodedCursor.distance)) ||
          !mongoose.Types.ObjectId.isValid(decodedCursor.id)
        ) {
          return sendRes(res, 400, false, "Invalid cursor");
        }

        decodedCursor.distance = Number(decodedCursor.distance);
      } catch {
        return sendRes(res, 400, false, "Invalid cursor");
      }
    }

    const pipeline = [
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude],
          },
          key: "location",
          distanceField: "distanceMeters",
          spherical: true,
          minDistance: 0,
          maxDistance: maxDistance * 1000,
          query: {
            _id: {
              $nin: excludedIdsArray,
            },
            status: "active",
          },
        },
      },
      {
        $lookup: {
          from: Interaction.collection.name,
          let: { currentProfileId: profile._id, candidateProfileId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $or: [
                    {
                      $and: [
                        { $eq: ["$fromUserId", "$$currentProfileId"] },
                        { $eq: ["$toUserId", "$$candidateProfileId"] },
                      ],
                    },
                    {
                      $and: [
                        { $eq: ["$fromUserId", "$$candidateProfileId"] },
                        { $eq: ["$toUserId", "$$currentProfileId"] },
                        { $eq: ["$type", "reject"] },
                      ],
                    },
                  ],
                },
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: "interactionCheck",
        },
      },
      { $match: { interactionCheck: { $size: 0 } } },
      {
        $addFields: {
          age: {
            $cond: [
              { $ne: ["$dob", null] },
              {
                $dateDiff: {
                  startDate: "$dob",
                  endDate: "$$NOW",
                  unit: "year",
                },
              },
              null,
            ],
          },
          distance: {
            $divide: ["$distanceMeters", 1000],
          },
        },
      },
      {
        $match: {
          dob: { $ne: null },
          age: {
            $gte: minAge,
            $lte: maxAge,
          },
        },
      },
      {
        $lookup: {
          from: User.collection.name,
          localField: "userId",
          foreignField: "_id",
          pipeline: [
            {
              $match: {
                status: "active",
              },
            },
            {
              $project: {
                _id: 1,
                socketId: 1,
              },
            },
          ],
          as: "user",
        },
      },
      {
        $unwind: "$user",
      },
    ];

    if (decodedCursor) {
      pipeline.push({
        $match: {
          $or: [
            {
              distance: {
                $gt: decodedCursor.distance,
              },
            },
            {
              distance: decodedCursor.distance,
              _id: {
                $gt: new mongoose.Types.ObjectId(decodedCursor.id),
              },
            },
          ],
        },
      });
    }

    pipeline.push(
      {
        $sort: {
          distance: 1,
          _id: 1,
        },
      },
      {
        $limit: PAGE_SIZE + 1,
      },
      {
        $project: {
          _id: 1,
          fullName: 1,
          images: 1,
          imageVariants: 1,
          online: {
            $and: [
              { $ne: ["$user.socketId", null] },
              { $ne: ["$user.socketId", ""] },
            ],
          },
          profileVerified: 1,
          age: 1,
          distance: 1,
        },
      },
    );

    const profiles = await Profile.aggregate(pipeline);

    const hasMore = profiles.length > PAGE_SIZE;
    const pageProfiles = hasMore
      ? profiles.slice(0, PAGE_SIZE)
      : profiles;

    const data = await Promise.all(
      pageProfiles.map(async (item) => {
        const distance = Number(item.distance || 0);
        const firstImage = Array.isArray(item.images)
          ? item.images[0]
          : null;

        let profileImage = null;

        if (firstImage) {
          const [image] = await getProfileImageUrls({
            keys: [firstImage],
            imageVariants: item.imageVariants || [],
          });
          profileImage = image?.cardUrl || image?.url || null;
          // Legacy fallback retained for rollback/reference.
          // profileImage = await getPresignedUrl({ key: firstImage });
        }

        return {
          id: item._id,
          fullName: item.fullName,
          profileImage,
          online: Boolean(item.online),
          profileVerified: Boolean(item.profileVerified),
          age: item.age,
          distance: Number(distance.toFixed(1)),
          display_distance: formatDistance(distance),
        };
      }),
    );

    const lastProfile = pageProfiles[pageProfiles.length - 1];

    const nextCursor =
      hasMore && lastProfile
        ? Buffer.from(
            JSON.stringify({
              distance: Number(lastProfile.distance),
              id: lastProfile._id.toString(),
            }),
          ).toString("base64url")
        : null;

    return sendRes(
      res,
      200,
      true,
      "Nearby profiles fetched successfully",
      {
        profiles: data,
        nextCursor,
        hasMore,
      },
    );
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch nearby profiles",
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleGetMyLikes = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) return sendRes(res, 401, false, "Authentication required");
    if (!mongoose.Types.ObjectId.isValid(id)) return sendRes(res, 400, false, "Invalid user ID");

    const {
      cursor, // Base64-encoded string containing { createdAt, id }
      limit = PROFILE_LIMIT,
    } = req.query || req.body || {};

    // Parse and validate limit parameter
    const pageLimit = Math.max(1, Math.min(Number(limit) || PROFILE_LIMIT, 50));

    // Get current user's profile ID
    const currentProfile = await Profile.findOne({ userId: id })
      .select("_id")
      .lean();

    if (!currentProfile) {
      return sendRes(res, 404, false, "Profile not found");
    }

    // Base match query for incoming likes/superlikes
    const interactionMatch = {
      toUserId: currentProfile._id,
      type: { $in: ["like", "superlike"] },
    };

    // Decode cursor if provided (for pagination continuation)
    if (cursor) {
      try {
        const decodedCursor = JSON.parse(
          Buffer.from(cursor, "base64").toString("utf8")
        );
        const lastCreatedAt = new Date(decodedCursor.createdAt);
        const lastId = new mongoose.Types.ObjectId(decodedCursor.id);

        // Apply keyset pagination conditions for descending order (newest first)
        interactionMatch.$or = [
          { createdAt: { $lt: lastCreatedAt } },
          {
            createdAt: lastCreatedAt,
            _id: { $lt: lastId },
          },
        ];
      } catch (err) {
        return sendRes(res, 400, false, "Invalid pagination cursor");
      }
    }

    // Aggregation pipeline with cursor support
    const pipeline = [
      {
        $match: interactionMatch,
      },
      // Sort by latest interaction first (compound index recommended: { toUserId: 1, createdAt: -1, _id: -1 })
      {
        $sort: { createdAt: -1, _id: -1 },
      },
      // Fetch limit + 1 to check if there are more pages available
      {
        $limit: pageLimit + 1,
      },
      // Lookup the sender's profile details
      {
        $lookup: {
          from: "profiles",
          localField: "fromUserId",
          foreignField: "_id",
          as: "senderProfile",
        },
      },
      {
        $unwind: "$senderProfile",
      },
      {
        $match: {
          "senderProfile.status": "active",
        },
      },
      // Lookup the sender's user document
      {
        $lookup: {
          from: "users",
          localField: "senderProfile.userId",
          foreignField: "_id",
          as: "senderUser",
        },
      },
      {
        $unwind: {
          path: "$senderUser",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            { "senderUser.status": "active" },
            { "senderUser": { $exists: false } }
          ]
        },
      },
      // Exclude profiles that the current user has already rejected back
      {
        $lookup: {
          from: "interactions",
          let: { senderProfileId: "$fromUserId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$fromUserId", currentProfile._id] },
                    { $eq: ["$toUserId", "$$senderProfileId"] },
                    { $eq: ["$type", "reject"] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: "currentUserRejectCheck",
        },
      },
      {
        $match: {
          currentUserRejectCheck: { $size: 0 },
        },
      },
      {
        $project: {
          _id: 1,
          interactionType: "$type",
          createdAt: "$createdAt",
          profile: "$senderProfile",
          user: "$senderUser",
        },
      },
    ];

    const results = await Interaction.aggregate(pipeline);

    // Check if there are more results and slice to the requested limit
    const hasMore = results.length > pageLimit;
    const paginatedResults = hasMore ? results.slice(0, pageLimit) : results;

    const onlineSince = new Date(Date.now() - ONLINE_WINDOW);

    // Format the profiles
    const formattedProfiles = await Promise.all(
      paginatedResults.map(async (item) => {
        const profile = item.profile;
        const user = item.user || {};

        const images = Array.isArray(profile.images) && profile.images.length > 0
          ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
          : [];
        // Legacy original-only URL path retained for rollback/reference.
        // const images = await getPresignedUrls({ keys: profile.images });

        const age = profile.dob ? calculateAge(profile.dob) : null;
        const isOnline = user.lastActiveAt ? new Date(user.lastActiveAt) >= onlineSince : false;
        const isVerified = Boolean(user.isPhoneVerified || user.isEmailVerified);

        return {
          id: profile._id,
          userId: profile.userId,
          fullName: profile.fullName,
          dob: profile.dob,
          age,
          online: Boolean(isOnline),
          profileVerified: Boolean(isVerified),
          interests: profile.interests || [],
          images,
          likedMeAt: item.createdAt,
          interactionType: item.interactionType,
        };
      })
    );

    // Generate next cursor from the last item if more records exist
    let nextCursor = null;
    if (hasMore && paginatedResults.length > 0) {
      const lastItem = paginatedResults[paginatedResults.length - 1];
      const rawCursor = JSON.stringify({
        createdAt: lastItem.createdAt,
        id: lastItem._id,
      });
      nextCursor = Buffer.from(rawCursor).toString("base64");
    }

    return sendRes(res, 200, true, "Incoming likes fetched successfully", {
      profiles: formattedProfiles,
      count: formattedProfiles.length,
      nextCursor,
      hasMore,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch incoming likes"
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleGetDislikedProfiles = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) return sendRes(res, 401, false, "Authentication required");
    if (!mongoose.Types.ObjectId.isValid(id)) return sendRes(res, 400, false, "Invalid user ID");

    const {
      cursor, // Base64-encoded string containing { createdAt, id }
      limit = PROFILE_LIMIT,
    } = req.query || req.body || {};

    // Parse and validate limit parameter
    const pageLimit = Math.max(1, Math.min(Number(limit) || PROFILE_LIMIT, 50));

    // Get current user's profile ID
    const currentProfile = await Profile.findOne({ userId: id })
      .select("_id")
      .lean();

    if (!currentProfile) {
      return sendRes(res, 404, false, "Profile not found");
    }

    // Base match query for profiles the user has rejected
    const interactionMatch = {
      fromUserId: currentProfile._id,
      type: "reject",
    };

    // Decode cursor if provided (for pagination continuation)
    if (cursor) {
      try {
        const decodedCursor = JSON.parse(
          Buffer.from(cursor, "base64").toString("utf8")
        );
        const lastCreatedAt = new Date(decodedCursor.createdAt);
        const lastId = new mongoose.Types.ObjectId(decodedCursor.id);

        // Apply keyset pagination conditions for descending order (newest rejections first)
        interactionMatch.$or = [
          { createdAt: { $lt: lastCreatedAt } },
          {
            createdAt: lastCreatedAt,
            _id: { $lt: lastId },
          },
        ];
      } catch (err) {
        return sendRes(res, 400, false, "Invalid pagination cursor");
      }
    }

    // Aggregation pipeline with cursor support
    const pipeline = [
      {
        $match: interactionMatch,
      },
      // Sort by latest interaction first (recommended compound index: { fromUserId: 1, type: 1, createdAt: -1, _id: -1 })
      {
        $sort: { createdAt: -1, _id: -1 },
      },
      // Fetch limit + 1 to check if there are more pages available
      {
        $limit: pageLimit + 1,
      },
      // Lookup the target profile details (toUserId references the disliked profile)
      {
        $lookup: {
          from: "profiles",
          localField: "toUserId",
          foreignField: "_id",
          as: "targetProfile",
        },
      },
      {
        $unwind: "$targetProfile",
      },
      {
        $match: {
          "targetProfile.status": "active",
        },
      },
      // Lookup the target user's document
      {
        $lookup: {
          from: "users",
          localField: "targetProfile.userId",
          foreignField: "_id",
          as: "targetUser",
        },
      },
      {
        $unwind: {
          path: "$targetUser",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            { "targetUser.status": "active" },
            { "targetUser": { $exists: false } }
          ]
        },
      },
      {
        $project: {
          _id: 1,
          interactionType: "$type",
          createdAt: "$createdAt",
          profile: "$targetProfile",
          user: "$targetUser",
        },
      },
    ];

    const results = await Interaction.aggregate(pipeline);

    // Check if there are more results and slice to the requested limit
    const hasMore = results.length > pageLimit;
    const paginatedResults = hasMore ? results.slice(0, pageLimit) : results;

    const onlineSince = new Date(Date.now() - ONLINE_WINDOW);

    // Format the profiles
    const formattedProfiles = await Promise.all(
      paginatedResults.map(async (item) => {
        const profile = item.profile;
        const user = item.user || {};

        const images = Array.isArray(profile.images) && profile.images.length > 0
          ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
          : [];
        // Legacy original-only URL path retained for rollback/reference.
        // const images = await getPresignedUrls({ keys: profile.images });

        const age = profile.dob ? calculateAge(profile.dob) : null;
        const isOnline = user.lastActiveAt ? new Date(user.lastActiveAt) >= onlineSince : false;
        const isVerified = Boolean(user.isPhoneVerified || user.isEmailVerified);

        return {
          id: profile._id,
          userId: profile.userId,
          fullName: profile.fullName,
          dob: profile.dob,
          age,
          online: Boolean(isOnline),
          profileVerified: Boolean(isVerified),
          interests: profile.interests || [],
          images,
          dislikedAt: item.createdAt,
          interactionType: item.interactionType, // "reject"
        };
      })
    );

    // Generate next cursor from the last item if more records exist
    let nextCursor = null;
    if (hasMore && paginatedResults.length > 0) {
      const lastItem = paginatedResults[paginatedResults.length - 1];
      const rawCursor = JSON.stringify({
        createdAt: lastItem.createdAt,
        id: lastItem._id,
      });
      nextCursor = Buffer.from(rawCursor).toString("base64");
    }

    return sendRes(res, 200, true, "Disliked profiles fetched successfully", {
      profiles: formattedProfiles,
      count: formattedProfiles.length,
      nextCursor,
      hasMore,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch disliked profiles"
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleGetSuperLikes = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) return sendRes(res, 401, false, "Authentication required");
    if (!mongoose.Types.ObjectId.isValid(id)) return sendRes(res, 400, false, "Invalid user ID");

    const {
      cursor, // Base64-encoded string containing { createdAt, id }
      limit = PROFILE_LIMIT,
    } = req.query || req.body || {};

    // Parse and validate limit parameter
    const pageLimit = Math.max(1, Math.min(Number(limit) || PROFILE_LIMIT, 50));

    // Get current user's profile ID
    const currentProfile = await Profile.findOne({ userId: id })
      .select("_id")
      .lean();

    if (!currentProfile) {
      return sendRes(res, 404, false, "Profile not found");
    }

    // Base match query specifically for incoming superlikes
    const interactionMatch = {
      toUserId: currentProfile._id,
      type: "superlike",
    };

    // Decode cursor if provided (for pagination continuation)
    if (cursor) {
      try {
        const decodedCursor = JSON.parse(
          Buffer.from(cursor, "base64").toString("utf8")
        );
        const lastCreatedAt = new Date(decodedCursor.createdAt);
        const lastId = new mongoose.Types.ObjectId(decodedCursor.id);

        // Apply keyset pagination conditions for descending order (newest first)
        interactionMatch.$or = [
          { createdAt: { $lt: lastCreatedAt } },
          {
            createdAt: lastCreatedAt,
            _id: { $lt: lastId },
          },
        ];
      } catch (err) {
        return sendRes(res, 400, false, "Invalid pagination cursor");
      }
    }

    // Aggregation pipeline with cursor support
    const pipeline = [
      {
        $match: interactionMatch,
      },
      // Sort by latest interaction first (recommended compound index: { toUserId: 1, type: 1, createdAt: -1, _id: -1 })
      {
        $sort: { createdAt: -1, _id: -1 },
      },
      // Fetch limit + 1 to check if there are more pages available
      {
        $limit: pageLimit + 1,
      },
      // Lookup the sender's profile details
      {
        $lookup: {
          from: "profiles",
          localField: "fromUserId",
          foreignField: "_id",
          as: "senderProfile",
        },
      },
      {
        $unwind: "$senderProfile",
      },
      {
        $match: {
          "senderProfile.status": "active",
        },
      },
      // Lookup the sender's user document
      {
        $lookup: {
          from: "users",
          localField: "senderProfile.userId",
          foreignField: "_id",
          as: "senderUser",
        },
      },
      {
        $unwind: {
          path: "$senderUser",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            { "senderUser.status": "active" },
            { "senderUser": { $exists: false } }
          ]
        },
      },
      // Exclude profiles that the current user has already rejected back
      {
        $lookup: {
          from: "interactions",
          let: { senderProfileId: "$fromUserId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$fromUserId", currentProfile._id] },
                    { $eq: ["$toUserId", "$$senderProfileId"] },
                    { $eq: ["$type", "reject"] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: "currentUserRejectCheck",
        },
      },
      {
        $match: {
          currentUserRejectCheck: { $size: 0 },
        },
      },
      {
        $project: {
          _id: 1,
          interactionType: "$type",
          createdAt: "$createdAt",
          profile: "$senderProfile",
          user: "$senderUser",
        },
      },
    ];

    const results = await Interaction.aggregate(pipeline);

    // Check if there are more results and slice to the requested limit
    const hasMore = results.length > pageLimit;
    const paginatedResults = hasMore ? results.slice(0, pageLimit) : results;

    const onlineSince = new Date(Date.now() - ONLINE_WINDOW);

    // Format the profiles
    const formattedProfiles = await Promise.all(
      paginatedResults.map(async (item) => {
        const profile = item.profile;
        const user = item.user || {};

        const images = Array.isArray(profile.images) && profile.images.length > 0
          ? await getProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
          : [];
        // Legacy original-only URL path retained for rollback/reference.
        // const images = await getPresignedUrls({ keys: profile.images });

        const age = profile.dob ? calculateAge(profile.dob) : null;
        const isOnline = user.lastActiveAt ? new Date(user.lastActiveAt) >= onlineSince : false;
        const isVerified = Boolean(user.isPhoneVerified || user.isEmailVerified);

        return {
          id: profile._id,
          userId: profile.userId,
          fullName: profile.fullName,
          dob: profile.dob,
          age,
          online: Boolean(isOnline),
          profileVerified: Boolean(isVerified),
          interests: profile.interests || [],
          images,
          superLikedAt: item.createdAt,
          interactionType: item.interactionType, // "superlike"
        };
      })
    );

    // Generate next cursor from the last item if more records exist
    let nextCursor = null;
    if (hasMore && paginatedResults.length > 0) {
      const lastItem = paginatedResults[paginatedResults.length - 1];
      const rawCursor = JSON.stringify({
        createdAt: lastItem.createdAt,
        id: lastItem._id,
      });
      nextCursor = Buffer.from(rawCursor).toString("base64");
    }

    return sendRes(res, 200, true, "Super liked profiles fetched successfully", {
      profiles: formattedProfiles,
      count: formattedProfiles.length,
      nextCursor,
      hasMore,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        stack: error.stack,
      },
      "Failed to fetch super liked profiles"
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const getLocationByGeo = async (req, res) => {
  try {
    const { longitude, latitude } = req.query || {};

    if (longitude === undefined || latitude === undefined) {
      return sendRes(res, 400, false, "Longitude and latitude are required");
    }

    const longitudeNumber = Number(longitude);
    const latitudeNumber = Number(latitude);

    if (!Number.isFinite(longitudeNumber) || !Number.isFinite(latitudeNumber)) {
      return sendRes(res, 400, false, "Invalid longitude or latitude");
    }

    if (longitudeNumber < -180 || longitudeNumber > 180) {
      return sendRes(res, 400, false, "Longitude must be between -180 and 180");
    }

    if (latitudeNumber < -90 || latitudeNumber > 90) {
      return sendRes(res, 400, false, "Latitude must be between -90 and 90");
    }

    const response = await axios.get(
      "https://nominatim.openstreetmap.org/reverse",
      {
        params: {
          format: "jsonv2",
          lat: latitudeNumber,
          lon: longitudeNumber,
          zoom: 18,
          addressdetails: 1,
        },
        headers: {
          "User-Agent": "LoveDating/1.0 (https://yourdomain.com)",
          Accept: "application/json",
        },
        timeout: 10000,
      }
    );

    const data = response?.data;

    if (!data || data.error) {
      return sendRes(res, 404, false, "Location not found");
    }

    const address = data.address || {};

    const shortAddress =
      address.city ||
      address.town ||
      address.village ||
      address.municipality ||
      address.suburb ||
      address.city_district ||
      address.state_district ||
      address.state ||
      address.country ||
      null;

    return sendRes(res, 200, true, "Location fetched successfully", {
      name: data.name || null,
      display_name: data.display_name || null,
      address,
      short_address: shortAddress,
      latitude: latitudeNumber,
      longitude: longitudeNumber,
    });
  } catch (error) {
    logger.error(
      {
        error: error.message,
        status: error.response?.status,
        response: error.response?.data,
        code: error.code,
        stack: error.stack,
      },
      "Failed to fetch location"
    );

    if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
      return sendRes(res, 504, false, "Location service timed out");
    }

    if (error.response?.status === 400) {
      return sendRes(res, 400, false, "Invalid location coordinates");
    }

    if (error.response?.status === 403) {
      return sendRes(res, 502, false, "Location service temporarily unavailable");
    }

    if (error.response?.status === 429) {
      return sendRes(res, 429, false, "Too many location requests");
    }

    if (error.response?.status >= 500) {
      return sendRes(res, 502, false, "Location service unavailable");
    }

    return sendRes(res, 500, false, "Internal server error");
  }
};

export const messageServiceHealth = async (req, res) => {
  // A public health probe must never send a billable SMS to a caller-selected
  // phone number. Report configuration readiness without provider side effects.
  const configured = Boolean(
    env.TWILIO.ACCOUNT_SID && env.TWILIO.AUTH_TOKEN && env.TWILIO.PHONE_NUMBER,
  );
  return sendRes(
    res,
    configured ? 200 : 503,
    configured,
    configured ? "SMS provider configuration is present" : "SMS provider is not configured",
  );
};
