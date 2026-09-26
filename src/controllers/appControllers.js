import mongoose from "mongoose";
import Profile from "../models/profileSchema.js";
import Interaction from "../models/Interaction.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import axios from "axios";
import { sendSms } from "../services/twilioService.js";

const MIN_DISTANCE = 1;
const MAX_DISTANCE = 100;
const DEFAULT_DISTANCE = 5;
const PROFILE_LIMIT = 20;
const ONLINE_WINDOW = 5 * 60 * 1000;

export const handleGetProfiles = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) return sendRes(res, 401, false, "Authentication required");
    if (!mongoose.Types.ObjectId.isValid(id)) return sendRes(res, 400, false, "Invalid user ID");

    const {
      gender,
      minAge,
      maxAge,
      distance = DEFAULT_DISTANCE,
      onlyOnline = false,
      onlyVerified = false,
    } = req.body || {};

    const userId = new mongoose.Types.ObjectId(id);

    // Validate distance
    let searchDistance = Number(distance);

    if (!Number.isFinite(searchDistance)) {
      searchDistance = DEFAULT_DISTANCE;
    }

    searchDistance = Math.max(MIN_DISTANCE, Math.min(searchDistance, MAX_DISTANCE));

    // Get current user's location
    const currentProfile = await Profile.findOne({ userId })
      .select("location")
      .lean();

    if (!currentProfile?.location?.coordinates?.length) {
      return sendRes(res, 400, false, "Please update your location first");
    }

    const [longitude, latitude] = currentProfile.location.coordinates;

    // Get users already interacted with
    const interactions = await Interaction.find({
      fromUserId: userId,
    })
      .select("toUserId")
      .lean();

    const excludedUserIds = interactions.map((item) => item.toUserId);
    excludedUserIds.push(userId);

    // Base profile filters
    const matchQuery = {
      userId: { $nin: excludedUserIds },
      status: "active",
    };

    // Gender filter
    if (gender) {
      const genders = Array.isArray(gender) ? gender : [gender];

      if (genders.length) {
        matchQuery.gender = { $in: genders };
      }
    }

    // Age filter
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

      matchQuery.dob = dobQuery;
    }

    // Automatically increase distance until enough profiles are found
    let profiles = [];
    let actualDistance = searchDistance;

    while (actualDistance <= MAX_DISTANCE && profiles.length < PROFILE_LIMIT) {
      const onlineSince = new Date(Date.now() - ONLINE_WINDOW);

      const pipeline = [
        {
          $geoNear: {
            near: {
              type: "Point",
              coordinates: [longitude, latitude],
            },
            key: "location",
            distanceField: "distance",
            maxDistance: actualDistance * 1000,
            spherical: true,
            query: matchQuery,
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
          $limit: PROFILE_LIMIT,
        }
      );

      const result = await Profile.aggregate(pipeline);

      profiles = result;

      if (profiles.length >= PROFILE_LIMIT || actualDistance >= MAX_DISTANCE) {
        break;
      }

      actualDistance = Math.min(actualDistance + 1, MAX_DISTANCE);
    }

    return sendRes(res, 200, true, "Profiles fetched successfully", {
      profiles,
      count: profiles.length,
      distance: actualDistance,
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
  try {
    const { phone } = req.query || {};

    if (!phone) return sendRes(res, 400, false, "Phone number is required");

    const serviceRes = await sendSms({ to: phone, body: "Your LoveDating service is healthy" });

    return sendRes(res, 200, true, "Message service is healthy", serviceRes);

  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};