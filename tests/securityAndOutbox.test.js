import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

// Prevent dotenv.config() from reading any .env file in the project.
process.env.DOTENV_CONFIG_PATH = path.join(os.tmpdir(), "nonexistent-test-env-file");

// Set isolated fake environment BEFORE importing app/config/env so real .env values are never used.
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-jwt-secret-only-for-in-memory-tests";
process.env.OTP_PEPPER = "test-otp-pepper-only-for-in-memory-tests";
process.env.AWS_REGION = "ap-south-1";
process.env.AWS_ACCESS_KEY_ID = "test-access-key";
process.env.AWS_SECRET_ACCESS_KEY = "test-secret-key";
process.env.AWS_S3_BUCKET = "test-bucket";
process.env.TWILIO_ACCOUNT_SID = "AC_TEST_MOCK_ONLY_0000000000000000";
process.env.TWILIO_AUTH_TOKEN = "test-twilio-auth-token";
process.env.TWILIO_PHONE_NUMBER = "+15005550006";
process.env.RAZORPAY_KEY_ID = "rzp_test_mock_only";
process.env.RAZORPAY_KEY_SECRET = "test-rzp-secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "test-rzp-webhook-secret";
process.env.SMTP_HOST = "localhost";
process.env.SMTP_PORT = "587";
process.env.SMTP_USER = "test@example.invalid";
process.env.SMTP_PASSWORD = "test-smtp-password";
process.env.MAIL_FROM = "test@example.invalid";
process.env.CLIENT_URL = "http://localhost:3000";
process.env.CRON_SECRET = "test-cron-secret-value";
process.env.GUEST_DAILY_COOKIE_CAP = "5";

let mongod;
let app;
let server;
let baseUrl;
let User;
let Profile;
let OutboxEvent;
let GuestDiscoverySession;
let twilioClient;
let s3Client;
let processOutboxBatch;
let verifyToken;

const smsCalls = [];
const s3Calls = [];

const isLoopbackHost = (host) => {
  if (!host) return true;
  const normalized = String(host).toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
};

// Hard network guard: abort on ANY non-localhost TCP connection or fetch.
const originalSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  let host;
  if (typeof args[0] === "object" && args[0] !== null) {
    host = args[0].host || args[0].hostname;
  } else if (typeof args[1] === "string") {
    host = args[1];
  }
  if (host && !isLoopbackHost(host)) {
    throw new Error(`Safety abort: non-localhost TCP connection blocked (${host})`);
  }
  return originalSocketConnect.apply(this, args);
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const urlStr = typeof input === "string" ? input : input?.url;
  if (urlStr) {
    const parsed = new URL(urlStr);
    if (!isLoopbackHost(parsed.hostname)) {
      throw new Error(`Safety abort: non-localhost fetch blocked (${parsed.hostname})`);
    }
  }
  return originalFetch(input, init);
};

const request = async (method, path, { body, headers = {}, cookie = "" } = {}) => {
  const reqHeaders = { ...headers };
  if (body !== undefined && !reqHeaders["content-type"]) {
    reqHeaders["content-type"] = "application/json";
  }
  if (cookie) {
    reqHeaders.cookie = cookie;
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const setCookies = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);

  const cookieHeader = setCookies
    .map((raw) => raw.split(";")[0])
    .filter(Boolean)
    .join("; ");

  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }

  return { status: res.status, json, setCookies, cookieHeader };
};

const extractCookieValue = (cookieHeader, name) => {
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
};

