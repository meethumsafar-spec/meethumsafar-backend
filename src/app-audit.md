# LoveDating Backend: Source Audit

**Reviewed:** 28 December 2026  
**Scope:** Current files in this repository. This is a source inspection, not a live API, database, deployment, or mobile-device test. “Implemented” below means visible in source; it does not prove production configuration or runtime behavior.

## Executive summary

This is an Express 5 / Node.js ES module API backed by MongoDB/Mongoose. It supports account registration and login, profile setup and discovery, likes and matches, chat and Socket.IO notifications, moderation/reporting, premium plans, Razorpay order fulfillment, S3 media, and an outbox worker for durable external/socket work. The guest-flow implementation described below has since been added to source.

Guest discovery is now supported through separate public routes using a persistent, opaque guest cookie. Each guest session can mark up to 15 unique returned profile IDs as seen. The guest Discover route accepts location and `excludeProfileIds`, caps page size at 15, and is rate-limited. The authenticated Discover route also honors up to 200 `excludeProfileIds`. The existing authenticated limit remains capped at 50 per request (default 20); nearby discovery uses a fixed page size of 10.

For signup, registration starts with an `account_verification` cookie and OTP verification permits the signup flow to continue. `GET /api/v1/user/profile` is available with that onboarding token and returns a `socket_token` along with profile data. The final prompts update can issue the regular `grant_access` cookie when profile completion reaches `complete`. Password login and successful phone OTP login also issue `grant_access`. Thus the backend has the pieces needed for profile bootstrap, but the client must retain/send cookies and use the profile response correctly. There is no evidence in this backend repository that the mobile client's session hydration or pending-Like flow is correct.

## Runtime and request pipeline

- `index.js` connects MongoDB, creates the HTTP server and Socket.IO instance, starts the outbox poller, and only opens a listener when launched directly. It also exports the Express app for serverless import.
- `src/app.js` configures Helmet, credentialed CORS for `CLIENT_URL`, `trust proxy = 1`, API rate limits, request logging, JSON/urlencoded parsing (10 MB), cookies, health check, API routers, optional static React build serving, 404, and error middleware.
- The general `/api` limiter is 300 requests per 15 minutes. Four OTP-initiation routes have an additional limiter of 5 requests per 15 minutes. These are process-local defaults from `express-rate-limit`; the source does not configure a shared distributed store.
- CSRF validation is **off unless** `CSRF_ENFORCE=true`. If enabled, state-changing requests pass when `X-Requested-With: XMLHttpRequest` is present or the request Origin matches `CLIENT_URL`.
- Helmet is installed once near the top and again before route mounting with a custom CSP `img-src`. Keep both registrations in mind when reviewing effective headers.
- Razorpay webhook is mounted before JSON parsing and uses `express.raw`, as required for signature validation.
- The global error handler returns `err.message` to callers and logs the full error with `console.error`; errors may therefore disclose implementation details depending on the thrown error. This is a review finding, not a verified exploit.
- `/health` reports process/API status only; it does not check MongoDB or third-party integrations.

## Mounted API surface

All paths below are prefixed with `/api/v1`. Unless marked public, routes use cookie-based `userAuth` (or the narrower profile/registration/recovery middleware noted below).

