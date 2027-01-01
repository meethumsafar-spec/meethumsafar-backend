import express from "express";
import crypto from "crypto";
import cors from "cors";
import fs from "fs";
import path from "path";
import morgan from "morgan";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import cookieParser from "cookie-parser";

import env from "./config/env.js";
import sendRes from "./utils/sendRes.js";

import userRoutes from "./routes/userRoutes.js";
import userProfileRoutes from "./routes/profileRoutes.js";
import interactionRoutes from "./routes/interactionRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import appRoutes from "./routes/appRoutes.js";
import helpRoutes from "./routes/helpRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import matchRoutes from "./routes/matchRoutes.js";
import blockProfileRoutes from "./routes/blockRoutes.js";
import premiumRoutes from "./routes/premiumRoutes.js";
import razorpayRoutes from "./routes/razorpayRoutes.js";
import referralRoutes from "./routes/referralRoutes.js";
import { handleRzWebhook } from "./controllers/razorpayController.js";
import { processPendingOtpOutboxBatch } from "./workers/outboxWorker.js";
import { isReactRoute } from "./utils/reactPublicRoutes.js";
import { fileURLToPath } from "url";

const app = express();

/*
|--------------------------------------------------------------------------
| Security
|--------------------------------------------------------------------------
*/

app.use(helmet());

/*
|--------------------------------------------------------------------------
| CORS
|--------------------------------------------------------------------------
*/

app.use(
  cors({
    origin: env.CLIENT_URL,
    credentials: true,
  })
);
app.set("trust proxy", 1);

/*
|--------------------------------------------------------------------------
| Rate Limiting
|--------------------------------------------------------------------------
*/

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

// OTP routes have direct provider cost and account lockout impact; keep a
// separate per-client ceiling in addition to the general API limiter.
const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many verification requests. Please retry later." },
});

// Guest discovery can be called without an account cookie, so keep a separate
// per-client ceiling in addition to the general API limiter.
const guestDiscoveryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many discovery requests. Please retry later." },
});

app.use(["/api", "/v1"], apiLimiter);
app.use(["/api/v1/auth/init-registration", "/v1/auth/init-registration"], otpLimiter);
app.use(["/api/v1/auth/resend-phone-otp", "/v1/auth/resend-phone-otp"], otpLimiter);
app.use(["/api/v1/auth/phone/sign-in", "/v1/auth/phone/sign-in"], otpLimiter);
app.use(["/api/v1/auth/forgot-password/phone", "/v1/auth/forgot-password/phone"], otpLimiter);
app.use(["/api/v1/app/guest", "/v1/app/guest"], guestDiscoveryLimiter);

/*
|--------------------------------------------------------------------------
| Request Logging
|--------------------------------------------------------------------------
*/

if (env.NODE_ENV !== "test") {
  app.use(morgan("dev"));
} else {
  app.use(morgan("tiny"));
}

/*
|--------------------------------------------------------------------------
| Razorpay Webhook â€” must run before JSON body parsing
|--------------------------------------------------------------------------
*/

app.post(
  "/api/v1/rz/webhook",
  express.raw({ type: "application/json" }),
  handleRzWebhook
);

/*
|--------------------------------------------------------------------------
| Body Parsers
|--------------------------------------------------------------------------
*/

app.use(express.json({ limit: "10mb" }));

app.use(
  express.urlencoded({
    extended: true,
    limit: "10mb",
  })
);

/*
|--------------------------------------------------------------------------
| Cookies
|--------------------------------------------------------------------------
*/

app.use(cookieParser());

// [DEPRECATED F3, opt-in] The existing state-changing request pipeline stays unchanged unless CSRF_ENFORCE is enabled.
// Fix F3: add an opt-in CSRF check after cookie parsing and preserve all existing middleware ordering.
const requireCsrfHeader = (req, res, next) => {
  if (process.env.CSRF_ENFORCE !== "true" || !["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const requestedWith = req.get("x-requested-with");
  const requestOrigin = req.get("origin");
  let originMatches = false;
  try {
    originMatches = !!requestOrigin && new URL(requestOrigin).origin === new URL(env.CLIENT_URL).origin;
  } catch {
    originMatches = false;
  }
  if (requestedWith !== "XMLHttpRequest" && !originMatches) {
    return sendRes(res, 403, false, "CSRF validation failed");
  }
  return next();
};
// Fix F3: activate the new CSRF middleware only when explicitly enabled by deployment configuration.
app.use(requireCsrfHeader);

/*
|--------------------------------------------------------------------------
| Health Check
|--------------------------------------------------------------------------
*/

// app.get("/", (req, res) => {
//   return sendRes(res, 200, true, "LoveDating API is running", {
//     version: "1.0.0",
//     env: env.NODE_ENV,
//   });
// });

app.get("/health", (req, res) => {
  return sendRes(res, 200, true, "LoveDating API is running", {
    version: "1.0.0",
    env: env.NODE_ENV,
  });
});

/*
|--------------------------------------------------------------------------
| API Routes
|--------------------------------------------------------------------------
*/

// Add your routes here as we create them.
//
// Example:
//
// import authRoutes from "./routes/auth.routes.js";
// app.use("/api/v1/auth", authRoutes);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const basePath = "/api/v1";

app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                ...helmet.contentSecurityPolicy.getDefaultDirectives(),
                "img-src": [
                    "'self'",
                    "data:",
                    "blob:",
                    "https:",
                ],
            },
        },
    }),
);

