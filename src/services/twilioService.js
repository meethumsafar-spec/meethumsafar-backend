
import twilio from "twilio";
import env from "../config/env.js";

const client = twilio(
  env.TWILIO.ACCOUNT_SID,
  env.TWILIO.AUTH_TOKEN,
);

// Fix G2: accept an optional event key while preserving the existing one-object call signature for all callers.
export const sendSms = async ({ to, body, idempotencyKey }) => {
  try {
    if (!to) {
      throw new Error("Recipient phone number is required.");
    }

    if (!body || typeof body !== "string") {
      throw new Error("SMS body is required.");
    }

    // [DEPRECATED G2] The original Twilio helper had no provider request idempotency header.
    /* const response = await client.messages.create({ body, from: env.TWILIO.PHONE_NUMBER, to }); */
    // Fix G2: send OTP event ids as Idempotency-Key using the existing Twilio client's authenticated request method.
    let response;
    if (idempotencyKey) {
      const twilioResponse = await client.request({
        method: "post",
        uri: `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO.ACCOUNT_SID}/Messages.json`,
        data: { To: to, From: env.TWILIO.PHONE_NUMBER, Body: body },
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          "Idempotency-Key": String(idempotencyKey),
        },
      });
      if (twilioResponse.statusCode < 200 || twilioResponse.statusCode >= 300) {
        throw new Error(`Twilio rejected SMS request with status ${twilioResponse.statusCode}`);
      }
      const result = typeof twilioResponse.body === "string" ? JSON.parse(twilioResponse.body) : twilioResponse.body;
      response = { sid: result.sid, errorCode: result.error_code, errorMessage: result.error_message, status: result.status };
    } else {
      // Fix G2: preserve the original SDK path for existing direct callers without an event key.
      response = await client.messages.create({ body, from: env.TWILIO.PHONE_NUMBER, to });
    }
    const { sid, errorCode, errorMessage, status } = response;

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

// Fix G2: thread the optional stable outbox key through OTP delivery without changing required arguments.
export const handleOtpSend = async ({ phone, otp, idempotencyKey }) => {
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
      idempotencyKey,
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