const getLatestOtpCode = async () => {
  for (let i = 0; i < 20; i += 1) {
    if (smsCalls.length > 0) {
      const body = smsCalls[smsCalls.length - 1]?.opts?.data?.Body || smsCalls[smsCalls.length - 1]?.opts?.body || "";
      const match = String(body).match(/\b(\d{6})\b/);
      if (match) return match[1];
    }
    const outboxOtp = await OutboxEvent.findOne({ type: "otp.send" }).sort({ createdAt: -1 }).lean();
    if (outboxOtp?.payload?.otp) return outboxOtp.payload.otp;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Expected OTP code from outbox or mocked Twilio SMS");
};

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  if (!uri.startsWith("mongodb://127.0.0.1:") && !uri.startsWith("mongodb://localhost:")) {
    throw new Error(`Safety abort: refusing non-in-memory MONGODB_URI: ${uri}`);
  }
  process.env.MONGODB_URI = uri;

  await mongoose.connect(uri);

  ({ default: app } = await import("../src/app.js"));
  ({ default: User } = await import("../src/models/User.js"));
  ({ default: Profile } = await import("../src/models/profileSchema.js"));
  ({ default: OutboxEvent } = await import("../src/models/OutboxEvent.js"));
  ({ default: GuestDiscoverySession } = await import("../src/models/GuestDiscoverySession.js"));
  ({ default: twilioClient } = await import("../src/services/twilioService.js"));
  ({ default: s3Client } = await import("../src/config/s3.js"));
  ({ processOutboxBatch } = await import("../src/workers/outboxWorker.js"));
  ({ verifyToken } = await import("../src/utils/jwt.js"));

  // Mock Twilio SDK safely (twilioClient.messages is a prototype getter) and abort if mocking fails.
  const mockRequest = async (opts) => {
    smsCalls.push({ mode: "request", opts });
    return {
      statusCode: 201,
      body: JSON.stringify({ sid: "SM_MOCK_1", status: "queued", error_code: null, error_message: null }),
    };
  };
  const mockCreate = async (opts) => {
    smsCalls.push({ mode: "create", opts });
    return { sid: "SM_MOCK_2", status: "queued", errorCode: null, errorMessage: null };
  };

  Object.defineProperty(twilioClient, "request", {
    value: mockRequest,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(twilioClient, "messages", {
    value: { create: mockCreate },
    configurable: true,
    writable: true,
  });
  if (twilioClient.httpClient && typeof twilioClient.httpClient === "object") {
    Object.defineProperty(twilioClient.httpClient, "request", {
      value: async () => {
        throw new Error("Safety abort: real Twilio httpClient.request is blocked in tests");
      },
      configurable: true,
      writable: true,
    });
  }

  if (twilioClient.request !== mockRequest || twilioClient.messages?.create !== mockCreate) {
    throw new Error("Safety abort: Twilio mock could not be installed");
  }

  // Mock S3 at the client level so no AWS SDK request can ever leave the machine.
  const mockS3Send = async (command) => {
    s3Calls.push({ commandName: command?.constructor?.name, input: command?.input });
    return { $metadata: { httpStatusCode: 200 } };
  };
  Object.defineProperty(s3Client, "send", {
    value: mockS3Send,
    configurable: true,
    writable: true,
  });
  if (s3Client.send !== mockS3Send) {
    throw new Error("Safety abort: S3 mock could not be installed");
  }

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(async () => {
  smsCalls.length = 0;
  s3Calls.length = 0;
  await Promise.all([
    User.deleteMany({}),
    Profile.deleteMany({}),
    OutboxEvent.deleteMany({}),
    GuestDiscoverySession.deleteMany({}),
  ]);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test("1. OTP bypass: account_verification token is rejected on /user/profile/* even after real owner verifies", async () => {
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543210" },
    headers: { "x-forwarded-for": "10.0.0.1" },
  });
  assert.equal(initRes.status, 201);
  const attackerCookie = initRes.cookieHeader;
  assert.ok(attackerCookie.includes("accessToken="));

  // Unverified account_verification token must NOT access /user/profile/*
  const getBefore = await request("GET", "/api/v1/user/profile", { cookie: attackerCookie });
  assert.equal(getBefore.status, 401);

  const passBefore = await request("PATCH", "/api/v1/user/profile/password", {
    cookie: attackerCookie,
    body: { newPassword: "Password@123" },
  });
  assert.equal(passBefore.status, 401);

  const promptsBefore = await request("PATCH", "/api/v1/user/profile/prompts", {
    cookie: attackerCookie,
    body: { prompts: [{ heading: "About", description: "Bypass attempt" }] },
  });
  assert.equal(promptsBefore.status, 401);

  // Now the real owner verifies the OTP (delivered via waitUntil/mocked Twilio or still in outbox)
  const otpCode = await getLatestOtpCode();

  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: attackerCookie,
    body: { code: otpCode },
  });
  assert.equal(verifyRes.status, 200);

  // Verify response must mint a new token with purpose "onboarding"
  const onboardingToken = extractCookieValue(verifyRes.cookieHeader, "accessToken");
  assert.ok(onboardingToken);
  const decoded = verifyToken(onboardingToken);
  assert.equal(decoded.purpose, "onboarding");

  // Attacker's OLD account_verification token must STILL be rejected even though DB isPhoneVerified is now true
  const oldTokenReplay = await request("GET", "/api/v1/user/profile", { cookie: attackerCookie });
  assert.equal(oldTokenReplay.status, 401);

  // Real owner's new onboarding token works on /user/profile, but must NOT receive socket_token
  const ownerGet = await request("GET", "/api/v1/user/profile", { cookie: verifyRes.cookieHeader });
  assert.equal(ownerGet.status, 200);
  assert.equal(ownerGet.json?.data?.socket_token, null);
});

test("2. init-registration does not reset isPhoneVerified and verify-phone does not regress profileStage", async () => {
  const user = await User.create({
    phone: "9876543211",
    isPhoneVerified: true,
    profileStage: "personal-info",
    status: "active",
  });

  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543211" },
    headers: { "x-forwarded-for": "10.0.0.2" },
  });
  assert.equal(initRes.status, 201);

  const afterInit = await User.findById(user._id).lean();
  assert.equal(afterInit.isPhoneVerified, true);
  assert.equal(afterInit.profileStage, "personal-info");

  const otpCode = await getLatestOtpCode();
  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: initRes.cookieHeader,
    body: { code: otpCode },
  });
  assert.equal(verifyRes.status, 200);

  const afterVerify = await User.findById(user._id).lean();
  assert.equal(afterVerify.profileStage, "personal-info");
  const decoded = verifyToken(extractCookieValue(verifyRes.cookieHeader, "accessToken"));
  assert.equal(decoded.purpose, "onboarding");
});