app.use(`${basePath}/auth`, userRoutes);
app.use(`${basePath}/user/profile`, userProfileRoutes);
app.use(`${basePath}/interactions`, interactionRoutes);
app.use(`${basePath}/matches`, matchRoutes);
app.use(`${basePath}/chat`, chatRoutes);
app.use(`${basePath}/app`, appRoutes);
app.use(`${basePath}/help`, helpRoutes);
app.use(`${basePath}/notifications`, notificationRoutes);
app.use(`${basePath}/profile-block`, blockProfileRoutes);
app.use(`${basePath}/premium`, premiumRoutes);
app.use(`${basePath}/rz`, razorpayRoutes);
app.use(`${basePath}/referral`, referralRoutes);

// Vercel can dispatch the root Express function with the leading `/api`
// function prefix removed. Keep the canonical `/api/v1` mounts above and
// provide `/v1` aliases for that serverless request path.
const vercelVisibleBasePath = "/v1";
app.use(`${vercelVisibleBasePath}/auth`, userRoutes);
app.use(`${vercelVisibleBasePath}/user/profile`, userProfileRoutes);
app.use(`${vercelVisibleBasePath}/interactions`, interactionRoutes);
app.use(`${vercelVisibleBasePath}/matches`, matchRoutes);
app.use(`${vercelVisibleBasePath}/chat`, chatRoutes);
app.use(`${vercelVisibleBasePath}/app`, appRoutes);
app.use(`${vercelVisibleBasePath}/help`, helpRoutes);
app.use(`${vercelVisibleBasePath}/notifications`, notificationRoutes);
app.use(`${vercelVisibleBasePath}/profile-block`, blockProfileRoutes);
app.use(`${vercelVisibleBasePath}/premium`, premiumRoutes);
app.use(`${vercelVisibleBasePath}/rz`, razorpayRoutes);
app.use(`${vercelVisibleBasePath}/referral`, referralRoutes);

// Protected internal retry endpoint for pending/stuck otp.send outbox events only.
const handleOtpOutboxRetry = async (req, res) => {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return sendRes(res, 503, false, "CRON_SECRET is not configured");
  }

  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const expected = Buffer.from(cronSecret, "utf8");
  const received = Buffer.from(token, "utf8");

  if (!token || received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    return sendRes(res, 401, false, "Unauthorized");
  }

  try {
    const processed = await processPendingOtpOutboxBatch(25);
    return sendRes(res, 200, true, "OTP outbox retry completed", { processed });
  } catch (error) {
    return sendRes(res, 500, false, "Failed to process OTP outbox");
  }
};

app.get(["/api/v1/internal/outbox/retry", "/v1/internal/outbox/retry"], handleOtpOutboxRetry);
app.post(["/api/v1/internal/outbox/retry", "/v1/internal/outbox/retry"], handleOtpOutboxRetry);

// React build folder
const reactBuildPath = path.join(__dirname, "react-app");

// Serve React frontend only if the build folder exists
if (fs.existsSync(reactBuildPath)) {
  app.use(express.static(reactBuildPath));

  // React Router fallback
  app.get(/.*/, (req, res) => {
    if (!isReactRoute(req.path)) {
      return res.status(404).sendFile(path.join(reactBuildPath, "index.html"));
    }

    return res.status(200).sendFile(path.join(reactBuildPath, "index.html"));
  });
} else {
  console.log("Frontend not available: React build folder does not exist.");
}


/*
|--------------------------------------------------------------------------
| 404 Handler
|--------------------------------------------------------------------------
*/

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

/*
|--------------------------------------------------------------------------
| Global Error Handler
|--------------------------------------------------------------------------
*/

app.use((err, req, res, next) => {
  console.error("Error:", err);

  const statusCode = err.statusCode
    || (err.code === "LIMIT_FILE_SIZE" ? 413 : null)
    || (err.name === "MulterError" ? 400 : 500);

  res.status(statusCode).json({
    success: false,
    message:
      err.message || "Internal server error",
  });
});

export default app;


