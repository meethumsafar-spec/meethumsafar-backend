import User from "../models/User.js";
import Profile from "../models/profileSchema.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { generateReferralCode } from "../utils/helper.js";

export const getReferralCode = async (req, res) => {
  try {
    const { id: userId } = req.user;

    const user = await User.findById(userId).select("_id");
    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    const profile = await Profile.findOne({ userId }).select("referralCode");
    if (!profile) {
      return sendRes(res, 404, false, "Profile not found");
    }

    if (profile.referralCode) {
      return sendRes(res, 200, true, "Your referral code", {
        referralCode: profile.referralCode,
      });
    }

    profile.referralCode = generateReferralCode(8);
    await profile.save();

    return sendRes(res, 200, true, "Referral code generated successfully", {
      referralCode: profile.referralCode,
    });
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};