test("3. /user/profile/prompts does not grant full access unless required onboarding steps are complete", async () => {
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543212" },
    headers: { "x-forwarded-for": "10.0.0.3" },
  });
  const otpCode = await getLatestOtpCode();
  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: initRes.cookieHeader,
    body: { code: otpCode },
  });
  const onboardingCookie = verifyRes.cookieHeader;

  // Missing password, basic details, and images -> must fail with 400 and NOT grant_access
  const prematureRes = await request("PATCH", "/api/v1/user/profile/prompts", {
    cookie: onboardingCookie,
    body: { prompts: [{ heading: "Q1", description: "Answer" }] },
  });
  assert.equal(prematureRes.status, 400);
  assert.equal(extractCookieValue(prematureRes.cookieHeader, "accessToken"), null);

  // Complete password + basic details + at least 1 image
  const passRes = await request("PATCH", "/api/v1/user/profile/password", {
    cookie: onboardingCookie,
    body: { newPassword: "Password@123" },
  });
  assert.equal(passRes.status, 200);

  const basicRes = await request("PATCH", "/api/v1/user/profile/basic", {
    cookie: onboardingCookie,
    body: { fullName: "Test User", dob: "1998-05-10", gender: "male" },
  });
  assert.equal(basicRes.status, 200);

  const user = await User.findOne({ phone: "9876543212" }).lean();
  await Profile.updateOne(
    { userId: user._id },
    { $set: { images: ["dating/profiles/test/photo1.jpg"] } },
  );

  const completeRes = await request("PATCH", "/api/v1/user/profile/prompts", {
    cookie: onboardingCookie,
    body: { prompts: [{ heading: "Q1", description: "Answer" }] },
  });
  assert.equal(completeRes.status, 200);
  const fullToken = extractCookieValue(completeRes.cookieHeader, "accessToken");
  assert.ok(fullToken);
  assert.equal(verifyToken(fullToken).purpose, "grant_access");
});