| Area | Routes present | What source shows |
|---|---|---|
| Auth (`/auth`) | `POST /init-registration`, `/verify-phone`, `/resend-phone-otp`, `/email/sign-in`, `/password/sign-in`, `/phone/sign-in`, `/phone/otp`, `/forgot-password/phone`, `/forgot-password/otp`, `PUT /forgot-password/password`, `DELETE /delete/account`, `POST /logout` | Registration and OTP; password login (email or phone username); optional passwordless OTP login; password recovery; soft delete; logout/revocation. The email sign-in path is a compatibility alias for the same username handler. |
| Profile (`/user/profile`) | `GET /`; `PATCH /basic`, `/work`, `/interests`, `/preferences`, `/lifestyle`, `/location`, `/prompts`, `/password`, `/preference`; `POST /images` | Profile reads and onboarding/profile edits, preferences, password update, image upload. Uses `profileAuth`, which accepts onboarding and normal access purposes while checking account/session state. |
| Discovery/app (`/app`) | `GET /location/geo`, `GET /sms/health`, `GET /guest/session`; `POST /guest/profile/discover`, `/guest/profile/seen`; `GET /profile/nearby`, `/profile/my-likes`, `/profile/super-likes`, `/profile/my-dislikes`, `/profile/:profileId`; `POST /profile/discover` | Guest session/discovery/seen routes are public and use the guest cookie. Account profile discovery/read routes require auth. |
| Interactions | `POST /interactions/like`, `/reject`, `/super-like` | Authenticated actions. |
| Matches | `GET /matches/`, `PATCH /matches/:matchId/unmatch` | Authenticated match listing/unmatch. |
| Chat | `POST /chat/threads`, `/message`, `/media`, `/media/audio`; `GET /:threadId/messages`; `PATCH /:threadId/read`; report/edit/delete message routes | Authenticated thread/message operations; in-memory upload concurrency guard and Multer limits on media routes. |
| Notifications | `GET /notifications/`, `PATCH /read-all`, `PATCH /:id/read` | Authenticated notification listing/read state. |
| Blocks | `POST /profile-block/:profileId/block`, `/unblock` | Authenticated block/unblock. |
| Help | Contact-us and report-incident create/list routes | Authenticated user routes. Admin controller functions exist in source but are not mounted in the shown router. |
| Premium | `GET /premium/me`, `/premium/boost` | Authenticated premium summary and boosts. |
| Razorpay | `POST /rz/create-order`; `POST /rz/webhook` | Authenticated order creation; public provider webhook with raw-body handling and controller-side verification. |
| Referral | `GET /referral/` | Authenticated referral code lookup. |

## Authentication and signup findings

- Auth is primarily an HTTP-only cookie named `accessToken` (cookie flags are configured in `src/utils/cookie.js`). Business APIs require a token with purpose `grant_access`; profile onboarding routes also accept `account_verification` and `grant_access`.
- Tokens carry `authVersion`. Middleware checks account status and version, and checks `BlockedToken` for token IDs when present. Logout records a token ID until token expiry and disconnects the caller's socket(s). Password reset increments `authVersion`; account deletion also increments it and disconnects sockets.
- OTPs are generated and stored as a hash for new requests, with legacy plaintext compatibility in verification. Verification allows three incorrect attempts in the inspected flows. OTP sending is queued through MongoDB outbox events; the worker rechecks the stored OTP before delivery and purges queued OTP payload after success or retry exhaustion.
- `POST /auth/init-registration` creates/updates the registration record and sets an onboarding token. `POST /auth/verify-phone` verifies phone ownership; ordinary new registrations continue onboarding, while the inspected code issues a full access token on this step for a reactivated account whose profile is already complete. Password login and verified OTP login issue a full access token.
- `GET /user/profile` uses `profileAuth`, loads user/profile/preferences, signs image URLs, computes counts/completion percentage, and returns `socket_token`. It excludes password, OTP and refresh-token data from the user projection. The `socket_token` is a distinct JWT purpose for Socket.IO, not the HTTP cookie.
- The final prompts update (`PATCH /user/profile/prompts`) issues a `grant_access` cookie if the resulting stage is complete. Profile stage is not globally enforced: optional stage middleware exists behind `STAGE_ENFORCE=true`, and it is not attached to current profile routes.
- Passwordless phone OTP sign-in is disabled unless `ALLOW_PASSWORDLESS_OTP_LOGIN=true`. If a password exists, that path answers `USE_PASSWORD_LOGIN`.
- Failed password-login lockout uses in-memory per-process state (`src/services/lockout.js`), so it is not shared across instances and resets on process restart.
- There is no refresh-token route in the mounted auth router. User schema/service code has refresh-token fields/helpers, but current route surface is cookie/JWT access-token based.

## Guest discovery and Like flow: direct answer

| Question from the guest-flow note | Current backend source answer |
|---|---|
| Can a guest call Discover? | Yes. `POST /api/v1/app/guest/profile/discover` accepts coordinates in `location.coordinates` as `[longitude, latitude]`, or `longitude` and `latitude`. |
| Is there a server limit of 15 guest profiles? | Yes, per guest cookie session. `POST /api/v1/app/guest/profile/seen` counts each unique profile after it has been returned to that session. The endpoint stops at 15. `GET /api/v1/app/guest/session` returns count and remaining allowance. |
| Does Discover honor `excludeProfileIds`? | Yes. Guest discovery accepts up to 200 valid profile IDs and filters them plus the session's seen IDs. Authenticated discovery also accepts up to 200 valid IDs. |
| Is a guest Pass supported? | No guest-specific endpoint or unauthenticated local-pass behavior exists server-side. `POST /interactions/reject` is protected by `userAuth`. |
| Is Like idempotent? | The active Like controller uses `Interaction.findOneAndUpdate` with upsert and match/thread creation also uses upserts, which makes repeat requests substantially idempotent at the database-operation level. Confirm behavior for same-target retries and unique indexes against the target MongoDB; this audit did not run a concurrency test. |
| Can signup produce profile bootstrap data? | The profile GET accepts the onboarding token and returns `user`, `profile`, `preferences`, `socket_token`, counts, and completion percentage. This supports incomplete onboarding bootstrap. A completed account can receive the regular access cookie during final prompts update. Verify actual Set-Cookie behavior and client cookie persistence in an integration/device run. |

