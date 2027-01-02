import axios from "axios";
import sendRes from "../utils/sendRes.js";
import User from "../models/User.js";
import UserProfile from "../models/profileSchema.js";
import Preferences from "../models/Preferences.js";
import Match from "../models/Match.js";
import Notification from "../models/Notification.js";
import Interaction from "../models/Interaction.js";
import logger from "../utils/logger.js";
import { getPresignedUrls, getProfileImageUrls, uploadMultipleFiles, uploadProfileImages, getProfileImageVariantKeys, deleteMultipleFiles } from "../services/s3_Service.js";
import { hashPassword, isValidPassword, validatePassword } from "../services/password.js";
import useLocationService from "../services/location.js";
import { generateToken } from "../utils/jwt.js";
import { getProfileCompletion } from "../utils/profileCompletion.js";
import { enqueueOutboxEvent } from "../services/outbox.js";
import { setAuthCookie } from "../utils/cookie.js";

const PROFILE_STAGE_ORDER = [
    "init",
    "password",
    "gallery",
    "personal-info",
    "prompts",
    "complete",
];

const advanceProfileStage = (user, targetStage) => {
    if (!user) return;
    const currentIndex = PROFILE_STAGE_ORDER.indexOf(user.profileStage || "init");
    const targetIndex = PROFILE_STAGE_ORDER.indexOf(targetStage);
    if (targetIndex > currentIndex) {
        user.profileStage = targetStage;
    }
};

const handleGetCount = async (profileId = null) => {
    const empty = { matchCount: 0, superLikeCount: 0, likeCount: 0, notificationCount: 0 };
    if (!profileId) return empty;

    try {
        const [matchCount, superLikeCount, likeCount, notificationCount] = await Promise.all([
            // active matches where I'm either side
            Match.countDocuments({
                $or: [{ userOneId: profileId }, { userTwoId: profileId }],
                status: "active",
            }),
            // superlikes I received and haven't seen
            Interaction.countDocuments({
                toUserId: profileId,
                type: "superlike",
            }),
            // likes I received and haven't seen
            Interaction.countDocuments({
                toUserId: profileId,
                type: "like",
            }),
            Notification.countDocuments({ recipient: profileId, isRead: false }),
        ]);

        return { matchCount, superLikeCount, likeCount, notificationCount };
    } catch (error) {
        logger.error(`handleGetCount: ${error?.message}`);
        return empty;
    }
};

// ============================================
// Get Profile
// ============================================