test("4 & 6. Guest limit enforced in /discover without /seen, daily IP cookie-reset cap, and no originalUrl/key leaked", async () => {
  const coords = [77.209, 28.6139];
  for (let i = 0; i < 20; i += 1) {
    const u = await User.create({ phone: `98765000${String(i).padStart(2, "0")}`, status: "active" });
    await Profile.create({
      userId: u._id,
      fullName: `GuestCandidate ${i}`,
      dob: new Date("1997-01-01"),
      gender: "female",
      status: "active",
      location: { type: "Point", coordinates: coords },
      images: [`dating/profiles/${u._id}/img.jpg`],
      imageVariants: [{
        originalKey: `dating/profiles/${u._id}/img.jpg`,
        thumbKey: `variants/dating/profiles/${u._id}/img.jpg/thumb.webp`,
        cardKey: `variants/dating/profiles/${u._id}/img.jpg/card.webp`,
      }],
    });
  }

  // First discover: 10 profiles without ever calling /seen
  const d1 = await request("POST", "/api/v1/app/guest/profile/discover", {
    headers: { "x-forwarded-for": "10.0.0.4" },
    body: { location: { coordinates: coords }, distance: 10, limit: 10 },
  });
  assert.equal(d1.status, 200);
  assert.equal(d1.json.data.profiles.length, 10);
  assert.equal(d1.json.data.seenCount, 10);
  assert.equal(d1.json.data.remaining, 5);

  // Check image fields when variants exist: card/thumb only, never original, no originalUrl and no key
  const firstImg = d1.json.data.profiles[0].images[0];
  assert.ok(firstImg.cardUrl);
  assert.ok(firstImg.thumbnailUrl);
  assert.ok(firstImg.url);
  assert.match(firstImg.cardUrl, /card\.webp/);
  assert.match(firstImg.thumbnailUrl, /thumb\.webp/);
  assert.equal(firstImg.originalUrl, undefined);
  assert.equal(firstImg.key, undefined);

  // Second discover: remaining 5
  const d2 = await request("POST", "/api/v1/app/guest/profile/discover", {
    cookie: d1.cookieHeader,
    headers: { "x-forwarded-for": "10.0.0.4" },
    body: { location: { coordinates: coords }, distance: 10, limit: 10 },
  });
  assert.equal(d2.status, 200);
  assert.equal(d2.json.data.profiles.length, 5);
  assert.equal(d2.json.data.seenCount, 15);
  assert.equal(d2.json.data.remaining, 0);
  assert.equal(d2.json.data.guestLimitReached, true);

  // Third discover: 0 profiles
  const d3 = await request("POST", "/api/v1/app/guest/profile/discover", {
    cookie: d1.cookieHeader,
    headers: { "x-forwarded-for": "10.0.0.4" },
    body: { location: { coordinates: coords }, distance: 10, limit: 10 },
  });
  assert.equal(d3.status, 200);
  assert.equal(d3.json.data.profiles.length, 0);
  assert.equal(d3.json.data.guestLimitReached, true);

  // Cookie reset cap from a fresh IP
  for (let i = 0; i < 5; i += 1) {
    const s = await request("GET", "/api/v1/app/guest/session", {
      headers: { "x-forwarded-for": "10.0.0.5" },
    });
    assert.equal(s.status, 200);
  }
  const blockedReset = await request("GET", "/api/v1/app/guest/session", {
    headers: { "x-forwarded-for": "10.0.0.5" },
  });
  assert.equal(blockedReset.status, 429);

  // Parallel guest discovery requests with the same cookie must not exceed 15 total profiles
  const parallelInit = await request("GET", "/api/v1/app/guest/session", {
    headers: { "x-forwarded-for": "10.0.0.55" },
  });
  assert.equal(parallelInit.status, 200);
  const parallelResults = await Promise.all([
    request("POST", "/api/v1/app/guest/profile/discover", {
      cookie: parallelInit.cookieHeader,
      headers: { "x-forwarded-for": "10.0.0.55" },
      body: { location: { coordinates: coords }, distance: 10, limit: 10 },
    }),
    request("POST", "/api/v1/app/guest/profile/discover", {
      cookie: parallelInit.cookieHeader,
      headers: { "x-forwarded-for": "10.0.0.55" },
      body: { location: { coordinates: coords }, distance: 10, limit: 10 },
    }),
    request("POST", "/api/v1/app/guest/profile/discover", {
      cookie: parallelInit.cookieHeader,
      headers: { "x-forwarded-for": "10.0.0.55" },
      body: { location: { coordinates: coords }, distance: 10, limit: 10 },
    }),
  ]);
  const totalReturned = parallelResults.reduce((sum, r) => sum + (r.json?.data?.profiles?.length || 0), 0);
  assert.ok(totalReturned <= 15, `Expected <= 15 profiles across parallel requests, got ${totalReturned}`);

  // Parallel guest discovery requests targeting DIFFERENT profiles (> 15 available)
  // must still return at most 15 unique profiles in total.
  for (let i = 0; i < 20; i += 1) {
    const u = await User.create({ phone: `98765100${String(i).padStart(2, "0")}`, status: "active" });
    await Profile.create({
      userId: u._id,
      fullName: `MaleCandidate ${i}`,
      dob: new Date("1996-01-01"),
      gender: "male",
      status: "active",
      location: { type: "Point", coordinates: coords },
      images: [`dating/profiles/${u._id}/img.jpg`],
      imageVariants: [{
        originalKey: `dating/profiles/${u._id}/img.jpg`,
        thumbKey: `variants/dating/profiles/${u._id}/img.jpg/thumb.webp`,
        cardKey: `variants/dating/profiles/${u._id}/img.jpg/card.webp`,
      }],
    });
  }

  const diffInit = await request("GET", "/api/v1/app/guest/session", {
    headers: { "x-forwarded-for": "10.0.0.56" },
  });
  assert.equal(diffInit.status, 200);
  const diffParallel = await Promise.all([
    request("POST", "/api/v1/app/guest/profile/discover", {
      cookie: diffInit.cookieHeader,
      headers: { "x-forwarded-for": "10.0.0.56" },
      body: { location: { coordinates: coords }, distance: 10, limit: 10, gender: "female" },
    }),
    request("POST", "/api/v1/app/guest/profile/discover", {
      cookie: diffInit.cookieHeader,
      headers: { "x-forwarded-for": "10.0.0.56" },
      body: { location: { coordinates: coords }, distance: 10, limit: 10, gender: "male" },
    }),
  ]);
  const diffReturnedIds = diffParallel.flatMap((r) => (r.json?.data?.profiles || []).map((p) => String(p.id)));
  const diffUniqueIds = new Set(diffReturnedIds);
  assert.ok(diffUniqueIds.size <= 15, `Expected <= 15 unique profiles across parallel different-filter requests, got ${diffUniqueIds.size}`);
  assert.equal(diffReturnedIds.length, diffUniqueIds.size);

  // Guest fallback: profile WITHOUT imageVariants gets signed original URL for url/cardUrl/thumbnailUrl, still without key or originalUrl
  const noVariantUser = await User.create({ phone: "9876520001", status: "active" });
  const noVariantCoords = [72.8777, 19.076];
  await Profile.create({
    userId: noVariantUser._id,
    fullName: "LegacyNoVariants",
    dob: new Date("1997-01-01"),
    gender: "female",
    status: "active",
    location: { type: "Point", coordinates: noVariantCoords },
    images: ["dating/profiles/legacy/original-only.jpg"],
    imageVariants: [],
  });

  const legacyDiscover = await request("POST", "/api/v1/app/guest/profile/discover", {
    headers: { "x-forwarded-for": "10.0.0.57" },
    body: { location: { coordinates: noVariantCoords }, distance: 5, limit: 5 },
  });
  assert.equal(legacyDiscover.status, 200);
  assert.equal(legacyDiscover.json.data.profiles.length, 1);
  const legacyImg = legacyDiscover.json.data.profiles[0].images[0];
  assert.match(legacyImg.url, /original-only\.jpg/);
  assert.equal(legacyImg.cardUrl, legacyImg.url);
  assert.equal(legacyImg.thumbnailUrl, legacyImg.url);
  assert.equal(legacyImg.originalUrl, undefined);
  assert.equal(legacyImg.key, undefined);
});

test("5. Rate limiters apply to /v1/* aliases too", async () => {
  for (let i = 0; i < 5; i += 1) {
    const r = await request("POST", "/v1/auth/init-registration", {
      headers: { "x-forwarded-for": "10.0.0.6" },
      body: { phone: `987654330${i}` },
    });
    assert.equal(r.status, 201);
  }
  const limited = await request("POST", "/v1/auth/init-registration", {
    headers: { "x-forwarded-for": "10.0.0.6" },
    body: { phone: "9876543309" },
  });
  assert.equal(limited.status, 429);
});

