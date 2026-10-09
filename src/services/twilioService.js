import twilio from "twilio";
import env from "../config/env.js";
import sendRes from "../utils/sendRes.js";

const client = twilio(
  env.TWILIO.ACCOUNT_SID,
  env.TWILIO.AUTH_TOKEN,
);

export const sendSms = async ({ to, body }) => {
  try {
    if (!to) throw new Error("Recipient phone number is required");
    if (!body) throw new Error("SMS body is required");

    const {sid,errorCode, errorMessage, status} = await client.messages.create({
      body,
      from: env.TWILIO.PHONE_NUMBER,
      to,
    });

    return { sid, errorCode, errorMessage, status };
  } catch (error) {
    console.error("Twilio SMS error", {
      message: error.message,
      code: error.code,
      status: error.status,
      moreInfo: error.moreInfo,
    });

    throw error;
  }
};

export const handleOtpSend = async ({ phone, otp }) => {
  console.log("OTP sent to ", phone, ":", otp);
};

export default client;