# LoveDating Backend API Test Cases

**Base path:** `/api/v1`  
**Test objective:** Verify route contracts, auth boundaries, state transitions, validation, dependency failure handling, idempotency, and scaling risks.  
**Status:** Planned; not executed.

## Shared test data and assertions

Prepare synthetic accounts: **A** and **B** with active profiles; **C** as an unrelated nonparticipant; **D** as blocked/deleted; and a fresh unverified phone account. For chat use a match between A and B. Prepare a test Razorpay order and provider sandbox/mocks. Keep IDs and secrets in local runner variables.

For every authenticated route, run at least one request with no cookie, a malformed/expired token, a token for the wrong purpose, and (where relevant) a deleted/blocked account. Verify both response and persisted state. For every mutation, repeat the request to check idempotency or explicitly documented repeat behavior. For all list APIs, test empty data, one page, next page, invalid cursor, and maximum page size.

| Test area | Shared assertions |
|---|---|
| HTTP contract | Correct method/path, status, stable response envelope, no stack traces or secret fields, correct content type. |
| Auth/authz | Anonymous caller rejected where required; A cannot read or mutate B/C-owned resources; disabled accounts are rejected. |
| Validation | Missing, null, empty, wrong type, malformed ID, boundary, over-limit, and unexpected fields do not cause an unhandled 500 or data corruption. |
| Persistence | Compare relevant MongoDB documents before and after each call; verify failed requests do not leave partial state unless a documented async operation was accepted. |
| Performance | Capture p50/p95/p99, Mongo command count/docs examined, response bytes, process RSS, event-loop delay, and external call counts. |

## Route-by-route coverage

### Authentication — `/api/v1/auth`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| AUTH-01 | `POST /init-registration` | Submit valid unused phone; inspect user, OTP expiry/attempt state, cookie, and SMS sandbox event. | Registration challenge created once; response and delivery status are accurate; OTP expires as configured. |
| AUTH-02 | `POST /init-registration` | Missing, malformed, duplicate-complete, duplicate-pending phone; parallel same-phone registration requests. | Invalid input is rejected; completed account is not overwritten; one canonical pending account/OTP remains after the race. |
| AUTH-03 | `POST /verify-phone` | No cookie; wrong-purpose token; correct registration token with missing, malformed, wrong, expired, and correct OTP. | Auth/validation failures are bounded; attempts cannot be bypassed concurrently; successful verification consumes OTP and advances only the intended account. |
| AUTH-04 | `POST /resend-phone-otp` | Anonymous request for own synthetic pending number, another pending number, unknown number, malformed number; repeat at quota boundary. | **Audit regression:** resend must require proof of the registration flow, enforce per-phone/IP cooldowns, and not enable arbitrary replacement/SMS pumping. |
| AUTH-05 | `POST /email/sign-in` | Valid credentials, unknown email, wrong password, invalid email, malformed body, deleted/blocked user. | Only active valid account authenticates; failures avoid account enumeration and do not disclose password/hash. |
| AUTH-06 | `POST /phone/sign-in` | Valid active phone; unknown/malformed phone; deleted/blocked user; repeat and rate-limit boundary. | A bounded OTP challenge is issued only for eligible accounts; response does not falsely claim SMS delivery. |
| AUTH-07 | `POST /phone/otp` | No verification cookie, wrong-purpose cookie, wrong/expired OTP, three bad attempts, correct OTP, repeated OTP. | Only valid phone-verification challenge succeeds; attempt cap is race-safe; successful OTP is one-time and returns intended session state. |
| AUTH-08 | `POST /forgot-password/phone` | Existing active, unknown, malformed, deleted/blocked phone; request flood. | Safe response and rate control; no unnecessary account-enumeration detail or unbounded SMS dispatch. |
| AUTH-09 | `POST /forgot-password/otp` | Valid reset challenge with wrong/expired/incorrect-format/correct OTP; concurrent guesses; reuse consumed OTP. | Only correct live OTP grants reset-purpose token; attempt count cannot be raced; reset OTP cannot be reused. |
| AUTH-10 | `PUT /forgot-password/password` | Missing confirmation, mismatch, weak password, reset token, regular token, reused token, valid password update. | Only reset-purpose token may update password; strong password required; sessions are invalidated per policy; never return password/hash. |
| AUTH-11 | `DELETE /delete/account` | Anonymous, invalid token, active account, already-deleted account, then retry authenticated profile/chat/payment calls. | Delete operation is idempotent or has clear conflict semantics; **audit regression:** deleted account's old token is rejected immediately across HTTP and sockets. |
| AUTH-12 | `POST /logout` | Valid session, repeated logout, expired/invalid session; test active socket and token reuse after response. | Cookie cleared, token revoked, socket disconnected; replay rejected. |