test("H. Vercel OTP waitUntil, atomic claim, otp.send-only retry endpoint, expired OTP suppression, and socket non-completion", async () => {
  // 1. Unauthorized retry endpoint check
  const unauth = await request("POST", "/api/v1/internal/outbox/retry");
  assert.equal(unauth.status, 401);

  const wrongSecret = await request("POST", "/api/v1/internal/outbox/retry", {
    headers: { authorization: "Bearer wrong-secret" },
  });
  assert.equal(wrongSecret.status, 401);

  // 2. Non-otp.send events and old failed otp.send events must NEVER be claimed by retry endpoint
  const s3Event = await OutboxEvent.create({
    type: "s3.delete",
    payload: { keys: ["dating/profiles/should-not-delete.jpg"] },
    status: "pending",
    availableAt: new Date(Date.now() - 1000),
  });
  const oldFailedOtp = await OutboxEvent.create({
    type: "otp.send",
    payload: { phone: "9876543299", otp: "123456" },
    status: "failed",
    attempts: 10,
    availableAt: new Date(Date.now() - 1000),
  });
  const socketEvent = await OutboxEvent.create({
    type: "chat.new",
    payload: { senderProfileId: new mongoose.Types.ObjectId(), recipientProfileId: new mongoose.Types.ObjectId(), chatThreadId: "t1", message: { message: "hi" } },
    status: "pending",
    availableAt: new Date(Date.now() - 1000),
  });

  // 3. Valid pending otp.send event
  const { hashOtp } = await import("../src/utils/otp.js");
  await User.create({
    phone: "9876543288",
    status: "active",
    otp: { codeHash: hashOtp("654321"), expiresAt: new Date(Date.now() + 5 * 60 * 1000), attempts: 0 },
  });
  const pendingOtp = await OutboxEvent.create({
    type: "otp.send",
    payload: { phone: "9876543288", otp: "654321" },
    status: "pending",
    availableAt: new Date(Date.now() - 1000),
  });

  // 4. Expired otp.send event must NOT be sent
  await User.create({
    phone: "9876543277",
    status: "active",
    otp: { codeHash: hashOtp("111222"), expiresAt: new Date(Date.now() - 60 * 1000), attempts: 0 },
  });
  const expiredOtp = await OutboxEvent.create({
    type: "otp.send",
    payload: { phone: "9876543277", otp: "111222" },
    status: "pending",
    availableAt: new Date(Date.now() - 1000),
  });

  // Hit retry endpoint concurrently twice -> atomic claim ensures only 1 SMS is sent for pendingOtp
  const [r1, r2] = await Promise.all([
    request("POST", "/api/v1/internal/outbox/retry", {
      headers: { authorization: "Bearer test-cron-secret-value" },
    }),
    request("POST", "/api/v1/internal/outbox/retry", {
      headers: { authorization: "Bearer test-cron-secret-value" },
    }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(smsCalls.length, 1);
  assert.ok(smsCalls[0].opts.data.To.endsWith("9876543288"));

  // s3.delete, oldFailedOtp, and socketEvent must remain untouched!
  const s3After = await OutboxEvent.findById(s3Event._id).lean();
  assert.equal(s3After.status, "pending");
  assert.equal(s3After.attempts, 0);

  const oldFailedAfter = await OutboxEvent.findById(oldFailedOtp._id).lean();
  assert.equal(oldFailedAfter.status, "failed");

  const socketAfter = await OutboxEvent.findById(socketEvent._id).lean();
  assert.equal(socketAfter.status, "pending");
  assert.equal(socketAfter.attempts, 0);

  const expiredAfter = await OutboxEvent.findById(expiredOtp._id).lean();
  assert.equal(expiredAfter.status, "done");
  assert.equal(expiredAfter.payload, null);

  // Also verify processOutboxBatch(null) does NOT mark socket events as "done" when io is null
  await processOutboxBatch(null, 5);
  const socketAfterBatch = await OutboxEvent.findById(socketEvent._id).lean();
  assert.notEqual(socketAfterBatch.status, "done");
});

test("0. Regression: POST /verify-phone succeeds with 200 on correct OTP (no Mongoose otp.codeHash path collision)", async () => {
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543255" },
    headers: { "x-forwarded-for": "10.0.0.99" },
  });
  assert.equal(initRes.status, 201);

  const otpCode = await getLatestOtpCode();
  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: initRes.cookieHeader,
    body: { code: otpCode },
  });
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.json?.status, true);
});

test("0b. Regression: verify-phone rejects wrong and expired OTPs even when isPhoneVerified is already true", async () => {
  const { hashOtp } = await import("../src/utils/otp.js");
  const { generateToken } = await import("../src/utils/jwt.js");

  const user = await User.create({
    phone: "9876543266",
    isPhoneVerified: true,
    profileStage: "password",
    status: "active",
    otp: {
      codeHash: hashOtp("654321"),
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      attempts: 0,
    },
  });

  const regToken = generateToken({
    id: user._id.toString(),
    role: "user",
    purpose: "account_verification",
    authVersion: 0,
  });
  const regCookie = `accessToken=${regToken}`;

  // Wrong OTP must fail with 400 and mint no onboarding token
  const wrongRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: regCookie,
    body: { code: "000000" },
  });
  assert.equal(wrongRes.status, 400);
  assert.equal(extractCookieValue(wrongRes.cookieHeader, "accessToken"), null);

  // Expired OTP must fail with 400 and mint no onboarding token
  await User.updateOne(
    { _id: user._id },
    { $set: { "otp.expiresAt": new Date(Date.now() - 60 * 1000) } },
  );
  const expiredRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: regCookie,
    body: { code: "654321" },
  });
  assert.equal(expiredRes.status, 400);
  assert.equal(extractCookieValue(expiredRes.cookieHeader, "accessToken"), null);
});

