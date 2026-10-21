
import twilio from "twilio";
import env from "../config/env.js";

const client = twilio(
  env.TWILIO.ACCOUNT_SID,
  env.TWILIO.AUTH_TOKEN,
);

export const sendSms = async ({ to, body }) => {
  try {
    if (!to) {
      throw new Error("Recipient phone number is required.");
    }

    if (!body || typeof body !== "string") {
      throw new Error("SMS body is required.");
    }

    const { sid, errorCode, errorMessage, status } =
      await client.messages.create({
        body,
        from: env.TWILIO.PHONE_NUMBER,
        to,
      });

    return { sid, errorCode, errorMessage, status };
  } catch (error) {
    console.error("Twilio SMS error:", {
      message: error.message,
      code: error.code,
      status: error.status,
      moreInfo: error.moreInfo,
    });

    throw error;
  }
};

export const generateOtpMessage = (otp) => {
  if (!/^\d{6}$/.test(String(otp))) {
    throw new Error("OTP must be exactly 6 digits.");
  }

  return `MeetHumsafar: Your OTP is ${otp}. Verify your account and take the first step towards meaningful connections. ❤️

Your journey to finding your Humsafar begins here! Never share this OTP with anyone.`;
};

const normalizePhoneNumber = (phone) => {
  const value = String(phone ?? "").trim();

  if (/^\d{10}$/.test(value)) {
    return `+91${value}`;
  }

  if (/^\+[1-9]\d{7,14}$/.test(value)) {
    return value;
  }

  return null;
};

export const handleOtpSend = async ({ phone, otp }) => {
  try {
    const formattedPhone = normalizePhoneNumber(phone);

    if (!formattedPhone) {
      console.error("OTP not sent: invalid phone number.");
      return {
        success: false,
        message: "Invalid phone number. Enter a valid 10-digit Indian number or international number.",
      };
    }

    const messageTemplate = generateOtpMessage(otp);

    const result = await sendSms({
      to: formattedPhone,
      body: messageTemplate,
    });

    console.log("OTP SMS request completed:", {
      phone: `${formattedPhone.slice(0, -4)}****`,
      sid: result.sid,
      status: result.status,
    });

    return {
      success: true,
      message: "OTP SMS sent successfully.",
      data: result,
    };
  } catch (error) {
    console.error("Failed to send OTP:", error.message);

    return {
      success: false,
      message: "Unable to send OTP. Please try again.",
    };
  }
};

export default client;
