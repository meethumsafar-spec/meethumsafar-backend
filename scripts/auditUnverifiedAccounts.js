import mongoose from "mongoose";
import env from "../src/config/env.js";
import User from "../src/models/User.js";
import Profile from "../src/models/profileSchema.js";

// Strictly READ-ONLY audit script: lists suspicious unverified accounts
// (e.g., isPhoneVerified=false with password set, onboarding stage past init,
// or an active Profile). Performs zero writes, updates, or deletes.
const maskPhone = (phone) => {
  if (!phone) return null;
  const str = String(phone);
  return str.length >= 4 ? `${str.slice(0, 2)}******${str.slice(-2)}` : "****";
};

const run = async () => {
  await mongoose.connect(env.MONGODB_URI, {
    autoIndex: false,
    autoCreate: false,
  });

  try {
    const unverifiedUsers = await User.find({ isPhoneVerified: false })
      .select("_id phone profileStage status createdAt +password")
      .lean();

    const userIds = unverifiedUsers.map((u) => u._id);
    const profiles = await Profile.find({ userId: { $in: userIds } })
      .select("_id userId status fullName")
      .lean();
    const profileByUserId = new Map(profiles.map((p) => [String(p.userId), p]));

    const suspicious = [];
    for (const user of unverifiedUsers) {
      const profile = profileByUserId.get(String(user._id));
      const hasPassword = Boolean(user.password);
      const pastInitStage = Boolean(user.profileStage && user.profileStage !== "init");
      const hasActiveProfile = profile?.status === "active";

      if (hasPassword || pastInitStage || hasActiveProfile) {
        suspicious.push({
          userId: String(user._id),
          phone: maskPhone(user.phone),
          status: user.status,
          profileStage: user.profileStage,
          hasPassword,
          profileStatus: profile?.status || null,
          createdAt: user.createdAt,
        });
      }
    }

    const [completeUnverifiedCount, incompleteVerifiedUsers] = await Promise.all([
      User.countDocuments({ status: "active", profileStage: "complete", isPhoneVerified: { $ne: true } }),
      User.find({ status: "active", profileStage: { $ne: "complete" }, isPhoneVerified: true })
        .select("_id profileStage")
        .lean(),
    ]);

    const incompleteVerifiedByStage = {};
    for (const u of incompleteVerifiedUsers) {
      const stage = u.profileStage || "missing";
      incompleteVerifiedByStage[stage] = (incompleteVerifiedByStage[stage] || 0) + 1;
    }

    console.log(JSON.stringify({
      totalUnverifiedUsers: unverifiedUsers.length,
      suspiciousCount: suspicious.length,
      completeUnverifiedCount,
      incompleteVerifiedCount: incompleteVerifiedUsers.length,
      incompleteVerifiedByStage,
      suspicious,
    }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
};

run().catch((err) => {
  console.error("Read-only unverified account audit failed:", err?.message);
  process.exitCode = 1;
});
