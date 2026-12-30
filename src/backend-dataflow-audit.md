# Backend Dataflow and Infrastructure Audit

**Scope:** Static review of the backend source tree and deployment configuration in this repository. This describes code paths and persisted models as implemented, not production database state. No `.env` values, provider calls, database records, or live deployment settings were inspected.

## 1. Executive summary

The backend is a Node.js ES module application built on Express 5 and Mongoose/MongoDB. HTTP requests flow through global security, CORS, rate limiting and parsing middleware, then a versioned router, controller, and MongoDB model operations. S3, Twilio, Razorpay, and Socket.IO are integrated around those flows. OTP delivery, notification persistence/delivery, chat events, and S3 deletion use a MongoDB outbox in the persistent-server configuration.

The core data model separates account identity (`User`) from public/dating profile data (`Profile`), with profile preferences, interactions, matches, chat threads/messages, notifications, blocks, support reports, purchases, and outbox tasks in separate collections. Relationships are represented by ObjectId references and enforced selectively through unique indexes; there are no declared MongoDB transactions around the primary multi-document match, chat, or outbox flows.

The most consequential source-level findings are:

1. Chat edit and delete handlers call `chat.save()` although `chat` is not declared in either handler. They mutate a `ChatMessage` instance, so these operations fail before persisting the intended change.
2. The Vercel handler path does not initialize Socket.IO or the outbox worker. HTTP requests can enqueue durable events, but this deployment path has no visible consumer to deliver socket events, OTPs, or queued S3 deletions.
3. The `/v1` aliases are mounted for Vercel path rewriting, but rate limiters are attached only to `/api` paths. Requests reaching the alias path therefore do not receive the configured general, OTP, or guest limits.
4. Interaction persistence and match/thread creation span several MongoDB writes without a transaction. Unique indexes reduce duplicate records but do not make the full business action atomic.
5. Both embedded `Chat.messages` and standalone `ChatMessage` storage remain in the schema. Current message operations primarily use `ChatMessage`; `Chat` remains a legacy/summary read path, which creates migration and consistency risk.
6. `ChatThread.participants` declares `ref: "User"`, while match creation stores profile IDs there and chat handlers compare them with `Profile._id`. The schema reference does not match the stored identifiers.

## 2. Runtime and request infrastructure

### Local or persistent Node server

`index.js` connects to MongoDB, creates an HTTP server, attaches Socket.IO, stores the Socket.IO instance on the Express app, starts the outbox polling worker, installs socket authentication and presence handlers, and listens on `PORT`. The listener starts only when `index.js` is executed directly.

Socket.IO uses the configured client origin and credentialed CORS. Authenticated sockets join profile/user rooms through the socket helpers; disconnects update presence. The outbox worker is passed the active Socket.IO instance for notification, chat, and match delivery.

### Vercel/serverless path

`vercel.json` sends all paths to `index.js`. The exported handler connects/reuses the Mongoose connection and then invokes Express. It skips database setup for `/health` and `OPTIONS`. The server startup path is not run when imported as a serverless request handler, so this path has no visible Socket.IO server or outbox worker startup.

`src/app.js` mounts both `/api/v1/...` routes and `/v1/...` aliases. The aliases appear intended for Vercel requests where `/api` is stripped. Confirm the actual Vercel rewrite behavior in the deployed environment; the source alone cannot prove which URL reaches Express.

### Express middleware order

The application applies Helmet, credentialed CORS, `trust proxy = 1`, rate limiting, Morgan request logging, the Razorpay raw-body webhook route, JSON and URL-encoded parsers (10 MB), cookie parsing, an opt-in CSRF header/origin check, health route, API routers, optional React static serving/fallback, a JSON 404, and a final error handler. Helmet is applied a second time before route mounting with a custom image CSP directive.

Configured process-local rate limits:

| Scope | Limit | Attached paths |
| --- | --- | --- |
| General API | 300 requests / 15 minutes | `/api` |
| OTP operations | 5 requests / 15 minutes | Registration init, registration resend, phone sign-in, recovery phone initiation under `/api/v1` |
| Guest discovery | 60 requests / 15 minutes | `/api/v1/app/guest` |