test("0c. Regression: verify-phone increments wrong OTP attempts and blocks/blacklists on 3rd failure", async () => {
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543244" },
    headers: { "x-forwarded-for": "10.0.0.98" },
  });
  assert.equal(initRes.status, 201);
  const regCookie = initRes.cookieHeader;
  const realOtp = await getLatestOtpCode();
  const wrongOtp = realOtp === "000000" ? "111111" : "000000";

  // Attempt 1
  const a1 = await request("POST", "/api/v1/auth/verify-phone", { cookie: regCookie, body: { code: wrongOtp } });
  assert.equal(a1.status, 400);
  assert.match(a1.json?.message || "", /2 attempts remaining/i);

  // Attempt 2
  const a2 = await request("POST", "/api/v1/auth/verify-phone", { cookie: regCookie, body: { code: wrongOtp } });
  assert.equal(a2.status, 400);
  assert.match(a2.json?.message || "", /1 attempt remaining/i);

  // Attempt 3 -> invalidates OTP and blacklists JWT
  const a3 = await request("POST", "/api/v1/auth/verify-phone", { cookie: regCookie, body: { code: wrongOtp } });
  assert.equal(a3.status, 400);
  assert.match(a3.json?.message || "", /Maximum OTP attempts exceeded/i);

  // Replaying the blacklisted token even with the real OTP must now fail with 401
  const replay = await request("POST", "/api/v1/auth/verify-phone", { cookie: regCookie, body: { code: realOtp } });
  assert.equal(replay.status, 401);
});

test("7. signIn & SignInVerifyPhoneOtp: reject unverified accounts, issue onboarding for incomplete profiles, and invalidate pre-verification password/tokens", async () => {
  const { hashPassword } = await import("../src/services/password.js");
  const { generateToken } = await import("../src/utils/jwt.js");

  // Case A: Attacker set a password and minted a token while isPhoneVerified=false (complete profile)
  const attackerPass = "Attacker@123";
  const attackerHashed = await hashPassword(attackerPass);
  const victimUser = await User.create({
    phone: "9876543233",
    email: "victim@example.com",
    password: attackerHashed,
    isPhoneVerified: false,
    profileStage: "complete",
    status: "active",
    authVersion: 0,
  });
  await Profile.create({
    userId: victimUser._id,
    fullName: "Victim User",
    dob: new Date("1997-03-15"),
    gender: "female",
    status: "active",
    images: ["dating/profiles/victim/p1.jpg"],
  });
  const attackerToken = generateToken({
    id: victimUser._id.toString(),
    role: "user",
    purpose: "grant_access",
    authVersion: 0,
  });
  const attackerCookie = `accessToken=${attackerToken}`;

  // Unverified email/phone signIn must be rejected (403)
  const emailLoginBefore = await request("POST", "/api/v1/auth/password/sign-in", {
    body: { username: "victim@example.com", password: attackerPass },
  });
  assert.equal(emailLoginBefore.status, 403);

  const phoneLoginBefore = await request("POST", "/api/v1/auth/password/sign-in", {
    body: { username: "9876543233", password: attackerPass },
  });
  assert.equal(phoneLoginBefore.status, 403);

  // Real owner initializes registration & verifies OTP -> preserves profile, clears attacker password, bumps authVersion, issues onboarding (NOT grant_access)
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543233" },
    headers: { "x-forwarded-for": "10.0.0.91" },
  });
  assert.equal(initRes.status, 201);
  const ownerOtp = await getLatestOtpCode();

  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: initRes.cookieHeader,
    body: { code: ownerOtp },
  });
  assert.equal(verifyRes.status, 200);
  const ownerOnboardingToken = extractCookieValue(verifyRes.cookieHeader, "accessToken");
  assert.equal(verifyToken(ownerOnboardingToken).purpose, "onboarding");

  // Attacker's old token is rejected (authVersion bumped) and attacker's password is rejected
  const attackerProtectedCall = await request("GET", "/api/v1/matches/", { cookie: attackerCookie });
  assert.equal(attackerProtectedCall.status, 401);

  const attackerLoginAfter = await request("POST", "/api/v1/auth/password/sign-in", {
    body: { username: "9876543233", password: attackerPass },
  });
  assert.equal(attackerLoginAfter.status, 400);

  // Owner sets a new password -> since profileStage is already "complete", receives grant_access and profile is intact
  const resetPassRes = await request("PATCH", "/api/v1/user/profile/password", {
    cookie: verifyRes.cookieHeader,
    body: { newPassword: "OwnerNew@123" },
  });
  assert.equal(resetPassRes.status, 200);
  const ownerGrantToken = extractCookieValue(resetPassRes.cookieHeader, "accessToken");
  assert.equal(verifyToken(ownerGrantToken).purpose, "grant_access");

  const profileAfter = await Profile.findOne({ userId: victimUser._id }).lean();
  assert.equal(profileAfter.fullName, "Victim User");
  assert.equal(profileAfter.status, "active");

  // Case B: Verified but incomplete profile logging in via signIn gets "onboarding", not "grant_access"
  const incompleteUser = await User.create({
    phone: "9876543234",
    password: await hashPassword("UserPass@123"),
    isPhoneVerified: true,
    profileStage: "personal-info",
    status: "active",
  });
  const incompleteLogin = await request("POST", "/api/v1/auth/password/sign-in", {
    body: { username: "9876543234", password: "UserPass@123" },
  });
  assert.equal(incompleteLogin.status, 200);
  const incompleteToken = extractCookieValue(incompleteLogin.cookieHeader, "accessToken");
  assert.equal(verifyToken(incompleteToken).purpose, "onboarding");

  const blockedMatchCall = await request("GET", "/api/v1/matches/", { cookie: incompleteLogin.cookieHeader });
  assert.equal(blockedMatchCall.status, 401);

  // Case C: SignInVerifyPhoneOtp also issues "onboarding" for incomplete profiles
  const { hashOtp } = await import("../src/utils/otp.js");
  await User.updateOne(
    { _id: incompleteUser._id },
    { $set: { otp: { codeHash: hashOtp("777888"), expiresAt: new Date(Date.now() + 5 * 60 * 1000), attempts: 0 } } },
  );
  const loginOtpSession = generateToken({
    id: incompleteUser._id.toString(),
    role: "user",
    purpose: "login_phone_verification",
    authVersion: 0,
  });
  const otpLoginRes = await request("POST", "/api/v1/auth/phone/otp", {
    cookie: `accessToken=${loginOtpSession}`,
    body: { code: "777888" },
  });
  assert.equal(otpLoginRes.status, 200);
  const otpLoginToken = extractCookieValue(otpLoginRes.cookieHeader, "accessToken");
  assert.equal(verifyToken(otpLoginToken).purpose, "onboarding");
});

