import express from "express";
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

app.use("/api", apiLimiter);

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
| Razorpay Webhook — must run before JSON body parsing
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

  const statusCode = err.statusCode || 500;

  res.status(statusCode).json({
    success: false,
    message:
      err.message || "Internal server error",
  });
});

export default app;