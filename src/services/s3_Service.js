import crypto from "crypto";
import path from "path";
import sharp from "sharp";
import {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import s3Client from "../config/s3.js";
import env from "../config/env.js";
import { enqueueOutboxEvent } from "./outbox.js";

const BUCKET_NAME = env.AWS.BUCKET;

const getExtension = filename => path.extname(filename).toLowerCase();

const createKey = (folder, filename) => {
    const extension = getExtension(filename);
    return `${folder}/${crypto.randomUUID()}${extension}`;
};

export const uploadSingleFile = async ({file, folder = "uploads"}) => {
    if (!file) throw new Error("File is required");

    const key = createKey(folder, file.originalname);

    await s3Client.send(
        new PutObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key,
            Body: file.buffer,
            ContentType: file.mimetype,
        }),
    );

    return key;
};

// Profile image variants use deterministic derived keys; originals stay intact.
// Stable original keys let
// the mobile app use the S3 key as its image-cache key even as URLs rotate.
export const getProfileImageVariantKeys = (originalKey) => ({
    originalKey,
    thumbKey: `variants/${originalKey}/thumb.webp`,
    cardKey: `variants/${originalKey}/card.webp`,
});

const createProfileImageVariant = async (buffer, width) => sharp(buffer, {
    failOn: "error",
    limitInputPixels: 40_000_000,
})
    // Respect EXIF orientation and strip metadata, including embedded GPS.
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();

const uploadBuffer = async ({ key, buffer, contentType }) => s3Client.send(
    new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: buffer,
        ContentType: contentType,
    }),
);

const ORIGINAL_FORMAT_HANDLERS = {
    "image/jpeg": (pipeline) => pipeline.jpeg({ quality: 92 }),
    "image/jpg": (pipeline) => pipeline.jpeg({ quality: 92 }),
    "image/png": (pipeline) => pipeline.png(),
    "image/webp": (pipeline) => pipeline.webp({ quality: 92 }),
    "image/gif": (pipeline) => pipeline.gif(),
    "image/avif": (pipeline) => pipeline.avif({ quality: 80 }),
    "image/tiff": (pipeline) => pipeline.tiff(),
};

// Strip EXIF/GPS metadata while preserving orientation and original format.
// Never call withMetadata(), and reject the upload if stripping fails.
const stripOriginalImageMetadata = async (buffer, mimetype) => {
    const normalizedMime = String(mimetype || "").toLowerCase();
    const applyFormat = ORIGINAL_FORMAT_HANDLERS[normalizedMime];
    if (!applyFormat) {
        const err = new Error(`Unsupported image format: ${mimetype || "unknown"}`);
        err.statusCode = 400;
        throw err;
    }

    try {
        const pipeline = sharp(buffer, {
            failOn: "error",
            limitInputPixels: 40_000_000,
        }).rotate();
        return await applyFormat(pipeline).toBuffer();
    } catch (error) {
        const err = new Error("Invalid or corrupt image file");
        err.statusCode = 400;
        err.cause = error;
        throw err;
    }
};

// This profile-only path preserves original uploads (stripped of EXIF/GPS) while adding compact
// derivatives. Validate and process ALL files before any S3 upload so invalid files upload nothing.
export const uploadProfileImages = async ({ files, folder }) => {
    if (!files?.length) throw new Error("Files are required");

    const prepared = [];
    for (const file of files) {
        const originalKey = createKey(folder, file.originalname);
        const variantKeys = getProfileImageVariantKeys(originalKey);
        const [strippedOriginal, thumb, card] = await Promise.all([
            stripOriginalImageMetadata(file.buffer, file.mimetype),
            createProfileImageVariant(file.buffer, 200),
            createProfileImageVariant(file.buffer, 720),
        ]);
        prepared.push({
            originalKey,
            variantKeys,
            contentType: file.mimetype,
            strippedOriginal,
            thumb,
            card,
        });
    }

    const uploadedKeys = [];
    for (const item of prepared) {
        try {
            const uploads = await Promise.allSettled([
                uploadBuffer({ key: item.originalKey, buffer: item.strippedOriginal, contentType: item.contentType }),
                uploadBuffer({ key: item.variantKeys.thumbKey, buffer: item.thumb, contentType: "image/webp" }),
                uploadBuffer({ key: item.variantKeys.cardKey, buffer: item.card, contentType: "image/webp" }),
            ]);
            const failedUpload = uploads.find((result) => result.status === "rejected");
            if (failedUpload) throw failedUpload.reason;
            uploadedKeys.push(item.originalKey);
        } catch (error) {
            // A failed S3 upload can leave a subset of the three objects in S3.
            await deleteMultipleFiles({ keys: [...uploadedKeys, item.originalKey] }).catch(() => {});
            throw error;
        }
    }
    return uploadedKeys;
};

