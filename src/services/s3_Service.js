import crypto from "crypto";
import path from "path";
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

    await Promise.all(
        keys.map(key => deleteFile({key})),
    );

    return true;
};
