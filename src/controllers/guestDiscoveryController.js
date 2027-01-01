import mongoose from "mongoose";
import Profile from "../models/profileSchema.js";
import User from "../models/User.js";
import sendRes from "../utils/sendRes.js";
import { calculateAge, formatDistance } from "../utils/helper.js";
import { getGuestProfileImageUrls } from "../services/s3_Service.js";
import {
  getGuestRemaining,
  getOrCreateGuestSession,
  GUEST_PROFILE_LIMIT,
} from "../services/guestDiscovery.js";

const readCoordinates = (body = {}) => {
  const coordinates = body.location?.coordinates;
  const longitude = Number(Array.isArray(coordinates) ? coordinates[0] : body.longitude);
  const latitude = Number(Array.isArray(coordinates) ? coordinates[1] : body.latitude);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)
    || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return null;
  return [longitude, latitude];
};

const parseExcludedIds = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) return null;
  if (value.some((id) => typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id))) return null;
  return [...new Set(value.map((id) => String(id)))].map((id) => new mongoose.Types.ObjectId(id));
};

export const getGuestDiscoverySession = async (req, res) => {
  try {
    const session = await getOrCreateGuestSession(req, res);
    return sendRes(res, 200, true, "Guest discovery session ready", {
      limit: GUEST_PROFILE_LIMIT,
      seenCount: session.seenProfileIds.length,
      remaining: getGuestRemaining(session),
      guestLimitReached: getGuestRemaining(session) === 0,
      gateOnNextProfile: getGuestRemaining(session) === 0,
    });
  } catch (error) {
    if (error?.statusCode === 429) {
      return sendRes(res, 429, false, error.message);
    }
    return sendRes(res, 500, false, "Unable to start guest discovery");
  }
};

export const discoverGuestProfiles = async (req, res) => {
  try {
    const coordinates = readCoordinates(req.body);
    if (!coordinates) return sendRes(res, 400, false, "Valid longitude and latitude are required");

    const session = await getOrCreateGuestSession(req, res);
    const remaining = getGuestRemaining(session);
    if (remaining === 0) {
      return sendRes(res, 200, true, "Guest profile limit reached", {
        profiles: [], count: 0, limit: GUEST_PROFILE_LIMIT, seenCount: session.seenProfileIds.length,
        remaining: 0, guestLimitReached: true, gateOnNextProfile: true,
      });
    }

    const clientExcludedIds = parseExcludedIds(req.body?.excludeProfileIds);
    if (!clientExcludedIds) return sendRes(res, 400, false, "excludeProfileIds must contain at most 200 valid profile IDs");

    const distanceKm = Math.min(100, Math.max(0.1, Number(req.body?.distance) || 5));
    const requestedLimit = Math.min(15, Math.max(1, Number(req.body?.limit) || remaining));
    const pageLimit = Math.min(remaining, requestedLimit);
    const exclusions = [...new Set([
      ...session.seenProfileIds.map(String),
      ...clientExcludedIds.map(String),
    ])].map((id) => new mongoose.Types.ObjectId(id));
    // [DEPRECATED] Previously returned-but-not-yet-viewed profiles were excluded too.
    // Keep them eligible so a restart does not consume or lose unseen cards.

    const query = { status: "active" };
    if (exclusions.length) query._id = { $nin: exclusions };
    if (req.body?.gender) {
      const allowedGenders = ["male", "female", "non-binary", "other", "prefer-not-to-say"];
      if (!allowedGenders.includes(req.body.gender)) return sendRes(res, 400, false, "Invalid gender filter");
      query.gender = req.body.gender;
    }

    const pipeline = [
      { $geoNear: {
        near: { type: "Point", coordinates }, key: "location", distanceField: "distanceMeters",
        maxDistance: distanceKm * 1000, spherical: true, query,
      } },
      { $lookup: { from: User.collection.name, localField: "userId", foreignField: "_id", as: "owner" } },
      { $unwind: "$owner" },
      { $match: { "owner.status": "active" } },
    ];

    if (req.body?.minAge !== undefined || req.body?.maxAge !== undefined) {
      const minAge = req.body?.minAge === undefined ? 18 : Number(req.body.minAge);
      const maxAge = req.body?.maxAge === undefined ? 100 : Number(req.body.maxAge);
      if (!Number.isFinite(minAge) || !Number.isFinite(maxAge) || minAge < 18 || maxAge > 100 || minAge > maxAge) {
        return sendRes(res, 400, false, "Age range must be between 18 and 100");
      }
      const today = new Date();
      const newestDob = new Date(today);
      newestDob.setFullYear(today.getFullYear() - minAge);
      const oldestDob = new Date(today);
      oldestDob.setFullYear(today.getFullYear() - maxAge - 1);
      oldestDob.setDate(oldestDob.getDate() + 1);
      pipeline.push({ $match: { dob: { $gte: oldestDob, $lte: newestDob } } });
    }

    pipeline.push({ $limit: pageLimit });
    const profiles = await Profile.aggregate(pipeline);
    const formattedProfiles = await Promise.all(profiles.map(async (profile) => ({
      id: profile._id,
      fullName: profile.fullName,
      age: profile.dob ? calculateAge(profile.dob) : null,
      gender: profile.gender,
      profession: profile.profession || null,
      interests: profile.interests || [],
      images: profile.images?.length
        ? await getGuestProfileImageUrls({ keys: profile.images, imageVariants: profile.imageVariants || [] })
        : [],
      distance: Number((Number(profile.distanceMeters || 0) / 1000).toFixed(1)),
      display_distance: formatDistance(Number(profile.distanceMeters || 0) / 1000),
    })));

    const servedObjectIds = formattedProfiles.map((profile) => new mongoose.Types.ObjectId(profile.id));
    let allowedProfiles = formattedProfiles;
    let seenCountNow = session.seenProfileIds?.length || 0;
    let remainingNow = getGuestRemaining(session);

    if (servedObjectIds.length) {
      // Atomically read the pre-update seenProfileIds so parallel requests cannot
      // collectively exceed GUEST_PROFILE_LIMIT.
      const beforeSession = await session.constructor.findOneAndUpdate(
        { _id: session._id },
        [
          {
            $set: {
              seenProfileIds: {
                $slice: [
                  { $setUnion: [{ $ifNull: ["$seenProfileIds", []] }, servedObjectIds] },
                  GUEST_PROFILE_LIMIT,
                ],
              },
              presentedProfileIds: {
                $slice: [
                  { $concatArrays: [{ $ifNull: ["$presentedProfileIds", []] }, servedObjectIds] },
                  -30,
                ],
              },
              expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            },
          },
        ],
        { returnDocument: "before", updatePipeline: true },
      );

      const priorSeenSet = new Set((beforeSession?.seenProfileIds || []).map(String));
      const availableSlots = Math.max(0, GUEST_PROFILE_LIMIT - priorSeenSet.size);
      allowedProfiles = formattedProfiles
        .filter((profile) => !priorSeenSet.has(String(profile.id)))
        .slice(0, availableSlots);

      seenCountNow = Math.min(GUEST_PROFILE_LIMIT, priorSeenSet.size + allowedProfiles.length);
      remainingNow = Math.max(0, GUEST_PROFILE_LIMIT - seenCountNow);
    }

    return sendRes(res, 200, true, "Guest profiles fetched successfully", {
      profiles: allowedProfiles,
      count: allowedProfiles.length,
      limit: GUEST_PROFILE_LIMIT,
      seenCount: seenCountNow,
      remaining: remainingNow,
      guestLimitReached: remainingNow === 0,
      gateOnNextProfile: remainingNow === 0,
      distance: distanceKm,
      hasMore: allowedProfiles.length === pageLimit && remainingNow > 0,
    });
  } catch (error) {
    if (error?.statusCode === 429) {
      return sendRes(res, 429, false, error.message);
    }
    return sendRes(res, 500, false, "Unable to fetch guest profiles");
  }
};

