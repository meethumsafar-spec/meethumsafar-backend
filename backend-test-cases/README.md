# LoveDating Backend Test Cases

This folder contains a route-by-route API test plan and deeper reliability scenarios based on `BACKEND_RELIABILITY_AUDIT.md` and `BACKEND_RELIABILITY_REMEDIATION_MATRIX.md`.

## Test safety and setup

- Run only against an isolated local/staging environment with synthetic users and data. Never run mutation, concurrency, payment, upload, or load scenarios against production.
- Set the API base URL, authenticated user cookies, profile IDs, thread IDs, match IDs, and message IDs in the test runner or request tool. Do not commit tokens, OTPs, payment secrets, phone numbers, or personal data.
- Provide test doubles or sandbox credentials for MongoDB, S3, Twilio, Razorpay, and Nominatim before dependency-failure cases.
- Use distinct users for owner, recipient, nonparticipant, deleted/blocked account, and unauthenticated requests.
- Record HTTP method/path, request body/query, status/body, correlation ID, database before/after state, and latency. Redact cookies, credentials, phone numbers, and OTP values from captured evidence.
- The API expectations below describe desired behavior. Cases marked **audit regression** are expected to expose a currently reported defect until its fix is implemented; do not weaken the expected result to match the defect.
- This is a test-case specification, not an executed suite. Test runs require an isolated environment and fixture data.
- Before deploying the new chat read/write path, back up the target database and run `node scripts/migrateChatMessages.js` against the intended database. The migration copies legacy embedded messages and thread previews; it deliberately leaves the original embedded arrays in place.

## Test artifacts

- `TEST_CASES.md` — all mounted routes, endpoint validation/auth cases, critical business flows, and resilience/load scenarios.