test("8. Profile image upload strips EXIF/GPS metadata from original and rejects corrupt/unsupported files", async () => {
  const { default: sharp } = await import("sharp");
  const { generateToken } = await import("../src/utils/jwt.js");

  const user = await User.create({
    phone: "9876543222",
    isPhoneVerified: true,
    profileStage: "gallery",
    status: "active",
  });
  const token = generateToken({
    id: user._id.toString(),
    role: "user",
    purpose: "onboarding",
    authVersion: 0,
  });

  // Build a JPEG containing GPS EXIF metadata
  const jpegWithGps = await sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 50, b: 50 } },
  })
    .withMetadata({
      exif: {
        IFD0: { Make: "TestGPSCam" },
        IFD3: {
          GPSLatitudeRef: "N",
          GPSLatitude: "28/1 36/1 0/1",
          GPSLongitudeRef: "E",
          GPSLongitude: "77/1 12/1 0/1",
        },
      },
    })
    .jpeg()
    .toBuffer();

  const beforeMeta = await sharp(jpegWithGps).metadata();
  assert.ok(beforeMeta.exif, "Input JPEG must contain EXIF/GPS metadata before upload");

  const form = new FormData();
  form.append("images", new Blob([jpegWithGps], { type: "image/jpeg" }), "gps-photo.jpg");

  const uploadRes = await originalFetch(`${baseUrl}/api/v1/user/profile/images`, {
    method: "POST",
    headers: { cookie: `accessToken=${token}` },
    body: form,
  });
  assert.equal(uploadRes.status, 200);

  const originalPut = s3Calls.find(
    (c) => c.commandName === "PutObjectCommand" && !String(c.input?.Key || "").startsWith("variants/"),
  );
  assert.ok(originalPut, "Expected PutObjectCommand for original image");

  const storedMeta = await sharp(originalPut.input.Body).metadata();
  assert.equal(storedMeta.format, "jpeg");
  assert.equal(storedMeta.exif, undefined, "Stored original must have no EXIF/GPS metadata");

  // Corrupt JPEG (including multi-file batch with 1 valid + 1 corrupt) must be rejected with 400 and make 0 S3 calls
  s3Calls.length = 0;
  const badForm = new FormData();
  badForm.append("images", new Blob([jpegWithGps], { type: "image/jpeg" }), "valid-first.jpg");
  badForm.append("images", new Blob([Buffer.from("not-a-real-jpeg")], { type: "image/jpeg" }), "corrupt.jpg");
  const badRes = await originalFetch(`${baseUrl}/api/v1/user/profile/images`, {
    method: "POST",
    headers: { cookie: `accessToken=${token}` },
    body: badForm,
  });
  assert.equal(badRes.status, 400);
  assert.equal(s3Calls.length, 0);
});