The limiter configuration does not specify a shared store. Its counters are therefore local to the Express process unless deployment/runtime wiring provides additional behavior. The `/v1` aliases are mounted after these path-specific limiter registrations and do not match them.

The webhook is registered before JSON parsing and uses `express.raw({ type: "application/json" })`, which preserves the bytes needed for signature verification.

## 3. Route surface and trust boundaries

All paths below are shown under the canonical `/api/v1` prefix. The same groups are also mounted under `/v1`.

| Group | Route suffixes | Access and purpose |
| --- | --- | --- |
| Auth | `POST /init-registration`, `/verify-phone`, `/resend-phone-otp`, `/email/sign-in`, `/password/sign-in`, `/phone/sign-in`, `/phone/otp`, `/forgot-password/phone`, `/forgot-password/otp`; `PUT /forgot-password/password`; `POST /logout`; `DELETE /delete/account` | Public initiation/login endpoints; temporary registration or recovery-token middleware on OTP steps; purpose guards on current login/recovery verification routes; authenticated logout/deletion. Compatibility route registrations also accept legacy OTP purpose claims. |
| Profile | `GET /user/profile`; `PATCH /basic`, `/work`, `/interests`, `/preferences`, `/lifestyle`, `/location`, `/prompts`, `/password`, `/preference`; `POST /images` | Uses `profileAuth`, which supports profile/onboarding access as well as normal access; image writes add upload guard and Multer validation. |
| App/discovery | `GET /location/geo`, `/sms/health`, `/guest/session`; `POST /guest/profile/discover`, `/guest/profile/seen`; authenticated `GET /profile/nearby`, `/profile/my-likes`, `/profile/super-likes`, `/profile/my-dislikes`, `/profile/:profileId`; `POST /profile/discover` | Guest browsing uses a separate guest cookie. Other profile discovery routes require `userAuth`. |
| Interactions | `POST /like`, `/reject`, `/super-like` | Authenticated; stores interaction and may create a match, chat thread, and durable notification/socket events. |
| Matches | `GET /`; `PATCH /:matchId/unmatch` | Authenticated match list and unmatch operations. |
| Chat | `POST /threads`, `/message`, `/media`, `/media/audio`; `GET /:threadId/messages`; `PATCH /:threadId/read`; `POST /:threadId/messages/:messageId/report`; `PUT` and `DELETE /:threadId/message/:messageId` | Authenticated; controllers resolve the caller's `Profile` and validate thread membership. Media endpoints use upload concurrency and file validation middleware. |
| Notifications | `GET /`; `PATCH /read-all`; `PATCH /:id/read` | Authenticated recipient-scoped reads and updates. |
| Blocking | `POST /:profileId/block`, `/unblock` | Authenticated; intended to update block state and related matching/chat interaction state. |
| Help | `POST` and `GET /contact-us`; `POST` and `GET /report-incident` | Authenticated user support/report records. Admin-oriented controller functions are not exposed by these routers. |
| Premium | `GET /me`, `/boost` | Authenticated subscription, usage, and boost reads. |
| Razorpay | `POST /create-order`; plus root `POST /api/v1/rz/webhook` | Authenticated order creation; webhook is unauthenticated at HTTP middleware level and is protected by provider signature verification. |
| Referral | `GET /` | Authenticated referral-code read/generation. |

Authentication uses an HTTP-only `accessToken` cookie. The auth middleware verifies JWT claims, checks token revocation via `BlockedToken`, loads the user status/auth version, and rejects inactive or stale sessions. `Profile` access is resolved from the authenticated `User` ID. Password hashes, OTP material, and token secrets are selectively hidden in Mongoose reads. New OTPs are represented by hashes on `User`; delivery work is queued through the outbox and rechecks the current code before sending.

## 4. End-to-end dataflows

### Registration, login, and account lifecycle