### Profile — `/api/v1/user/profile`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| PROF-01 | `GET /` | Valid active profile; no profile; missing/expired cookie; geocoder slow/429/5xx; S3 presign failure. | Profile data remains available when enrichment provider fails; no secret fields; latency bounded. **Audit regression:** geocoder failure must not hold request for 10 seconds. |
| PROF-02 | `PATCH /basic` | Valid full name/about/email/DOB/gender/height; missing, empty, wrong type, invalid date, invalid enum; partial upsert before profile exists. | Valid updates persist only allowed fields; errors return 4xx, not generic 500; DOB/business age limits enforced consistently. |
| PROF-03 | `PATCH /work` | Valid profession/details; blank/wrong type; profile absent. | Valid update persists; absent/incomplete profile has an intentional validation response. |
| PROF-04 | `PATCH /interests` | Empty array, valid array, duplicate/nonstring/oversized entries, object instead of array. | Normalize/reject by documented contract; bounded values; no type coercion surprises. |
| PROF-05 | `PATCH /preferences` | `lookingFor` and `whatImReallyInto` arrays; missing, null, wrong type, duplicates, oversized values. | Valid preferences persist; malformed payload is 4xx and cannot store unexpected types. |
| PROF-06 | `PATCH /lifestyle` | Valid fields, null/empty/wrong types, unknown field, profile absent. | Only supported fields change; value constraints enforced; profile stage changes only on successful persistence. |
| PROF-07 | `PATCH /location` | Valid coordinate boundaries, out-of-range, nonnumeric, null, missing; geocoder timeout/429; Mongo failure. | `[longitude, latitude]` order is correct; invalid coordinates rejected; persisted update and enrichment response semantics are clear despite provider outage. |
| PROF-08 | `PATCH /prompts` | Valid prompt list; empty list; missing heading/description; description at 180/181 chars; wrong types; profile absent. | Prompt validation matches schema; profile activation/profile-stage transition only occurs on committed update. |
| PROF-09 | `PATCH /password` | Wrong current password with valid new password; invalid/weak new password; missing fields; correct current password; reuse after password change. | **Audit regression:** wrong current password is rejected; password hash changes only after successful current-password verification; sessions follow revocation policy. |
| PROF-10 | `PATCH /preference` | Each supported Boolean/number; string booleans; min=max, min>max, out-of-range ages/distances; simultaneous updates. | Schema and API validation agree; invalid values do not persist; concurrent updates do not violate min/max invariants. |
| PROF-11 | `POST /images` | Add/remove images to 0/6 boundary; >6; invalid removeKeys JSON; remove foreign S3 key; partial S3 upload/delete failure; simultaneous updates. | Only owned keys can be removed; final profile image list is valid; **audit regression:** MongoDB/S3 converge after partial failures and cleanup retries. |

### Discovery and public app — `/api/v1/app`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| APP-01 | `GET /location/geo` | Valid IP/coordinate input, missing/invalid parameters, malformed upstream response, timeout/429/5xx. | Input validated; upstream failure maps to bounded controlled response without leaking stack/provider secrets. |
| APP-02 | `GET /sms/health` | Provider healthy, invalid credentials, timeout, missing env configuration. | Health response accurately reports dependency state without sending a billable SMS or exposing credentials. |
| APP-03 | `GET /profile/nearby` | Valid location/preferences; no profile; show-me disabled; cursor paging; invalid cursor; blocked/rejected/already-interacted users; large interaction history. | Correctly filters users/preferences, stable paging, no excluded profile leaks. **Audit regression:** query work remains bounded and history is not fully loaded into Node. |
| APP-04 | `GET /profile/my-likes` | Empty and populated incoming likes; cursor ties/invalid; deleted sender; blocked relationship; large history. | Only eligible incoming likes returned with stable bounded pagination and correct sender/visibility. |
| APP-05 | `GET /profile/super-likes` | Empty/populated list; cursor invalid/ties; blocked/deleted sender; maximum page. | Superlikes are scoped to caller and paginated without duplicates or unauthorized profile disclosure. |
| APP-06 | `GET /profile/my-dislikes` | Empty/populated list; cursor invalid/ties; deleted/blocked target; max page. | Only caller's eligible rejected profiles returned; cursor and page boundaries are stable. |
| APP-07 | `GET /profile/:profileId` | Valid, malformed, self, nonexistent, blocked profile IDs; unrelated user; unmatched/active relationship states. | Correct ownership/visibility and relationship actions; malformed ID returns 400, missing resource 404, no private fields leak. |
| APP-08 | `POST /profile/discover` | Age/distance boundaries, invalid types, advanced filters as arrays/scalars, pagination first/last page, no location, huge page number, blocked/interacted candidates. | Filters and age calculations are correct; page size bounded; excludes self/blocked/interacted records; query time bounded. |

