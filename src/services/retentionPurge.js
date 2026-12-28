import User from "../models/User.js";

// Fix E1: provide a caller-wired purge helper without changing server startup behavior.
export const purgeExpiredDeletedUsers = async () => {
  const configuredDays = Number.parseInt(process.env.RETENTION_DAYS || "30", 10);
  const retentionDays = Number.isFinite(configuredDays) && configuredDays >= 0 ? configuredDays : 30;
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  return User.updateMany(
    { status: "deleted", deletedAt: { $lt: cutoff } },
    {
      $set: { fullName: "Deleted User", fcmTokens: [], socketId: null },
      $unset: { phone: "", email: "", password: "", otp: "", refreshToken: "", refreshTokenHash: "" },
      $inc: { authVersion: 1 },
    },
  );
};