**Implementation note:** guests receive only fields needed to render discovery cards. The seen endpoint should be called when a card becomes visible, not when a batch is fetched. Guest sessions expire after 30 days and depend on the client retaining the `guestDiscovery` cookie. Clearing app data/cookies creates a new anonymous session, so this is a per-cookie quota rather than an identity-proofed anti-abuse boundary. The 60-request/15-minute limiter is process-local.

## Data model inventory

Mongoose models present: `User`, `Profile`, `Preferences`, `Interaction`, `Match`, `Chat`, `ChatThread`, `ChatMessage`, `Notification`, `Block`, `BlockedToken`, `DeletedPhone`, `Contact`, `ReportIncident`, `RazorpayOrder`, `OutboxEvent`, `PremiumAccount`, `PremiumSubscription`, `PremiumDailyUsage`, `PremiumMonthlyUsage`, and `ProfileBoost`.

- User identity/status/profile stage/phone verification/password hash/OTP/session version/socket presence/subscription fields are stored in `User`.
- Dating profile content, image keys, location GeoJSON, interests, prompts, verification and draft/active/deleted state are stored in `Profile`. A 2dsphere index is declared.
- Interactions/matches/block lists/chat messages/notifications are modeled separately. Chat has both the legacy embedded `Chat.messages` representation and the separate indexed `ChatMessage` model; `scripts/migrateChatMessages.js` copies legacy messages and previews but intentionally preserves embedded data.
- Premium account/subscription/usage/boost models and Razorpay order records exist. Runtime correctness still depends on the actual database indexes being built and data migrated.

## Integrations and background work

- MongoDB via Mongoose.
- AWS S3 for upload, deletion, and presigned media URLs. Uploads are held in memory; images are limited to 5 MB each (profile upload max 6; chat route max 2) and audio to 10 MB (one file). A process-level guard permits at most two concurrent uploads per process.
- Twilio SMS for OTP delivery. The durable outbox worker polls approximately once per second, atomically claims events, retries with exponential delay, and marks events failed after 10 attempts. Exhaustion is logged as an alert; no external alerting integration is visible.
- Razorpay order creation and webhook fulfillment. The webhook handler includes signature/order handling in source; no live payment validation was performed.
- Nominatim/location lookup is present in app controller/service code. `/location/geo` is public and should be considered an externally callable integration endpoint subject to its own service limits.
- Socket.IO authenticates a `socket` purpose token and checks active account, `authVersion`, and blocked token. Rooms/presence are associated with users/profiles. Outbox events deliver chat/match/notification updates.

## Performance priority: profile image delivery

| Priority | What the audit shows | Why it feels slow | Fix |
| --- | --- | --- | --- |
| 1 | Profile image keys remain original S3 key strings. New profile uploads also create `thumb` (200 px wide) and `card` (720 px wide) WebP objects, and the profile schema stores their keys in `imageVariants`. API image objects keep a stable `key`, return a card URL as `url`, expose `thumbnailUrl`/`cardUrl`, and fall back to the original until variants exist. | Card responses can use much smaller files. S3 presigned URLs still rotate, so the mobile image cache should use the stable S3 key as its cache key. The repository does not include the React Native app, and existing profiles need the backfill before they benefit. | Run `npm run images:backfill -- --limit=5` for an initial small batch and inspect it. Each run reports `lastProfileId`; continue with `--after-id=<lastProfileId>`. Missing S3 originals are warned and preserved in MongoDB so they do not block later batches. In React Native, use a caching image component such as `expo-image` with the S3 key as `cacheKey`, use card/thumb variants by context, and prefetch the next 3–5 cards. CDN delivery can be added later. |

### Evidence and implementation notes