test("9. Pre-verification grant_access & socket tokens (no password) are rejected before and after OTP verification; verified session works", async () => {
  const { generateToken } = await import("../src/utils/jwt.js");
  const { default: SocketAuth } = await import("../src/sockets/Auth.js");

  const runSocketAuth = (token) => new Promise((resolve) => {
    const fakeSocket = { handshake: { auth: { token } } };
    SocketAuth(fakeSocket, (err) => resolve({ err: err || null, user: fakeSocket.user || null }));
  });

  // Unverified complete user WITHOUT a password
  const user = await User.create({
    phone: "9876543219",
    isPhoneVerified: false,
    profileStage: "complete",
    status: "active",
    authVersion: 0,
  });
  await Profile.create({
    userId: user._id,
    fullName: "NoPass User",
    dob: new Date("1997-04-04"),
    gender: "male",
    status: "active",
    images: ["dating/profiles/nopass/p1.jpg"],
  });

  const preVerifyGrantToken = generateToken({
    id: user._id.toString(),
    role: "user",
    purpose: "grant_access",
    authVersion: 0,
  });
  const preVerifySocketToken = generateToken({
    id: user._id.toString(),
    role: "user",
    purpose: "socket",
    authVersion: 0,
  });

  // Before verification: both HTTP userAuth and SocketAuth must reject
  const httpBefore = await request("GET", "/api/v1/matches/", {
    cookie: `accessToken=${preVerifyGrantToken}`,
  });
  assert.equal(httpBefore.status, 403);

  const socketBefore = await runSocketAuth(preVerifySocketToken);
  assert.ok(socketBefore.err instanceof Error);

  // Real owner verifies via OTP (transitions isPhoneVerified: false -> true, bumps authVersion)
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543219" },
    headers: { "x-forwarded-for": "10.0.0.88" },
  });
  assert.equal(initRes.status, 201);
  const otpCode = await getLatestOtpCode();

  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: initRes.cookieHeader,
    body: { code: otpCode },
  });
  assert.equal(verifyRes.status, 200);

  // After verification: pre-verification tokens must STILL be rejected (authVersion incremented)
  const httpAfter = await request("GET", "/api/v1/matches/", {
    cookie: `accessToken=${preVerifyGrantToken}`,
  });
  assert.equal(httpAfter.status, 401);

  const socketAfter = await runSocketAuth(preVerifySocketToken);
  assert.ok(socketAfter.err instanceof Error);

  // Transitioning isPhoneVerified false -> true issues "onboarding" and requires a new password before "grant_access"
  const onboardingToken = extractCookieValue(verifyRes.cookieHeader, "accessToken");
  assert.equal(verifyToken(onboardingToken).purpose, "onboarding");

  const passRes = await request("PATCH", "/api/v1/user/profile/password", {
    cookie: verifyRes.cookieHeader,
    body: { newPassword: "VerifiedUser@123" },
  });
  assert.equal(passRes.status, 200);
  const newGrantToken = extractCookieValue(passRes.cookieHeader, "accessToken");
  assert.equal(verifyToken(newGrantToken).purpose, "grant_access");

  const verifiedHttp = await request("GET", "/api/v1/matches/", {
    cookie: passRes.cookieHeader,
  });
  assert.equal(verifiedHttp.status, 200);

  const profileRes = await request("GET", "/api/v1/user/profile", {
    cookie: passRes.cookieHeader,
  });
  assert.equal(profileRes.status, 200);
  const freshSocketToken = profileRes.json?.data?.socket_token;
  assert.ok(freshSocketToken);

  const verifiedSocket = await runSocketAuth(freshSocketToken);
  assert.equal(verifiedSocket.err, null);
  assert.equal(verifiedSocket.user?.id, user._id.toString());
});

test("10. Incomplete unverified account with attacker password: OTP verify invalidates password & tokens; SignInVerifyPhoneOtp rejects unverified", async () => {
  const { hashPassword } = await import("../src/services/password.js");
  const { generateToken } = await import("../src/utils/jwt.js");
  const { hashOtp } = await import("../src/utils/otp.js");

  const attackerPass = "AttackerInc@123";
  const incompleteVictim = await User.create({
    phone: "9876543218",
    password: await hashPassword(attackerPass),
    isPhoneVerified: false,
    profileStage: "personal-info",
    status: "active",
    authVersion: 0,
    otp: { codeHash: hashOtp("333444"), expiresAt: new Date(Date.now() + 5 * 60 * 1000), attempts: 0 },
  });

  // SignInVerifyPhoneOtp must reject unverified accounts (403) and keep isPhoneVerified=false
  const loginOtpToken = generateToken({
    id: incompleteVictim._id.toString(),
    role: "user",
    purpose: "login_phone_verification",
    authVersion: 0,
  });
  const signInOtpRes = await request("POST", "/api/v1/auth/phone/otp", {
    cookie: `accessToken=${loginOtpToken}`,
    body: { code: "333444" },
  });
  assert.equal(signInOtpRes.status, 403);
  const stillUnverified = await User.findById(incompleteVictim._id).lean();
  assert.equal(stillUnverified.isPhoneVerified, false);

  const attackerOnboardingToken = generateToken({
    id: incompleteVictim._id.toString(),
    role: "user",
    purpose: "onboarding",
    authVersion: 0,
  });

  // Real owner verifies via init-registration -> verify-phone
  const initRes = await request("POST", "/api/v1/auth/init-registration", {
    body: { phone: "9876543218" },
    headers: { "x-forwarded-for": "10.0.0.89" },
  });
  assert.equal(initRes.status, 201);
  const otpCode = await getLatestOtpCode();

  const verifyRes = await request("POST", "/api/v1/auth/verify-phone", {
    cookie: initRes.cookieHeader,
    body: { code: otpCode },
  });
  assert.equal(verifyRes.status, 200);

  // Attacker's old token and old password are both rejected
  const attackerTokenRes = await request("GET", "/api/v1/user/profile", {
    cookie: `accessToken=${attackerOnboardingToken}`,
  });
  assert.equal(attackerTokenRes.status, 401);

  const attackerPassRes = await request("POST", "/api/v1/auth/password/sign-in", {
    body: { username: "9876543218", password: attackerPass },
  });
  assert.equal(attackerPassRes.status, 400);

  // Owner received onboarding token and can set a new password
  const ownerOnboarding = extractCookieValue(verifyRes.cookieHeader, "accessToken");
  assert.equal(verifyToken(ownerOnboarding).purpose, "onboarding");
  const setNewPass = await request("PATCH", "/api/v1/user/profile/password", {
    cookie: verifyRes.cookieHeader,
    body: { newPassword: "OwnerIncNew@123" },
  });
  assert.equal(setNewPass.status, 200);
});