export const markGuestProfileSeen = async (req, res) => {
  try {
    const { profileId } = req.body || {};
    if (!profileId || !mongoose.Types.ObjectId.isValid(profileId)) return sendRes(res, 400, false, "Valid profileId is required");
    const session = await getOrCreateGuestSession(req, res);
    const profileObjectId = new mongoose.Types.ObjectId(profileId);

    if (session.seenProfileIds.some((id) => String(id) === String(profileObjectId))) {
      return sendRes(res, 200, true, "Profile was already counted as seen", {
        seenCount: session.seenProfileIds.length, remaining: getGuestRemaining(session),
        guestLimitReached: getGuestRemaining(session) === 0,
        gateOnNextProfile: getGuestRemaining(session) === 0,
      });
    }
    if (!session.presentedProfileIds.some((id) => String(id) === String(profileObjectId))) {
      return sendRes(res, 403, false, "Profile was not returned to this guest session");
    }

    const updated = await session.constructor.findOneAndUpdate(
      { _id: session._id, seenProfileIds: { $ne: profileObjectId }, $expr: { $lt: [{ $size: "$seenProfileIds" }, GUEST_PROFILE_LIMIT] } },
      { $addToSet: { seenProfileIds: profileObjectId }, $set: { expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) } },
      { returnDocument: "after" },
    );
    const current = updated || await session.constructor.findById(session._id);
    const remainingNow = getGuestRemaining(current);
    return sendRes(res, 200, true, "Guest profile view recorded", {
      seenCount: current.seenProfileIds.length, remaining: remainingNow,
      guestLimitReached: remainingNow === 0, gateOnNextProfile: remainingNow === 0,
    });
  } catch (error) {
    if (error?.statusCode === 429) {
      return sendRes(res, 429, false, error.message);
    }
    return sendRes(res, 500, false, "Unable to record guest profile view");
  }
};
