Part 1: Verifying Your Two Reported Issues Against the Document
Issue 1: Login via OTP only, no password required — CONFIRMED (by design, but flawed for your product)
The document explicitly states this in Section 5 and Section 11:

Section 5, line 7: "OTP login endpoint explicit hai: har accepted call OTP bhejne ka kaam queue karta hai, chahe account par password bhi configured ho."

Section 11, bullet 4: "OTP login aur password login alag endpoints hain. OTP route password ki maujoodgi check nahi karta; password route OTP enqueue nahi karta."

Root cause in code (inferred from doc): POST /api/v1/auth/phone/sign-in only checks:

user exists

status: active

isPhoneVerified: true

It does not check whether users.password is set. So any phone-verified user gets an OTP and can log in without ever proving password knowledge. Password login (/password/sign-in) is a parallel path, not a gated one.

Why this is a real security problem:

Password becomes cosmetic. An attacker with SIM-swap / SMS interception access bypasses the password entirely.

No "something you know + something you have" combination is enforced.

If a user sets a strong password expecting it to protect the account, it doesn't.

Fix direction: Make OTP login conditional. If users.password exists → OTP login must be followed by password verification (or disabled entirely in favor of password login). If no password → OTP-only is acceptable (passwordless onboarding path).

Issue 2: Delete account → re-signup with same phone → "user already exists" — PARTIALLY CONFIRMED, and the doc contradicts itself
The document says the intended behavior is reactivation, but the symptom you're seeing ("user already exist") suggests the code path differs from the doc's description. Here's the contradiction:

Section 3, step 2 (init-registration) says:

"active aur profileStage: "complete" account ko duplicate ke roop mein 400 milta hai."

Section 8, step 1 says:

"POST /init-registration deleted phone ko reject nahi karta. Existing deleted users row par OTP fields update karta hai."

But Section 3, step 2 also says the lookup is on users collection by phone. If the query is:

js
User.findOne({ phone })  // or findOneAndUpdate with upsert
and the duplicate check is:

js
if (user.status === 'active' && user.profileStage === 'complete') throw 400
then a deleted user should pass. So why "user already exist"?

Three likely real-world causes (need to verify against actual code):

The duplicate check doesn't filter by status correctly. If it's if (existingUser && existingUser.profileStage === 'complete') without checking status !== 'deleted', a deleted user with profileStage: 'complete' (which is preserved per Section 8, step 5) triggers the 400.

A separate uniqueness/validation layer rejects before the controller. Mongoose unique: true on phone throws E11000 if any insert/upsert path is misconfigured. Section 8 says "naya User row create nahi karta" — but if the upsert uses $setOnInsert with a conflicting unique key, or if a profile creation path tries to insert, you'd get a duplicate error surfaced as "user already exist."

The error message is coming from a different layer than the doc describes. The doc's "duplicate = 400" is for active + complete. Your app's "user already exist" could be:

a Mongoose duplicate-key error handler mapping to a generic message, or

the profileStage: 'complete' check running before the status: 'deleted' check, or

registrationAuth middleware rejecting the deleted token (Section 8 says registrationAuth allows deleted — but only if the JWT purpose and authVersion match; if authVersion was incremented on delete, the OTP-init cookie issued after delete should be fine, but a stale flow could fail).

The doc's own "boundaries" section (Section 11) admits the risk:

"Account delete soft delete hai... Same phone registration par existing identity reactivation hoti hai."

So the design says reactivation works, but your runtime says it doesn't. This is exactly the kind of doc-vs-code drift you need to eliminate. You must instrument the init-registration handler with the actual branch taken.

Part 2: Full Flow Audit — Every Issue Found in the Document
I'll go flow-by-flow. Severity: 🔴 Critical / 🟠 High / 🟡 Medium / 🔵 Low.

