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

    return Promise.all(
        files.map(file => uploadSingleFile({file, folder})),
    );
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