1. Registration init validates a phone, checks current and recently deleted ownership, generates an OTP, creates/updates a `User`, and issues a short-lived verification cookie.
2. OTP delivery is queued as `otp.send` in `OutboxEvent`. In persistent-server mode the worker validates that the event still matches the user's current OTP, sends through Twilio, retries failures, and scrubs OTP payload after completion or retry exhaustion.
3. Phone verification updates user verification/profile stage and allows profile onboarding. Profile mutations write `Profile` and/or `Preferences`; completing prompts can upgrade the cookie to normal `grant_access` access.
4. Password and OTP login update user login state and issue a session cookie. Password failures use the lockout service. Login/recovery OTP flows use temporary JWT purposes and route guards.
5. Logout revokes the current token through `BlockedToken`; account deletion changes account status, increments `authVersion`, clears/terminates relevant sessions and sockets, records a deleted phone tombstone, and defers personally identifying user-field purge via a retention helper. The purge helper exists, but no scheduler invocation is visible in server startup.

### Profile and discovery

Profile controllers read the caller's account/profile, update profile fields and preferences, compute completion, and return profile/discovery data. Profile images remain original S3 keys in `Profile.images`; new profile uploads additionally write 200 px thumb and 720 px card WebP objects and persist their keys in `Profile.imageVariants`. Profile/discovery/avatar reads prefer the card variant and fall back to the original. A small-batch backfill script handles old keys. Location is stored as a GeoJSON `Point` with a `2dsphere` index and a cached human-readable label; the location service is used when updating geolocation data.

Authenticated discovery combines profile eligibility, user status, preference filters, geospatial constraints, previous interactions, blocks, and pagination. Guest discovery uses `GuestDiscoverySession`: the raw random token is placed in an HTTP-only cookie, only its SHA-256 hash is stored, sessions expire after 30 days via a TTL index, and seen/presented profile IDs support a 15-profile per-session limit. The guest route returns limited card fields and resolves image URLs through S3 signing.

### Likes, matches, and notifications

Like/reject/super-like requests resolve the caller's profile and upsert one `Interaction` per ordered profile pair. For likes/super-likes, the controller checks for a reciprocal positive interaction. On reciprocity it upserts a canonical sorted `Match` and a unique `ChatThread`, then enqueues notification and match socket events. The worker persists notifications idempotently using the outbox event ID and emits realtime events when Socket.IO is available. A non-reciprocal like queues a deduplicated notification; super-like notification enqueue currently has no explicit dedupe key.

`Notification` records support recipient-scoped, newest-first pagination and read state. Notification rows are persisted asynchronously by the outbox consumer rather than in the same write as the interaction/match operation.

### Chat and media

After resolving the account's profile, a chat operation checks `ChatThread.participants`; send-message also verifies the referenced match remains active. Message creation is primarily in the standalone `ChatMessage` collection. `ChatThread` carries the last-message preview/time, and a `chat.new` outbox event supports realtime delivery. Reads use a bounded cursor query on the thread/message index and update read state. Message media is uploaded to S3 under a user-specific key prefix; persisted messages store the key and response/socket paths generate presigned URLs.

There are two message storage representations in source. `Chat` contains embedded message documents and is still queried for summaries/legacy message count paths. `ChatMessage` is the separate indexed collection used for current send/read/report paths. A migration script copies embedded data into the standalone collection while preserving the old embedded data.

### Billing and entitlement fulfillment

The authenticated order endpoint validates a configured purchase plan, creates a Razorpay order, and stores a local `RazorpayOrder` with user, amount, purchase type, plan, receipt, and fulfillment state. The raw webhook handler validates the HMAC signature, associates the Razorpay order/payment to the local record, and invokes `fulfillPaidOrder`. The fulfillment service creates boost or premium entitlement records and reconciles the `PremiumAccount` projection. `PremiumSubscription` and `ProfileBoost` retain time-bounded entitlement history; daily/monthly usage models track feature consumption.

### Support and moderation