### Interactions — `/api/v1/interactions`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| INT-01 | `POST /like` | Valid target, self, missing/malformed/nonexistent ID, blocked target, repeat like, reverse like, simultaneous mutual likes. | One interaction per pair; one match/thread per pair; no dangling target references; notifications/match events are idempotent under retry. |
| INT-02 | `POST /reject` | Valid target, self, missing/malformed/nonexistent ID, repeat reject, reject after like/superlike, blocked target. | State transition follows product rules; cannot create invalid/dangling interactions; repeat behavior is stable. |
| INT-03 | `POST /super-like` | Valid target, self, malformed ID, repeat request, reverse like/superlike, simultaneous requests. | Superlike and match state persist once; any premium quota is enforced atomically; no duplicate notifications/threads under retries. |

### Matches — `/api/v1/matches`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| MATCH-01 | `GET /` | Empty/populated matches; cursor invalid/ties; max/min limit; missing profile; blocked/unmatched pair. | Only active caller matches returned; page bounds enforced; related profile and thread data consistent. |
| MATCH-02 | `PATCH /:matchId/unmatch` | Participant unmatches; nonparticipant; malformed/nonexistent/already-unmatched ID; repeat requests; immediately send chat using old thread. | Only participant can unmatch; transition is idempotent; **audit regression:** send/edit mutations fail once unmatched. |

### Chat — `/api/v1/chat`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| CHAT-01 | `POST /threads` | Empty, 1, 50, and >50 active threads; invalid limit/cursor; nonparticipant; presign failure. | Only caller's active-match threads returned; limit clamped; no N+1 explosion or arbitrary thread exposure. |
| CHAT-02 | `POST /message` | Text, media, empty message, invalid type, missing thread, nonparticipant, closed/unmatched/blocked thread; parallel first sends; concurrent sends to existing thread. | Authorized active participants only; message has valid bounded content; one canonical history and no lost messages. **Audit regression:** concurrent first sends create exactly one chat record. |
| CHAT-03 | `POST /media` | Valid images, wrong MIME, zero/over-count/oversize, concurrent max-size uploads, S3 failure/partial success. | Bounded request/memory; files validated; failed upload cleans up partial objects; only authorized user receives keys. |
| CHAT-04 | `POST /media/audio` | Valid audio, wrong MIME, 50 MiB boundary and over-limit, two max files concurrently, S3 outage. | Total upload is bounded; process memory remains stable; provider failure is explicit and retry-safe. |
| CHAT-05 | `GET /:threadId/messages` | Participant/nonparticipant; empty/history page; cursor before/after data, malformed cursor, media signing failure; very large history. | Only participants read; newest/older pages have stable cursor; bounded database transfer and response size; signed URLs are private. **Audit regression:** does not load all history into memory. |
| CHAT-06 | `PATCH /:threadId/read` | Participant reads, nonparticipant, unmatched/blocked thread, repeated calls, concurrent incoming messages. | Only eligible messages from the other participant marked read; operation idempotent and bounded. |
| CHAT-07 | `POST /:threadId/messages/:messageId/report` | Valid report, missing/invalid IDs, nonparticipant, self-report, invalid/oversized title/description, duplicate report. | Reporter must be participant; message ownership/context checked; valid limits enforced; duplicate behavior defined. |
| CHAT-08 | `PUT /:threadId/message/:messageId` | Sender edits, recipient edits, missing/deleted/media-only message, blank/over-5000 chars, simultaneous delete/edit, unmatched thread. | Only sender edits an eligible message; constraints enforced; state races do not resurrect deleted content. |
| CHAT-09 | `DELETE /:threadId/message/:messageId` | Sender deletes; recipient/nonparticipant; missing/already-deleted ID; simultaneous edit/read; verify media key cleanup/privacy. | Only sender deletes; deletion is idempotent or returns documented conflict; sensitive message/media content is no longer exposed. |

