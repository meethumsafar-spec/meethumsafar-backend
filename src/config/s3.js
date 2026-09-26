import {
  S3Client,
} from "@aws-sdk/client-s3";

import env from "./env.js";

const s3Client = new S3Client({
  region: env.AWS.REGION,
  credentials: {
    accessKeyId: env.AWS.ACCESS_KEY_ID,
    secretAccessKey: env.AWS.SECRET_ACCESS_KEY,
  },
});

export default s3Client;