- `src/middleware/upload.js` still caps profile uploads at 5 MB each and 6 files per request.
- `src/controllers/userProfileController.js` uses the profile-specific upload path while retaining the existing generic S3 upload helper for other media. It keeps originals in `Profile.images` and stores derivative keys in `Profile.imageVariants`.
- `src/services/s3_Service.js` auto-orients source images with Sharp, emits 200 px and 720 px WebP variants at quality 78, and strips metadata from the derivatives. Original objects are retained.
- `src/controllers/appControllers.js`, `src/controllers/guestDiscoveryController.js`, profile reads, match lists, notifications, and socket events return the card variant when available and fall back to the original. The returned `key` is stable for use as the React Native image cache key.
- `scripts/backfillProfileImageVariants.js` defaults to five incomplete profiles per run, uses deterministic variant keys, and skips completed mappings so it can be stopped and rerun. Missing S3 originals are counted separately and left unchanged; transient/provider/database failures keep the checkpoint before the affected profile. The script has not been run against a database in this review. Prefetching the next 3–5 cards remains mobile-client work; the mobile project is not in this repository.

### Suggested rollout

1. Run the backfill for a small batch and manually verify image orientation, dimensions, quality, and fallback behavior.
2. Continue with the returned checkpoint: `npm run images:backfill -- --limit=5 --after-id=<lastProfileId>`. After validation, `--limit=0` processes all remaining profiles after that checkpoint while still using a bounded Mongo cursor batch size.
3. Update the React Native image component to use the stable S3 key as `cacheKey`, select thumbnail/card variants by context, and prefetch the next 3–5 cards.
4. Measure representative image bytes and card image load latency before and after rollout. CDN work is optional follow-up.

## Security and reliability controls visible in source

- Helmet, CORS allowlist, request throttling, cookie auth, purpose-specific token guards, password hashing, OTP hashing, account lockout, token revocation, upload MIME/size/count constraints, upload concurrency cap, webhook raw body, and durable outbox retries are implemented.
- The OTP route purpose checks include compatibility routes for legacy shared-purpose tokens. This preserves rollout compatibility but broadens accepted legacy token purposes until old tokens expire.
- Rate limiting and lockout state are process-local; multi-instance deployments need shared coordination if global limits are required.
- CSRF protection is opt-in, while auth uses cookies. Confirm deployment sets `CSRF_ENFORCE=true` if the client/browser threat model requires it and verify CORS/Origin behavior.
- Guest quota is per anonymous cookie session. Clearing the cookie creates a new guest session; this is not a device identity control.
- Error responses may expose exception messages. Logs use both Pino and console logging; inspect deployment log access/retention and ensure secrets/PII are not emitted.
- `src/config/env.js` fails startup unless MongoDB, JWT and AWS credentials/bucket are present, even if a deployment intends not to use S3. Twilio, SMTP and Razorpay settings are optional at config-load time but their feature calls depend on provider configuration.
- `package.json` has `start` and `seed` scripts, but no test/lint/build scripts. The referenced `seed.js` is not present in the inspected file list. `backend-test-cases` contains a test specification, not an executed test suite.

## Remaining checks for the guest/login requirement

1. Confirm the mobile client calls `GET /guest/session`, sends guest coordinates to `POST /guest/profile/discover`, and calls `POST /guest/profile/seen` only when each card is visible. Preserve cookies and pass `excludeProfileIds` on resumed discovery.
2. Confirm mobile cookie persistence and onboarding transitions. The backend returns `socket_token` on profile GET under onboarding auth, but HTTP authentication still depends on the `accessToken` cookie being retained and sent.
3. Like interaction upserts and deduplicated notification outbox events are implemented. Confirm deployed unique interaction/outbox indexes and exercise racing requests against isolated MongoDB fixtures.
4. Review profile GET's exposure to onboarding-purpose sessions and ensure its returned user/profile fields are appropriate for each onboarding stage.
5. Decide whether CSRF enforcement and rate-limit/lockout state must be deployment-wide; configure appropriate shared infrastructure if multiple instances run.

## Evidence and limits

Reviewed `index.js`, `src/app.js`, all `src/routes`, `src/middleware`, `src/controllers`, `src/models`, `src/services`, `src/sockets`, selected config/utilities, `scripts/migrateChatMessages.js`, `package.json`, and the existing guest/login note. No credentials or `.env` values were opened or included. No tests, database queries, provider calls, or production requests were run.