Contact requests are stored in `Contact`; incident reports in `ReportIncident`; message reports are embedded within `ChatMessage` report subdocuments. Block records use directed profile pairs and a unique index. Controllers also update or consult interaction, match, chat, and notification state to hide/close blocked relationships. The source has no mounted admin route group for moderation status changes.

## 5. MongoDB collection map

Mongoose collection names are generally pluralized model names; the table lists logical model names and principal keys rather than a guaranteed live collection inventory.

| Model | Role and key fields | Key indexes/constraints visible in schema |
| --- | --- | --- |
| `User` | Account identity, phone/email, password hash, profile stage/status, verification, OTP, auth version, socket/push presence, deletion timestamps | Unique sparse email and phone; status, last active, socket ID indexes |
| `Profile` | Dating-card data, images/S3 keys, DOB/gender, GeoJSON location, interests/prompts, referral codes, profile state | Unique `userId`; `2dsphere` location |
| `Preferences` | Discovery distance/age, visibility, notification and privacy options | Unique `userId` and unique `profileId` |
| `Interaction` | Directed profile action and type (`like`, `reject`, `superlike`) | Unique `{fromUserId,toUserId}`; individual endpoint indexes |
| `Match` | Canonical pair, active/unmatched state and timestamps | Unique `{userOneId,userTwoId}` |
| `ChatThread` | Match reference, profile participants, state, preview/time, block metadata | Unique `matchId`; participants index |
| `ChatMessage` | One message per document, sender, type/content/media, read/edit/delete state, embedded reports | `{threadId,createdAt,_id}` and `{threadId,senderProfileId,isRead}` |
| `Chat` | Legacy per-thread embedded message array and summary | Unique `threadId` |
| `Notification` | Recipient, sender, kind, copy, read state, optional reference/outbox id | Recipient/time; partial unique outbox event ID |
| `OutboxEvent` | Durable task type/payload, dedupe, claim/retry/error state | Status/availability scan; sparse unique dedupe key |
| `Block` | Directed blocker/blocked profile and reason | Unique ordered pair; reverse blocked lookup index |
| `BlockedToken` | Revoked JWT ID, owning user and expiry | Unique JWT ID; TTL on expiry |
| `GuestDiscoverySession` | Hashed cookie token, seen/presented profile IDs and expiry | Unique token hash; TTL on expiry |
| `DeletedPhone` | Phone tombstone and deletion owner/time | Sparse unique phone index |
| `Contact` | Support request fields and workflow status | User, type, and status indexes |
| `ReportIncident` | Safety/report category, description, workflow status | User, incident type, status, resolved time indexes |
| `RazorpayOrder` | Provider order/payment, amount, purchase plan and fulfillment state | Unique provider order ID and receipt; user/status/payment/fulfillment indexes |
| `PremiumAccount` | Current premium/free projection for a profile | Unique profile; plan/expiry indexes |
| `PremiumSubscription` | Purchased subscription term and lifecycle | Unique order; profile/status/start index |
| `ProfileBoost` | Purchased boost period and lifecycle | Unique order; profile/status/expiry index |
| `PremiumDailyUsage` | Profile/date like usage | Unique `{profileId,date}` |
| `PremiumMonthlyUsage` | Profile/month super-like usage | Unique `{profileId,month}` |

The schema uses refs but MongoDB does not enforce relational foreign keys. Integrity depends on controller/service checks, indexes, and operational index creation. Some schemas define indexes explicitly while other query patterns may benefit from additional compound indexes; this review did not inspect deployed index state or explain plans.

## 6. Findings and recommended follow-up

### Critical correctness: edit/delete message persistence

In `src/controllers/chatControllers.js`, edit and delete load a `ChatMessage` into `targetMessage`, mutate it, then invoke `await chat.save()`. No `chat` binding exists in either function. The `ReferenceError` is caught and returned as an internal server error, while the mutated document is not saved. Replace those calls with `targetMessage.save()` (and update the thread preview when editing/deleting the latest message) before relying on these operations.