### Notifications — `/api/v1/notifications`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| NOTIF-01 | `GET /` | Empty and large inbox; limits 1/normal/max/huge/negative; invalid cursor and equal timestamps; sender image presign failure. | Caller-only results; bounded limit; stable cursor; invalid cursor is 400; unread count accurate; image provider failure does not fail entire page. |
| NOTIF-02 | `PATCH /read-all` | No notifications, several unread, already-read, concurrent incoming notifications. | Only caller's unread notifications are updated; repeat is safe; concurrent new unread state is not accidentally lost. |
| NOTIF-03 | `PATCH /:id/read` | Own ID, another user's notification ID, malformed/nonexistent ID, repeated read. | Own record marked read; foreign record indistinguishable from missing or forbidden per contract; no cross-user mutation. |

### Blocks — `/api/v1/profile-block`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| BLOCK-01 | `POST /:profileId/block` | Valid, self, malformed/nonexistent target, repeat block, reason types/lengths, active match with long chat history, concurrent block/message. | Block is idempotent; match/thread/chat state closes; interactions cleared; blocked profiles hidden both directions; partial failure recoverable. |
| BLOCK-02 | `POST /:profileId/unblock` | Existing/no block; wrong blocker; malformed ID; unblock then rediscover/re-match; existing blocked thread. | Only block owner can unblock; previous chat does not silently reopen; rediscovery follows defined policy. |

### Premium — `/api/v1/premium`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| PREM-01 | `GET /me` | Free account; active/expired/upcoming subscription; exact expiry boundary; concurrent refresh calls; missing account. | Expiry and plan transitions are consistent; counters use expected timezone/day/month; reads do not create duplicate accounts/subscriptions. |
| PREM-02 | `GET /boost` | No boosts; active/upcoming/expired boosts; multiple expired rows; concurrent reads; large history. | Expired boosts transition once; active/upcoming classification correct; result size bounded or intentionally paginated. |

### Razorpay — `/api/v1/rz`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| PAY-01 | `POST /create-order` | Valid boost/premium plans; invalid plan/type/currency/notes; deleted account; provider timeout/5xx; Mongo failure after provider creates order; repeated identical request. | Server chooses amount from trusted plan config; no client amount accepted; provider failure is controlled; orphan provider orders are reconciled; no unauthorized account purchase. |
| PAY-02 | `POST /webhook` (raw JSON) | Missing/bad signature, malformed JSON, unknown event/order, failed/authorized/captured events, amount/currency/payment mismatch, duplicate event. | Signature checked against exact raw bytes; invalid event rejected; valid unknown event acknowledged safely; order and entitlement states verified. |
| PAY-03 | `POST /webhook` concurrency | Send 20 simultaneous identical valid captured events; repeat after forcing failure between entitlement insert and completion marker. | **Audit regression:** exactly one boost/subscription per order/payment; retries recover stuck processing without duplicate charges/entitlements. |

### Referral and help — `/api/v1/referral`, `/api/v1/help`

| Case | Route | Scenario and steps | Expected result |
|---|---|---|---|
| REF-01 | `GET /referral` | Existing code; no code; concurrent first fetches; uniqueness collision; missing profile. | One stable unique code is assigned; race resolves without 500 or overwriting another profile's code. |
| HELP-01 | `POST /contact-us` | Valid contact; missing/invalid fields; wrong types; over schema lengths; repeated flood. | Authenticated owner only; validated bounded fields; abuse rate-limited. |
| HELP-02 | `GET /contact-us` | Empty, pending/in-progress/closed/resolved-age boundary, large account history. | Only caller's records; 30-day resolved rule correct; bounded/paginated response for large history. |
| HELP-03 | `POST /report-incident` | Each valid type; invalid type; short/oversized description; optional reported person edge cases; repeated flood. | Authenticated owner only; allowed incident enum and length enforced; records scoped and rate-limited. |
| HELP-04 | `GET /report-incident` | Empty, each state, resolved cutoff, large history. | Only caller's reports; status/date filter correct; list bounded or paginated. |