export const getProfile = async (req, res) => {
    try {
        const { id, purpose } = req.user || {};
        if (!id || (!purpose || purpose === "phone_verification")) return sendRes(res, 401, false, "Authentication required");

        const user = await User.findById(id).select("-password -otp -refreshToken").lean();
        if (!user) return sendRes(res, 404, false, "User not found");

        const userProfile = await UserProfile.findOne({ userId: id }).lean();
        const profilePreferences = await Preferences.findOne({ userId: id }).lean();

        // New profiles get compact card/thumb URLs; unmigrated images safely use originals.
        const signImages = await getProfileImageUrls({
            keys: userProfile?.images || [],
            imageVariants: userProfile?.imageVariants || [],
        });
        // Legacy response path kept in comments for rollback/reference.
        // const signImages = await getPresignedUrls({ keys: userProfile?.images || [] });
        // Do not couple profile reads to a third-party geocoder. The location
        // endpoint can enrich/cache this data separately; profile reads stay fast.
        const location = userProfile?.locationName
            ? { status: true, data: { shortLocation: userProfile.locationName } }
            : { status: false, data: null };
        const updatedProfile = { ...userProfile, images: signImages };
        let newLocation = {};
        if (location.status) newLocation = location.data;
        const socket_token = purpose === "grant_access"
            ? generateToken({ id: user._id, role: "user", purpose: "socket", authVersion: user.authVersion || 0 })
            : null;
        const count = await handleGetCount(userProfile?._id);
        const completionPercentage = getProfileCompletion(updatedProfile);
        return sendRes(res, 200, true, "User profile", { user, profile: updatedProfile, location: newLocation, preferences: profilePreferences, count, socket_token, completionPercentage });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Basic Details
// ============================================

export const handleUpdateBasicDetails = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { fullName, about, email, dob, gender, height } = req.body || {};
        const updateData = {};

        if (fullName !== undefined) {
            if (typeof fullName !== "string" || !fullName.trim()) return sendRes(res, 400, false, "Full name is required");
            updateData.fullName = fullName.trim();
        }

        if (about !== undefined) {
            if (typeof about !== "string" || !about.trim()) return sendRes(res, 400, false, "About is required");
            updateData.about = about.trim();
        }

        if (email !== undefined) {
            updateData.email = typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
        }

        if (dob !== undefined) updateData.dob = dob;
        if (gender !== undefined) updateData.gender = gender;
        if (height !== undefined) updateData.height = typeof height === "string" ? height.trim() : height;

        if (Object.keys(updateData).length === 0) return sendRes(res, 400, false, "No fields provided to update");

        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: { userId: id, ...updateData } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        // Fix A6: asynchronously show whether profile email and auth email differ without blocking the profile save response.
        if (updateData.email !== undefined) {
            void User.findById(id).select("email").lean()
                .then((authUser) => console.log({ userId: id, event: "profile_email_saved", authEmailExists: !!authUser?.email, tag: "A6" }))
                .catch(() => console.log({ userId: id, event: "profile_email_saved", authEmailExists: null, tag: "A6" }));
        }

        return sendRes(res, 200, true, "Basic details updated successfully", userProfile);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Work / Profession
// ============================================

export const handleUpdateWorkEducation = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { profession, professionDetails } = req.body || {};
        const updateData = {};

        if (profession !== undefined) {
            if (typeof profession !== "string" || !profession.trim()) return sendRes(res, 400, false, "Profession is required");
            updateData.profession = profession.trim();
        }

        if (professionDetails !== undefined) {
            updateData.professionDetails = typeof professionDetails === "string" && professionDetails.trim() ? professionDetails.trim() : null;
        }

        if (Object.keys(updateData).length === 0) return sendRes(res, 400, false, "No fields provided to update");

        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: { userId: id, ...updateData } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        return sendRes(res, 200, true, "Work details updated successfully", userProfile);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Interests
// ============================================

export const handleUpdateInterests = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { interests } = req.body || {};

        if (interests === undefined) return sendRes(res, 400, false, "Interests are required");
        if (!Array.isArray(interests)) return sendRes(res, 400, false, "Interests must be an array");

        const cleanedInterests = interests.map((item) => String(item).trim()).filter(Boolean);

        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: { userId: id, interests: cleanedInterests } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        return sendRes(res, 200, true, "Interests updated successfully", userProfile);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Dating Preferences
// ============================================

export const handleDatingPreferences = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { lookingFor, whatImReallyInto } = req.body || {};
        const updateData = {};

        if (lookingFor !== undefined) {
            if (!Array.isArray(lookingFor)) return sendRes(res, 400, false, "lookingFor must be an array");
            updateData.lookingFor = lookingFor.map((item) => String(item).trim()).filter(Boolean);
        }

        if (whatImReallyInto !== undefined) {
            if (!Array.isArray(whatImReallyInto)) return sendRes(res, 400, false, "whatImReallyInto must be an array");
            updateData.whatImReallyInto = whatImReallyInto.map((item) => String(item).trim()).filter(Boolean);
        }

        if (Object.keys(updateData).length === 0) return sendRes(res, 400, false, "No fields provided to update");

        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: { userId: id, ...updateData } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        return sendRes(res, 200, true, "Dating preferences updated successfully", userProfile);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Lifestyle
// ============================================

export const handleLifeStyle = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { drinking, smoking, workout, kids, familyPlans, maritalStatus } = req.body || {};
        const updateData = {};

        if (drinking !== undefined) updateData["lifestyle.drinking"] = drinking;
        if (smoking !== undefined) updateData["lifestyle.smoking"] = smoking;
        if (workout !== undefined) updateData["lifestyle.workout"] = workout;
        if (kids !== undefined) updateData["lifestyle.kids"] = kids;
        if (familyPlans !== undefined) updateData["lifestyle.familyPlans"] = familyPlans;
        if (maritalStatus !== undefined) updateData["lifestyle.maritalStatus"] = maritalStatus;

        if (Object.keys(updateData).length === 0) return sendRes(res, 400, false, "No fields provided to update");
        const user = await User.findById(id).select("-password -otp -refreshToken");
        if (!user) return sendRes(res, 404, false, "User not found");
        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: { userId: id, ...updateData } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
        advanceProfileStage(user, "prompts");
        await user.save();
        return sendRes(res, 200, true, "Lifestyle updated successfully", userProfile);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Location
// ============================================

export const handleUpdateLocation = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { latitude, longitude } = req.body || {};

        if (latitude === undefined || longitude === undefined) return sendRes(res, 400, false, "Latitude and longitude are required");

        const lat = Number(latitude);
        const lng = Number(longitude);

        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return sendRes(res, 400, false, "Invalid latitude or longitude");
        if (lat < -90 || lat > 90) return sendRes(res, 400, false, "Invalid latitude");
        if (lng < -180 || lng > 180) return sendRes(res, 400, false, "Invalid longitude");

        const location = await useLocationService(lat, lng);
        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: {
                userId: id,
                location: { type: "Point", coordinates: [lng, lat] },
                locationName: location.status ? location.data.shortLocation : null,
            } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        let newLocation = {};
        if(location.status) newLocation = location.data;

        return sendRes(res, 200, true, "Location updated successfully", {
            profile: userProfile, 
            location: newLocation
        });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Prompts
// ============================================

export const handleUpdatePrompts = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { prompts } = req.body || {};

        if (prompts === undefined) return sendRes(res, 400, false, "Prompts are required");
        if (!Array.isArray(prompts)) return sendRes(res, 400, false, "Prompts must be an array");

        const cleanedPrompts = prompts.map((prompt) => ({
            heading: String(prompt?.heading || "").trim(),
            description: String(prompt?.description || "").trim(),
        }));

        const invalidPrompt = cleanedPrompts.some((prompt) => !prompt.heading || !prompt.description);
        if (invalidPrompt) return sendRes(res, 400, false, "Each prompt must contain heading and description");

        const longPrompt = cleanedPrompts.some((prompt) => prompt.description.length > 180);
        if (longPrompt) return sendRes(res, 400, false, "Prompt description cannot exceed 180 characters");
        const user = await User.findById(id).select("+password isPhoneVerified profileStage authVersion");
        if (!user) return sendRes(res, 404, false, "User not found");
        if (!user.isPhoneVerified) return sendRes(res, 403, false, "Phone verification required");

        const existingProfile = await UserProfile.findOne({ userId: id }).lean();
        const hasPassword = Boolean(user.password);
        const hasBasicDetails = Boolean(existingProfile?.fullName?.trim() && existingProfile?.dob && existingProfile?.gender);
        const hasPhotos = Array.isArray(existingProfile?.images) && existingProfile.images.length >= 1;

        if (!hasPassword || !hasBasicDetails || !hasPhotos) {
            return sendRes(
                res,
                400,
                false,
                "Please complete password, basic details (name, date of birth, gender), and upload at least one photo before finishing onboarding"
            );
        }

        const userProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            { $set: { userId: id, prompts: cleanedPrompts, status: "active" } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
        advanceProfileStage(user, "complete");
        await user.save();
        // The onboarding token is intentionally limited to onboarding. Once
        // required onboarding steps are complete, issue a normal session for business APIs.
        if (req.user?.purpose === "onboarding") {
            setAuthCookie(res, generateToken({ id: user._id.toString(), role: "user", purpose: "grant_access", authVersion: user.authVersion || 0 }));
        }
        return sendRes(res, 200, true, "Prompts updated successfully", userProfile);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// ============================================
// Update Password
// ============================================

export const handleUpdatePassword = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const { password, newPassword } = req.body || {};

        if (newPassword === undefined) return sendRes(res, 400, false, "New password is required");

        const isValidPass = isValidPassword(newPassword);

        if (!isValidPass) return sendRes(res, 400, false, "Strong password required");

        const user = await User.findById(id).select("+password isPhoneVerified profileStage authVersion");
        if (!user) return sendRes(res, 404, false, "User not found");

        // Registration sets the first password after phone verification; an
        // existing credential always requires proof of the current password.
        if (user.password && (!password || !(await validatePassword(password, user.password)))) {
            return sendRes(res, 400, false, "Current password is incorrect");
        }
        if (!user.password && req.user?.purpose !== "onboarding") {
            return sendRes(res, 400, false, "Current password is not configured");
        }

        const hashPass = await hashPassword(newPassword);

        user.password = hashPass;
        advanceProfileStage(user, "gallery");
        await user.save();

        if (req.user?.purpose === "onboarding" && user.profileStage === "complete" && user.isPhoneVerified) {
            setAuthCookie(res, generateToken({
                id: user._id.toString(),
                role: "user",
                purpose: "grant_access",
                authVersion: user.authVersion || 0,
            }));
        }

        // Never return the credential document after changing its password.
        return sendRes(res, 200, true, "Password updated successfully");
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handlePreferences = async (req, res) => {
  try {
    const {id: userId} = req.user || {};

    if (!userId) return sendRes(res, 401, false, 'Authentication required');

    const profile = await UserProfile.findOne({userId}).select('_id');

    if (!profile) return sendRes(res, 404, false, 'Profile not found');

    const allowedFields = [
      'showMeOnDiscovery',
      'maxDistanceMin',
      'maxDistanceMax',
      'preferredAgeMin',
      'preferredAgeMax',
      'newMatchesNotification',
      'messageNotification',
      'incognitoMode',
      'onlineStatus',
      'smartPhotoMode',
      'hideMyAge',
      'hideMyDistance',
    ];

    const updates = Object.fromEntries(
      allowedFields
        .filter(field => req.body?.[field] !== undefined)
        .map(field => [field, req.body[field]]),
    );

    if (!Object.keys(updates).length) {
      return sendRes(res, 400, false, 'At least one preference is required');
    }

    let preferences = await Preferences.findOne({
      userId,
      profileId: profile._id,
    });

    if (!preferences) {
      preferences = new Preferences({
        userId,
        profileId: profile._id,
        ...updates,
      });
    } else {
      Object.assign(preferences, updates);
    }

    if (
      preferences.maxDistanceMin < 0 ||
      preferences.maxDistanceMin > 100 ||
      preferences.maxDistanceMax < 0 ||
      preferences.maxDistanceMax > 100
    ) {
      return sendRes(res, 400, false, 'Distance must be between 0 and 100');
    }

    if (preferences.maxDistanceMin >= preferences.maxDistanceMax) {
      return sendRes(
        res,
        400,
        false,
        'Minimum distance must be less than maximum distance',
      );
    }

    if (
      preferences.preferredAgeMin < 18 ||
      preferences.preferredAgeMin > 60 ||
      preferences.preferredAgeMax < 18 ||
      preferences.preferredAgeMax > 60
    ) {
      return sendRes(
        res,
        400,
        false,
        'Preferred age must be between 18 and 60',
      );
    }

    if (preferences.preferredAgeMin > preferences.preferredAgeMax) {
      return sendRes(
        res,
        400,
        false,
        'Minimum preferred age cannot be greater than maximum preferred age',
      );
    }

    await preferences.save();

    return sendRes(
      res,
      200,
      true,
      'Preferences updated successfully',
      preferences,
    );
  } catch (error) {
    logger.error(error);
    return sendRes(
      res,
      500,
      false,
      error.message || 'Internal server error',
    );
  }
};

// ============================================
// Update Images
// ============================================

export const handleUploadProfileImages = async (req, res) => {
    let uploadedKeys = [];
    let profileCommitted = false;
    try {
        const { id } = req.user || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");

        let removeKeys = [];
        try {
            removeKeys = req.body?.removeKeys ? JSON.parse(req.body.removeKeys) : [];
        } catch {
            return sendRes(res, 400, false, "Invalid removeKeys");
        }

        if (!Array.isArray(removeKeys)) {
            return sendRes(res, 400, false, "Invalid removeKeys");
        }
        if (removeKeys.length > 6 || removeKeys.some((key) => typeof key !== "string")) {
            return sendRes(res, 400, false, "Invalid removeKeys");
        }

        const user = await User.findById(id).select("-password -otp -refreshToken");

        if (!user) return sendRes(res, 404, false, "User not found");

        const userProfile = await UserProfile.findOne({ userId: id });

        const existingImages = userProfile?.images || [];

        const validRemoveKeys = removeKeys.filter((key) =>
            existingImages.includes(key),
        );

        const remainingImages = existingImages.filter(
            (key) => !validRemoveKeys.includes(key),
        );

        const newFiles = req.files || [];

        if (!newFiles.length && !validRemoveKeys.length) {
            return sendRes(
                res,
                400,
                false,
                "Please add or remove at least one image",
            );
        }

        if (remainingImages.length + newFiles.length > 6) {
            return sendRes(
                res,
                400,
                false,
                `You can have a maximum of 6 profile images. You currently have ${remainingImages.length} image${remainingImages.length === 1 ? "" : "s"}.`,
            );
        }

        if (newFiles.length) {
            // Keep the generic upload path available for rollback; profile uploads
            // now generate thumb/card WebP derivatives while retaining originals.
            uploadedKeys = await uploadProfileImages({
                files: newFiles,
                folder: `dating/profiles/${id}`,
            });
            // Legacy original-only upload: uploadMultipleFiles(...)
        }

        const images = [...remainingImages, ...uploadedKeys];
        const imageVariants = [
            ...(userProfile?.imageVariants || []).filter((variant) => remainingImages.includes(variant.originalKey)),
            ...uploadedKeys.map(getProfileImageVariantKeys),
        ];

        const updatedProfile = await UserProfile.findOneAndUpdate(
            { userId: id },
            {
                $set: {
                    images,
                    imageVariants,
                },
            },
            {
                returnDocument: "after",
                upsert: true,
                runValidators: false,
                setDefaultsOnInsert: true,
            },
        );
        profileCommitted = true;

        if (validRemoveKeys.length) {
            // MongoDB now references the committed image list. Failed cleanup
            // is logged for reconciliation and must not turn success into a
            // retryable 500 that could duplicate the mutation.
            await enqueueOutboxEvent("s3.delete", { keys: validRemoveKeys });
        }

        advanceProfileStage(user, "personal-info");
        await user.save();

        const signImages = await getProfileImageUrls({ keys: images, imageVariants });
        // Legacy original-only URL generation retained for rollback/reference.
        // const signImages = await getPresignedUrls({ keys: images });

        return sendRes(
            res,
            200,
            true,
            "Profile images updated successfully",
            {
                keys: uploadedKeys,
                removedKeys: validRemoveKeys,
                profile: updatedProfile,
                images: signImages,
            },
        );
    } catch (error) {
        if (!profileCommitted && uploadedKeys.length) {
            await deleteMultipleFiles({ keys: uploadedKeys }).catch((cleanupError) => {
                logger.error({ error: cleanupError.message, keys: uploadedKeys }, "Failed to clean up uncommitted profile images");
                enqueueOutboxEvent("s3.delete", { keys: uploadedKeys }).catch((queueError) => {
                    logger.error({ error: queueError.message }, "Failed to enqueue image cleanup");
                });
            });
        }
        logger.error(error);
        if (error?.statusCode === 400) {
            return sendRes(res, 400, false, error.message || "Invalid image upload");
        }
        return sendRes(res, 500, false, "Internal server error");
    }
};