### High impact: serverless side effects have no consumer in source

`startOutboxWorker` is called only by `startServer()` in `index.js`, alongside Socket.IO setup. Vercel imports the handler and connects MongoDB but does not call `startServer()`. Therefore outbox-backed tasks can remain pending in that path. Choose and document an execution model for background work (persistent worker, scheduled function, or another queue consumer) and provide a realtime delivery strategy compatible with the deployment topology.

### High impact: rate-limit path coverage

The `/v1` route aliases bypass the limiters mounted at `/api` and `/api/v1/...`. Apply equivalent limits to both prefixes or normalize the request path before rate limiting. If the service is scaled across workers/instances, configure a shared rate-limit store so per-client limits are consistent.

### High impact: non-atomic multi-document domain actions

Interaction writes, match/thread upserts, and outbox enqueues occur as separate operations. A failure after an earlier write can leave an interaction without its expected match/event, or a match without a thread/event. Similar partial progress is possible in message creation, thread summary update, and outbox enqueue. The handlers contain some compensating cleanup, but it is not a transaction. Consider MongoDB transactions where supported, or explicitly designed idempotent repair/reconciliation flows and stable dedupe keys for all retryable events.

### High impact: duplicate chat persistence models

`Chat` embeds messages while `ChatMessage` stores one message per row. Current write/read paths are split between them (including thread summary reads), and edit/delete currently target the standalone model but fail to save. Define one authoritative store, migrate/verify legacy data, and remove or clearly isolate compatibility reads to avoid divergent message state.

### Medium: chat participant reference points at the wrong model

`src/models/chatThread.js` declares `participants` as references to `User`. `createMatchAndChatThread` supplies canonical `Profile` IDs, and chat authorization compares participants to the caller's profile ID. Change the declared ref to `Profile` or change the stored identifiers and corresponding checks together; otherwise `populate("participants")` and schema-driven consumers will resolve against the wrong collection.

### Medium: account deletion retention is not scheduled

`purgeExpiredDeletedUsers` exists and clears selected user PII after the configured retention period, but no startup or scheduled invocation is visible. Wire it to an operational scheduler and verify that related profile, media, notification, chat, and billing retention requirements are explicitly handled. The helper only updates `User` fields in the inspected implementation.

### Medium: operational visibility and serverless lifecycle

Outbox retries are logged and terminal failures are logged as alerts, but no external alert integration is visible. The polling worker is process-local and guarded by a module-level polling flag; this prevents overlap only within one process, while cross-process claims rely on atomic `findOneAndUpdate` and the lease. Track queue age, pending/failed counts, delivery latency, and lease recovery across deployments.

### Medium: deployed schema/index verification

Schema definitions include important uniqueness and TTL constraints, but this static audit cannot confirm those indexes exist in the deployed database, especially for additive/background indexes. Confirm index creation and duplicate data handling as a deployment/migration task before depending on uniqueness or expiration behavior.

## 7. Suggested verification sequence

1. Fix and exercise chat edit/delete against an isolated MongoDB fixture; verify stored message content/deletion flags and resulting thread preview.
2. Confirm production URL rewriting and ensure both `/api/v1` and `/v1` paths receive equivalent auth-sensitive rate limits.
3. Inspect the actual deployment topology and prove a live consumer processes OTP, notification, chat, and S3 deletion outbox events in each environment.
4. Verify MongoDB indexes and identify multi-write flows that require transaction support or repair jobs.
5. Decide and document one canonical chat message collection and execute a migration/consistency check for legacy embedded messages.
6. Add an operational schedule for retention purging and alerting/metrics for outbox failures, if those jobs are part of the intended policy.

## 8. Review limits

This audit is based on the checked-in source and configuration. It does not validate runtime behavior, production environment variables, live MongoDB schemas/indexes/data, cloud IAM, provider dashboard configuration, traffic patterns, external alerting, or frontend/client integration. The existing `src/app-audit.md` remains the broader product/API audit; this document focuses on dataflow, storage, routing, and runtime infrastructure.
