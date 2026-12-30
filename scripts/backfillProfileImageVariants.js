import connectDB from "../src/config/db.js";
import mongoose from "mongoose";
import Profile from "../src/models/profileSchema.js";
import { ensureProfileImageVariants } from "../src/services/s3_Service.js";
import logger from "../src/utils/logger.js";

const readNumberOption = (name, fallback) => {
  const value = process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

// Keep the default run deliberately small. Use --limit=0 only after checking
// a few profiles, and rerun safely: completed image mappings are skipped.
const profileLimit = readNumberOption("limit", 5);
const cursorBatchSize = Math.max(1, readNumberOption("batch-size", 5));
const afterId = process.argv.find((arg) => arg.startsWith("--after-id="))?.split("=")[1];

const isMissingS3Object = (error) => {
  const code = error?.name || error?.Code || error?.code;
  return error?.$metadata?.httpStatusCode === 404
    || ["NoSuchKey", "NotFound", "NoSuchObject"].includes(code)
    || /specified key does not exist/i.test(error?.message || "");
};

const run = async () => {
  if (afterId && !mongoose.Types.ObjectId.isValid(afterId)) {
    throw new Error("--after-id must be a valid MongoDB ObjectId");
  }

  await connectDB();
  const counts = {
    profilesProcessed: 0,
    imagesUpdated: 0,
    imagesSkipped: 0,
    imagesMissing: 0,
    imagesFailed: 0,
    lastProfileId: afterId || null,
  };

  try {
    const query = { images: { $exists: true, $ne: [] } };
    if (afterId) query._id = { $gt: new mongoose.Types.ObjectId(afterId) };

    const cursor = Profile.find(query)
      .select("_id images imageVariants")
      .sort({ _id: 1 })
      .batchSize(cursorBatchSize)
      .lean()
      .cursor();

    for await (const profile of cursor) {
      const existingByKey = new Map((profile.imageVariants || []).map((item) => [item.originalKey, item]));
      const missingKeys = (profile.images || []).filter((key) => {
        const variants = existingByKey.get(key);
        return !variants?.thumbKey || !variants?.cardKey;
      });
      if (missingKeys.length && profileLimit > 0 && counts.profilesProcessed >= profileLimit) break;
      counts.imagesSkipped += (profile.images || []).length - missingKeys.length;
      if (missingKeys.length) counts.profilesProcessed += 1;
      let retryProfile = false;

      for (const originalKey of missingKeys) {
        try {
          const variants = await ensureProfileImageVariants(originalKey);
          if (existingByKey.has(originalKey)) {
            // Repair a partial mapping in place; never remove image records.
            await Profile.updateOne(
              { _id: profile._id, images: originalKey },
              {
                $set: {
                  "imageVariants.$[variant].thumbKey": variants.thumbKey,
                  "imageVariants.$[variant].cardKey": variants.cardKey,
                },
              },
              { arrayFilters: [{ "variant.originalKey": originalKey }] },
            );
          } else {
            await Profile.updateOne(
              { _id: profile._id, images: originalKey },
              { $addToSet: { imageVariants: variants } },
            );
          }
          counts.imagesUpdated += 1;
        } catch (error) {
          if (isMissingS3Object(error)) {
            // The database key stays intact and API reads continue to fall back
            // to the original URL. The source photo must be restored separately.
            counts.imagesMissing += 1;
            logger.warn(
              { profileId: String(profile._id), imageKey: originalKey },
              "Profile image key is missing from S3; left profile data unchanged",
            );
            continue;
          }
          counts.imagesFailed += 1;
          retryProfile = true;
          logger.error(
            { profileId: String(profile._id), imageKey: originalKey, error: error.message },
            "Profile image variant backfill failed",
          );
        }
      }
      if (retryProfile) break;
      // A checkpoint after this profile lets the next small batch advance even
      // when an older profile contains an unrecoverable missing source object.
      counts.lastProfileId = String(profile._id);
    }
  } finally {
    await Profile.db.close();
  }

  console.log(JSON.stringify(counts));
  if (counts.imagesFailed) process.exitCode = 1;
};

run().catch((error) => {
  logger.error({ error: error.message }, "Profile image variant backfill stopped");
  process.exitCode = 1;
});