// Used by the restart-safe backfill. Variant keys are deterministic, so a
// rerun after an interrupted S3 write safely overwrites the same objects.
export const ensureProfileImageVariants = async (originalKey) => {
    const response = await s3Client.send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: originalKey }));
    const original = Buffer.from(await response.Body.transformToByteArray());
    const [thumb, card] = await Promise.all([
        createProfileImageVariant(original, 200),
        createProfileImageVariant(original, 720),
    ]);
    const keys = getProfileImageVariantKeys(originalKey);

    await Promise.all([
        uploadBuffer({ key: keys.thumbKey, buffer: thumb, contentType: "image/webp" }),
        uploadBuffer({ key: keys.cardKey, buffer: card, contentType: "image/webp" }),
    ]);
    return keys;
};

export const uploadMultipleFiles = async ({files, folder = "uploads"}) => {
    if (!files?.length) throw new Error("Files are required");

    const results = await Promise.allSettled(
        files.map(file => uploadSingleFile({file, folder})),
    );
    const uploadedKeys = results
        .filter((result) => result.status === "fulfilled")
        .map((result) => result.value);
    const failures = results.filter((result) => result.status === "rejected");

    if (failures.length) {
        // Compensate successful siblings when one object in a batch fails.
        await deleteMultipleFiles({ keys: uploadedKeys }).catch(async () => {
            await enqueueOutboxEvent("s3.delete", { keys: uploadedKeys });
        });
        throw failures[0].reason;
    }

    return uploadedKeys;
};

export const getPresignedUrl = async ({key, expiresIn = 3600}) => {
    if (!key) return null;

    const command = new GetObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
    });

    return getSignedUrl(s3Client, command, {expiresIn});
};

export const getPresignedUrls = async ({ keys, expiresIn = 3600 }) => {
    if (!keys?.length) return [];

    return Promise.all(
        keys.map(async (key) => ({
            key,
            url: await getPresignedUrl({ key, expiresIn }),
        })),
    );
};

// Return card-sized `url` for existing clients while also exposing the thumb
// and original choices. Images without a completed backfill use the original.
export const getProfileImageUrls = async ({ keys = [], imageVariants = [], expiresIn = 3600 }) => {
    if (!keys.length) return [];
    const variantsByOriginal = new Map(imageVariants.map((item) => [item.originalKey, item]));

    return Promise.all(keys.map(async (key) => {
        const variants = variantsByOriginal.get(key);
        if (!variants?.cardKey || !variants?.thumbKey) {
            const originalUrl = await getPresignedUrl({ key, expiresIn });
            return { key, url: originalUrl, originalUrl, cardUrl: originalUrl, thumbnailUrl: originalUrl };
        }

        const [originalUrl, cardUrl, thumbnailUrl] = await Promise.all([
            getPresignedUrl({ key, expiresIn }),
            getPresignedUrl({ key: variants.cardKey, expiresIn }),
            getPresignedUrl({ key: variants.thumbKey, expiresIn }),
        ]);
        return { key, url: cardUrl, originalUrl, cardUrl, thumbnailUrl };
    }));
};

// Guest discovery must never expose raw S3 keys or originalUrl; fall back to
// a signed original URL only when card/thumb variants have not been generated yet.
export const getGuestProfileImageUrls = async ({ keys = [], imageVariants = [], expiresIn = 3600 }) => {
    if (!keys.length) return [];
    const variantsByOriginal = new Map(imageVariants.map((item) => [item.originalKey, item]));

    return Promise.all(keys.map(async (key) => {
        const variants = variantsByOriginal.get(key);
        if (!variants?.cardKey || !variants?.thumbKey) {
            const fallbackUrl = await getPresignedUrl({ key, expiresIn });
            return { url: fallbackUrl, cardUrl: fallbackUrl, thumbnailUrl: fallbackUrl };
        }
        const [cardUrl, thumbnailUrl] = await Promise.all([
            getPresignedUrl({ key: variants.cardKey, expiresIn }),
            getPresignedUrl({ key: variants.thumbKey, expiresIn }),
        ]);
        return { url: cardUrl, cardUrl, thumbnailUrl };
    }));
};

export const deleteFile = async ({key}) => {
    if (!key) return false;

    await s3Client.send(
        new DeleteObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key,
        }),
    );

    return true;
};

export const deleteMultipleFiles = async ({keys}) => {
    if (!keys?.length) return false;

    // Deleting a profile original also removes its optional generated variants.
    const allKeys = new Set(keys);
    for (const key of keys) {
        if (key.startsWith("dating/profiles/")) {
            const variants = getProfileImageVariantKeys(key);
            allKeys.add(variants.thumbKey);
            allKeys.add(variants.cardKey);
        }
    }

    await Promise.all(
        [...allKeys].map(key => deleteFile({key})),
    );

    return true;
};