A. Signup / Registration Flow
#	Issue	Severity	Detail
A1	OTP stored in plaintext in users.otp.code and in outboxevents.payload	🔴	Section 2 + 10. DB breach or outbox log leak = OTP theft. Must hash OTP (bcrypt/argon2) or at minimum HMAC with server secret.
A2	Outbox event payload never deleted on success	🔴	Section 10, step 6: "delivered event document/payload ko is code path mein delete nahi karta." OTPs accumulate in DB forever. GDPR/DPDP violation + permanent OTP leak surface.
A3	OTP persisted before SMS enqueue succeeds	🟠	Section 11, bullet 1. If enqueue fails, user has an OTP in DB they never received; retry logic on client creates OTP churn/race.
A4	No transaction across users + outboxevents writes	🟠	Section 11, last bullet. Partial state on crash. Use MongoDB sessions/transactions or make enqueue idempotent + reconciler.
A5	profileStage labels updated by controllers but not enforced by middleware	🟠	Section 11: "profile middleware route-by-route strict stage ordering enforce nahi karta." A user can hit /prompts before /password. Breaks onboarding invariants and the "complete" gate.
A6	Profile email ≠ auth users.email; basic profile update silently doesn't create login identity	🟠	Section 2 "Email distinction" + Section 11. Users think they have email login; they don't. Confusing + support burden. Either unify or explicitly block email in profile if not verified as auth email.
A7	Registration OTP = 3 min, login OTP = 10 min — inconsistent	🟡	Section 11. Not a bug but inconsistent UX/security posture. Standardize or document why.
A8	Profile.fullName required at schema level but basic controller allows partial	🟡	Section 3 "Profile creation detail." Validation outcome is input-order-dependent. Make controller validation match schema or use runValidators consistently.
A9	runValidators: false on image upsert allows incomplete profile rows	🟡	Section 3. Orphan profile docs possible.
A10	No rate-limit / lockout on OTP verification attempts beyond 3-per-OTP	🟡	Section 3 step 7 + Section 5. Per-OTP attempt cap exists, but attacker can re-request OTP repeatedly (5/15min per IP, but distributed IPs bypass). Add per-user cooldown.
B. Password Login Flow
#	Issue	Severity	Detail
B1	Password strength not re-checked at login	🔵	Section 4 step 4. Fine (correct behavior) — noted only because doc calls it out.
B2	Email login requires isPhoneVerified?	🟠	Section 4 step 3: "Phone login ke case mein isPhoneVerified bhi true hona chahiye." What about email login? If a user's phone is unverified but email is verified, can they log in? Unclear/inconsistent. Define per-identity verification gates.
B3	No account lockout after N failed password attempts	🔴	Not mentioned anywhere. Brute-force is unmitigated beyond general rate limit (300/15min). Add per-account failed-attempt counter with exponential lockout.
B4	Password login returns grant_access with 30-day JWT — no refresh-token rotation on this path?	🟡	Section 9 says refreshToken field exists and delete clears it, but password login flow doesn't mention refresh issuance. Clarify: is this pure stateless JWT for 30 days? If so, revocation = only authVersion bump (delete) or blockedtokens (logout). Long window.
C. OTP Login Flow (Your Issue #1)
#	Issue	Severity	Detail
C1	OTP login not gated on password existence	🔴	Your reported issue. Any phone-verified user logs in via OTP regardless of password. Fix: branch on user.password.
C2	phone_verification purpose accepted by forgotPasswordAuth for both /phone/otp and /forgot-password/otp	🔴	Section 7 "Current code ka shared verification behavior." Purpose separation is endpoint-level, not middleware-level. A token minted for login can be replayed against forgot-password and vice versa. Tighten middleware allow-lists to exact purpose per route.
C3	Forgot-password OTP step does not clear OTP fields (Section 7 step 3)	🟠	"Is step par controller OTP fields clear nahi karta." OTP remains valid after use until overwritten. Replay window. Clear on successful verify like login does.
C4	OTP login always sends OTP even if user just wants password login	🔵	By design per doc, but UX confusion (related to C1). Once C1 fixed, this resolves naturally.
D. Forgot Password Flow
#	Issue	Severity	Detail
D1	Phone-only; no email recovery	🟠	Section 11 bullet 5. Users with lost phone + valid email are locked out. Add email reset path or explicitly document phone-only as product decision.
D2	OTP not cleared on successful verify (D3 above)	🟠	Duplicate of C3.
D3	After reset, no auto-login — must re-login	🔵	Section 7 step 5. Acceptable security posture; ensure UX communicates it.
D4	No session invalidation of other devices on password reset	🔴	Not mentioned. If account is compromised and user resets password, attacker's existing grant_access JWTs remain valid for 30 days. Must bump authVersion (or per-device token version) on password reset.
E. Account Delete / Re-signup (Your Issue #2)
#	Issue	Severity	Detail
E1	Deleted user re-signup shows "already exist"	🔴	Your reported issue. Doc says reactivation should work; runtime says otherwise. Root causes in Part 1.
E2	Soft delete leaves PII intact (phone, email, password hash, profile, chats, payments)	🔴	Section 8 step 5. GDPR/DPDP "right to erasure" violation. Need retention policy + anonymization job.
E3	Phone number permanently reserved via unique index	🟠	Section 8. This is why E1 manifests — but it's also a design choice that conflicts with "delete then re-register as new." You must choose: reactivate (current) or allow new identity (would need phone uniqueness scoped to status != 'deleted', which Mongo doesn't support natively — needs a deletedPhone field or partial index).
E4	authVersion bump on delete invalidates old sessions — good — but reactivation keeps same authVersion lineage	🟡	Section 9. After reactivation, if authVersion isn't bumped again, any pre-delete token with matching version... actually it was bumped on delete so should be fine. But verify reactivation doesn't reset authVersion downward.
E5	Reactivation preserves old profile/chats — user expects "new account"	🟠	Section 8. UX mismatch: user thinks deleted = gone; system resurrects old identity. Must either (a) hard-reset profile on reactivation, or (b) clearly communicate "welcome back, your data was preserved."
F. Session / Middleware
#	Issue	Severity	Detail
F1	30-day JWT with no refresh rotation on most paths	🟠	Section 9. Long-lived bearer tokens. Add short access token (15min) + refresh token (rotating, stored server-side hashed in refreshToken).
F2	blockedtokens TTL is correct, but logout only blocks current token	🔵	Section 9. "Logout all devices" endpoint missing. Add.
F3	Cookie SameSite=None; Secure in prod — good — but no CSRF token	🟡	Section 9. SameSite=None requires CSRF defense for state-changing requests. Add double-submit token or custom header check.
F4	socket purpose JWT — verify it's short-lived	🟡	Section 9. Not specified. Socket tokens should be minutes, not 30 days.
G. OTP / Outbox Infrastructure
#	Issue	Severity	Detail
G1	OTP plaintext in outbox (dup of A1/A2)	🔴	—
G2	Worker compares current OTP to event OTP — good anti-race — but no idempotency key on Twilio send	🟡	Section 10 step 3. Retry after Twilio actually delivered = double SMS. Use Twilio idempotency or per-event dedupe.
G3	10 attempts × exponential to 60s = ~10 min retry window	🟡	Section 10 step 5. If Twilio is down >10min, OTP silently lost. Alert on failed status.
G4	Worker starts only when index.js runs directly	🟠	Section 10 step 2. If deployed as cluster/PM2 multiple instances, N workers × 25 batch = duplicate sends unless outbox has atomic claim (findOneAndUpdate with status transition). Verify claim semantics.
Part 3: Industry-Level Auth Flow — Recommended Target Design
Design principles
Password and OTP are not parallel universes — they compose based on account state.

Every purpose token is route-scoped, not middleware-scoped.

Delete is a state machine, not a flag; re-registration path is explicit.

OTP is never stored plaintext; outbox is ephemeral.

Short access tokens + rotating refresh tokens; server-side revocation.

Step-up auth for sensitive actions (delete, password change, email change).

Flow 1: Signup (revised)
text
POST /auth/init-registration { phone }
  ├─ validate phone (E.164 normalize to +91XXXXXXXXXX)
  ├─ lookup users by phone
  │    ├─ status=active & stage=complete → 409 ACCOUNT_EXISTS (with hint: use login)
  │    ├─ status=active & stage!=complete → resume onboarding, issue account_verification token
  │    ├─ status=deleted → REACTIVATION PATH:
  │    │     ├─ if deletedAt > RETENTION_WINDOW (e.g. 30d): hard-purge PII, allow fresh signup
  │    │     └─ else: issue account_verification token with purpose=reactivation,
  │    │              response includes { reactivation: true, preservedData: [...] }
  │    └─ not found → new user (status=pending), issue account_verification token
  ├─ generate OTP (crypto.randomInt, 6-digit)
  ├─ store otpHash = argon2(otp + serverPepper), expiresAt = now+5min
  ├─ enqueue outbox event (payload = { phone, otpCiphertext })  ← encrypt, don't plaintext
  └─ set cookie accessToken (purpose=account_verification, 15min TTL)

POST /auth/verify-phone { code }  [account_verification token]
  ├─ rate-limit per user: 3 attempts/OTP, 5 OTPs/hour
  ├─ verify otpHash, check expiry
  ├─ on success: status=active, isPhoneVerified=true, stage=password, clear otp
  └─ return account_verification token (refreshed, same purpose)

PATCH /profile/password { newPassword }  [account_verification token]
  ├─ enforce strength (zxcvbn score ≥ 3, not in breach list via HIBP k-anonymity)
  ├─ hash bcrypt(cost 12) or argon2id
  ├─ if reactivation: bump authVersion, clear deletedAt, reset profileStage per policy
  └─ stage=gallery

... profile onboarding routes, each guarded by stage middleware ...
Fix for A5 (stage enforcement): Add a requireStage('gallery') middleware per route, backed by user.profileStage, and make controllers not be the source of truth for stage transitions — use a single advanceStage(from, to) helper with optimistic concurrency.

Flow 2: Login (revised — fixes your Issue #1)
text
POST /auth/password/sign-in { username, password }
  ├─ resolve user by phone or email
  ├─ check status=active, relevant verification (phone OR email verified per identifier used)
  ├─ check lockout counter (redis: failed:user:<id>, 5 fails → 15min lock)
  ├─ bcrypt/argon2 verify
  ├─ on fail: incr counter, generic 401
  ├─ on success: reset counter
  └─ issue access (15min) + refresh (30d, rotating, hashed in DB)

POST /auth/phone/sign-in { phone }
  ├─ resolve user, status=active, isPhoneVerified
  ├─ ★ NEW GATE:
  │    if user.password is set:
  │        → respond 200 { otp_required: true, password_required: true }
  │          issue purpose=phone_verification token
  │          DO NOT send OTP yet
  │          client must call /auth/password/sign-in first to get a
  │          purpose=password_verified step-up token, THEN request OTP
  │    else:
  │        → passwordless path: send OTP, purpose=phone_verification
  └─ (this is the core fix for Issue #1)

POST /auth/phone/otp { code }  [phone_verification token]
  ├─ if user.password set → require password_verified claim in token
  │    (i.e., user proved password in this session before OTP)
  ├─ verify OTP (hashed), clear otp on success
  └─ issue access + refresh
Alternative (simpler, equally valid): If user.password exists, disable /phone/sign-in entirely (return 400 USE_PASSWORD_LOGIN). Passwordless is only for users who never set a password. This is the cleanest fix.

Middleware fix for C2 (purpose bleeding): Replace forgotPasswordAuth with explicit per-route middleware:

js
router.post('/auth/phone/otp', requirePurpose('phone_verification'), otpLogin)
router.post('/auth/forgot-password/otp', requirePurpose('phone_verification', { routeScope: 'forgot' }), forgotOtp)
// or mint distinct purposes: 'login_otp_verification' vs 'forgot_otp_verification'
Mint distinct purposes: login_phone_verification vs forgot_phone_verification. Never share.

Flow 3: Forgot Password (revised)
text
POST /auth/forgot-password/phone { phone }
  ├─ always respond 200 (no user enumeration)
  ├─ if user exists & active: generate OTP, purpose=forgot_phone_verification
  └─ rate-limit 3/hour/phone + 10/hour/IP

POST /auth/forgot-password/otp { code }  [forgot_phone_verification]
  ├─ verify OTP
  ├─ ★ clear OTP on success (fix C3/D2)
  └─ issue purpose=forgot_password_reset (10min TTL)

PUT /auth/forgot-password/password { password, confirmPassword }
  [forgot_password_reset token]
  ├─ strength check
  ├─ hash + store
  ├─ ★ bump authVersion (invalidates ALL existing sessions — fix D4)
  ├─ clear refreshToken (all devices out)
  └─ force re-login
Flow 4: Delete + Re-signup (fixes your Issue #2)
Decision required: Pick one product model.

Model A — Reactivation (current intent):

text
DELETE /auth/delete/account  [grant_access, step-up: require password re-entry]
  ├─ status=deleted, deletedAt=now, authVersion++, clear otp/refreshToken
  ├─ ★ clear phone uniqueness conflict: either
  │    (a) keep phone, rely on init-registration upsert (current), OR
  │    (b) move phone to deletedPhones collection, null out users.phone
  │    → (b) is cleaner: allows a *brand new* user if they re-signup,
  │      old data stays orphaned under old _id for retention/legal
  └─ schedule PII purge at deletedAt + 30d (cron)

POST /auth/init-registration { phone }
  → if phone in users (deleted, within window) → reactivation flow (Part 3 Flow 1)
  → if phone in deletedPhones (outside window) → fresh signup
Model B — Fresh signup (likely what your users expect):

text
DELETE /auth/delete/account
  ├─ anonymize users row: phone → hashed/null, email → null, password → null,
  │    fullName → "Deleted User", status=deleted
  ├─ move phone to deletedPhones { phone, deletedAt, originalUserId }
  ├─ keep profiles but flag deleted (for legal retention)
  └─ authVersion++

POST /auth/init-registration { phone }
  → phone not in users (only in deletedPhones) → clean new signup ✅
  → no "user already exist" error ✅
Model B directly fixes your Issue #2 and is what most dating apps do (users expect fresh start). Recommend Model B unless legal requires reactivation.

Immediate debugging for E1: In init-registration controller, add logging:

js
console.log({ phone, userFound: !!user, status: user?.status, stage: user?.profileStage,
              branch: user ? 'existing' : 'new' })
Reproduce the delete→signup, read the log, identify which branch throws "already exist." Then confirm whether the throw is (a) explicit 400 from the active && complete check, (b) Mongoose E11000 mapped message, or (c) middleware rejection. The doc's stated behavior and your runtime disagree — the log will tell you which line wins.

Flow 5: Token & Session Architecture (target)
Token	TTL	Storage	Rotation	Revocation
Access	15 min	HttpOnly cookie	n/a	short TTL
Refresh	30 d	HttpOnly cookie (path=/auth/refresh)	on every use (one-time)	server-side hash in refreshTokens collection; revoke per-device or all
Purpose tokens (OTP/forgot/step-up)	5–15 min	HttpOnly cookie	n/a	single-use, consumed on verify
Socket	5 min	query param / short cookie	on connect	verify authVersion
All tokens embed authVersion; bump on delete/reset/logout-all. blockedtokens becomes unnecessary once access TTL is short — keep for emergency revoke only.

Add CSRF protection since SameSite=None is needed for cross-origin clients (F3): double-submit cookie or Origin/Referer validation on state-changing routes.

Add account lockout (B3): Redis counter auth:fail:<userId>, 5 fails → 15min, then exponential.

Add step-up auth for delete / password change / email change: re-verify password (or OTP) within last 5 min, issue short step_up token, require on sensitive endpoints.

Flow 6: OTP & Outbox hardening
Hash OTP at rest in users.otp.codeHash (argon2) and encrypt payload in outbox (AES-256-GCM with KMS key). Worker decrypts, sends, and deletes payload on success (G1, A2).

Idempotency key per outbox event → Twilio Idempotency-Key header (G2).

Atomic claim in worker: findOneAndUpdate({status:'pending', nextAttemptAt:{$lte:now}}, {$set:{status:'processing', claimedBy, claimedAt}}) to prevent multi-instance double-send (G4).

Reconciler cron: purge done events >24h, alert on failed (G3).

Enqueue-then-persist ordering: write outbox event first with status=pending, then write OTP hash; or use a Mongo transaction (A3, A4).

Part 4: Prioritized Remediation Plan
Week 1 — Stop the bleeding (🔴):

Gate OTP login on user.password (C1 / your Issue #1). Simplest: block /phone/sign-in when password exists.

Debug + fix delete→re-signup duplicate (E1 / your Issue #2) with logging first, then apply Model B anonymization.

Hash OTP at rest + delete outbox payload on success (A1, A2, G1).

Add password-reset session invalidation via authVersion bump (D4).

Add per-account failed-login lockout (B3).

Split OTP purposes: login_phone_verification vs forgot_phone_verification; route-scope middleware (C2).

Week 2–3 — Structural (🟠):

Enforce profileStage ordering via middleware (A5).

Clear OTP on forgot-password verify (C3).

Short access + rotating refresh tokens (F1).

CSRF defense for SameSite=None (F3).

Outbox atomic claim + idempotency (G2, G4).

Unify or explicitly separate profile email vs auth email (A6).

PII retention/anonymization policy for deleted accounts (E2).

Week 4+ — Hardening (🟡):

Step-up auth for sensitive ops.

Email-based password recovery or explicit phone-only docs (D1).

Email verification gates per identifier (B2).

Socket token TTL review (F4).

Breach-list password check (HIBP k-anonymity).

Standardize OTP TTLs (A7).

Reconcile Profile.fullName validation (A8, A9).

Part 5: How to Verify Each Fix (test matrix)
For Issue #1:

□ User with password: /phone/sign-in → 400 USE_PASSWORD_LOGIN (or step-up required)
□ User without password (passwordless): /phone/sign-in → OTP sent → login works
□ User with password: /password/sign-in → works
□ Token minted for forgot cannot be used on login OTP endpoint and vice versa (C2 regression test)
For Issue #2:

□ Delete account → signup same phone → succeeds (Model B) or reactivates with explicit message (Model A)
□ Log line confirms correct branch taken
□ No E11000 in logs
□ Old sessions invalid (authVersion bumped)
□ After retention window, fresh signup works and old PII is purged
For OTP security:

□ DB inspection: no plaintext OTP in users.otp or outboxevents.payload
□ Outbox done events have payload nulled
□ Twilio receives idempotency key; duplicate worker claim sends once
Bottom line: Your document is unusually honest about its own weaknesses (Section 11 is a gift), but it describes intended behavior that your runtime contradicts in the two places you flagged. Fix Issue #1 by making password the gate for OTP login; fix Issue #2 by choosing Model B (anonymize on delete + separate deletedPhones registry) so re-signup is genuinely fresh. Then work the 🔴 list — OTP plaintext storage and missing reset-session invalidation are the two silent killers not yet on your radar.