## Cross-cutting audit regression and resilience scenarios

| Case | Scenario / injection | Pass criteria |
|---|---|---|
| REL-01 | Send 20 parallel likes in both directions between A and B. | One pairwise match, one thread, no duplicate entitlement/notification side effects; no unhandled duplicate-key 500. |
| REL-02 | Unmatch active A/B, then attempt send/edit/delete/read as both participants. | Every mutation follows the chosen post-unmatch policy; if chat is closed, all writes return a controlled 4xx and state stays unchanged. |
| REL-03 | Delete/disable D, retain its old cookie and socket token, call every authenticated route class. | Every protected controller and socket rejects D; no profile data, message access, mutations, or order creation remain possible. |
| REL-04 | Run duplicate Razorpay captured webhook delivery concurrently and sequentially after a simulated crash. | One paid order and one business entitlement; retries are acknowledged after successful recovery; event/payment IDs are auditable. |
| REL-05 | Force Twilio/S3/Nominatim/Razorpay timeouts, 429s, malformed success bodies, and 5xxs. | Controlled API response; no unhandled rejection; bounded timeout; durable retry/outbox where needed; no false “delivered” success. |
| REL-06 | Upload two files where one S3 operation succeeds and the other fails; then fail Mongo save and object deletion in separate runs. | No silent dangling DB keys or untracked objects; cleanup/reconciliation retries converge to DB/S3 consistency. |
| REL-07 | Grow one conversation from 1k to 100k messages and issue small history pages while measuring BSON size and request work. | Request transfer/work scales with page size after remediation; document size remains bounded; no message loss under concurrent writes. |
| REL-08 | Grow nearby profile interaction history from 10k to 1M and request one page. | Mongo work and Node memory do not scale linearly with the full history; page latency remains within agreed SLA. |
| REL-09 | Run concurrent 2 x 50 MiB audio uploads plus normal authenticated API traffic on a constrained staging instance. | Process does not OOM; unrelated p95 latency and error rate remain within agreed limits; upload limits enforced. |
| REL-10 | Request max-size thread/match/notification pages while simulating S3 presign latency. | Query/provider operations are bounded; provider slowness is isolated; API latency and memory stay within target. |
| REL-11 | Deploy to a preview target, exercise cold start, health check, DB outage/reconnect, sockets across two instances, and instance restart. | Platform lifecycle supported; health reports dependency state; socket presence/reconnect is correct across instances or limitation documented. |
| REL-12 | Burst auth, OTP, order creation, and notification endpoints from many IPs and one IP. | Per-route quotas and shared-store behavior match policy across multiple instances; provider spend/request concurrency remains bounded. |

## Load and fault test profiles

Run these only after establishing a staging baseline and agreed SLA. Increase load gradually; stop on error-budget, memory, or dependency safety limits.

| Profile | Workload | Measurements |
|---|---|---|
| Smoke | 1–5 virtual users; one operation per route using fixtures. | Route availability, contract, baseline latency, and unexpected 500s. |
| Normal load | Expected peak concurrent users and realistic read/write mix for 15–30 minutes. | p50/p95/p99, throughput, error rate, DB pool wait, CPU/RSS, event-loop delay, S3/Twilio/Razorpay call rate. |
| Spike | Ramp from normal to 3x expected peak within 1 minute, then recover. | Queue/backlog growth, rate-limit correctness, recovery time, dropped side effects, connection saturation. |
| Soak | Expected peak sustained for 2–4 hours with message/profile growth. | Memory/handle growth, query latency drift, stale socket presence, document growth, worker retry backlog. |
| Dependency fault | Inject one dependency outage at a time, then restore it. | Request isolation, fallback behavior, retry storm prevention, recovery and duplicate-effect checks. |

## Execution recording template

For each run, record:

```text
Case ID:
Build / commit:
Environment (isolated staging only):
Fixture IDs (synthetic):
Request method + path:
Redacted request payload/query:
Response status + redacted body:
Latency (p50/p95/p99 if load run):
Database before/after state:
Provider/mock events:
Logs/trace/correlation ID:
Pass / fail / blocked:
Notes and follow-up defect ID:
```

