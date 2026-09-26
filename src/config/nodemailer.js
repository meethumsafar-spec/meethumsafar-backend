import nodemailer from "nodemailer";

import env from "./env.js";

const transporter = nodemailer.createTransport({
  host: env.SMTP.HOST,
  port: env.SMTP.PORT,
  secure: env.SMTP.PORT === 465,
  auth: {
    user: env.SMTP.USER,
    pass: env.SMTP.PASSWORD,
  },
});

export const verifyMailer = async () => {
  try {
    await transporter.verify();

    console.log("=================================");
    console.log("SMTP Server Connected");
    console.log(`SMTP Host : ${env.SMTP.HOST}`);
    console.log(`SMTP Port : ${env.SMTP.PORT}`);
    console.log(`SMTP User : ${env.SMTP.USER}`);
    console.log("=================================");
  } catch (error) {
    console.error("SMTP connection failed:", error.message);
  }
};

export default transporter;