Guest Discovery and Login Flow: Improvement Plan
28 December 2026 · React Native client · Draft for developer and product review
Goal
1.  The user taps Get Started and lands directly on Home (Discover).
2.  As a guest, they can browse 15 profiles.
3.  After those 15, they must log in or sign up to continue.
4.  A guest who taps Like must log in or sign up first.
5.  After login or signup, the app never asks them to log in again, and the profile they wanted to like is not lost.
What users experience today
Problem	What the user sees	Impact
Guest discovery is blocked	“You discovered all 15 profiles” appears straight away	The user cannot try the app
Like after signup is blocked	The user signs up, taps Like and is asked to log in or sign up again	The user thinks signup failed
Likely causes
These come from the source audit and the reported behaviour. They are not yet confirmed in code or on a device.
Like gate after signup
The app treats a user as logged in only when socket_token is in memory. Login fetches /user/profile and stores the token. The most likely fault is that signup does not run the same step, so the app still treats the new user as a guest. That would also explain why guest-style discovery works after signup.
Confirm: log isAuthenticated and whether a token exists (never the token itself) after the last signup screen, after reaching Home and on Like.
Gate shown immediately
Possible cause	How to confirm
15 old IDs are still stored under guest-discovery-seen-v2, from earlier testing or restored by Android backup	Read the stored list on first launch
Profiles are marked seen when loaded or mounted, not when shown	Log each ID as it is marked; only the visible card should appear
The gate renders for a different reason, such as a 401 or 403 from Discover	Log the Discover status and which screen state was chosen
The audit says only the current card is marked, so check stored data first.
Target flow
Get Started -> Home (guest) -> browse up to 15 profiles
                 |                    |
              tap Like        next after the 15th
                 |                    |
                 +---> Login / Sign up <---+
                              |
             one shared "complete sign-in" step
                              |
          Home (signed in) -> send pending Like once
Required changes
1. One sign-in completion step (highest priority)
Password login, OTP login, signup and app startup should all call one function. No screen should navigate to Home on its own after authentication. This is an illustrative sketch, so adapt the names to the codebase.
async function completeSignIn() {
  const res = await getProfile();            // GET /user/profile
  const data = res?.data;
  if (!data?.socket_token || !data?.user) {
    throw new Error('SESSION_NOT_READY');    // show Retry, not the login gate
  }
  applySession(data);                        // token, profile, preferences, count
  return data.user.profileStage;             // caller routes from this
}
The backend must confirm that signup creates a session and that /user/profile returns socket_token for an account whose profile is still incomplete.
2. Clear authentication states
State	Meaning	Tap on Like
loading	Session is being checked	Wait; show no gate
guest	No account session	Show Login / Sign up
incomplete	Signed in, setup unfinished	Show “Complete your profile”, if setup is required to like
ready	Signed in and set up	Send the Like
error	Session check failed	Show Retry
A network failure must not turn a signed-in user into a guest.
3. Correct guest counting
• Wait for stored data to load before showing profiles or the gate.
• Count a profile only when its card is actually visible, once per unique ID.
• Let the user view the 15th profile fully. Show the gate when they try to move past it.
• Skip already-seen IDs after an app restart. The server should support excluding them or return a cursor, otherwise page 1 may repeat the same people.
• A guest Pass advances the card locally and does not call the protected reject endpoint.
• If old stored data proves to be the cause, move to a new storage key once. Do not reset it on every launch.
• Add a developer-only reset button for testing.
4. Keep the pending Like safe
• Save the target profile ID when a guest taps Like.
• Clear it if the user closes the gate.
• After sign-in reaches ready, send it once. Clear it only after success, and offer Retry on failure.
• The server should treat a repeated Like as success, not create a duplicate.
• Keep it through every signup step. Decide whether it must also survive an app restart.
5. Server protection
The phone-side limit is easy to reset. The server should cap guest page size, rate-limit guest requests and return only the profile fields a guest needs. Add a server-side guest quota if the limit must be strict.
Screen messages
Situation	Message and action
Guest taps Like	“Sign up or log in to like this profile”
Guest passes the 15th profile	“You’ve seen 15 profiles. Sign up or log in to see more”
Signed in, setup unfinished	“Finish your profile to start liking”
Session check failed	“We couldn’t load your account” with Retry
No matching profiles	“No profiles match right now”, not the guest limit message
Acceptance tests
Test	Expected result
Fresh install, tap Get Started	Home opens with profiles and a count of zero
Guest views profiles 1 to 15	All are visible; the gate appears only after the 15th
Guest restarts after 10 profiles	5 unseen profiles remain
Guest taps Like, then closes the gate	No Like is sent, now or later
Guest taps Like, then logs in	The Like is sent once; no second login prompt
Guest taps Like, then signs up	Same result after all signup steps
New user likes another profile	The Like is sent with no login gate
Signed-in user restarts the app	Stays signed in
App starts offline	Retry is shown; the user is not logged out
Signed-in user passes 15 profiles	No guest limit
Run these on a real Android build, including reinstall.
Delivery order
1.  Add the logs and reproduce both bugs.
2.  Fix sign-in completion for signup.
3.  Fix guest counting and stored data.
4.  Add authentication states and pending Like handling.
5.  Add server protection, then run the acceptance tests.
Decisions to confirm

Implementation status (28 December 2026)
Client changes implemented:
- Startup, password/OTP login, and completed signup now share the `useAuthSession` profile bootstrap. It validates `socket_token` and `user`, hydrates profile/preferences/count state, and exposes checking, guest, incomplete, ready, and error states.
- Signup completes session hydration after required gender setup, so Discover no longer treats a completed new account as a guest.
- Guest entry is persisted separately from intro completion. A returning guest resumes Discover and the stored allowance after restart.
- Guest Pass advances locally. Previously seen IDs are included in Discover requests and duplicate records are filtered before display.
- Pending Like is kept until success or cancellation. Failures offer Retry, and a newly signed-up user can resume it after the final required signup step.
- A developer-only guest allowance reset is available on the cap screen.

Still requires backend/device verification:
- Verify `/user/profile` issues and returns `socket_token` plus `user` after each signup stage; otherwise the completion screen stays open with a retryable session error.
- Run the acceptance table on Android, especially restart after 10 profiles, signup then pending Like, and offline startup.

Backend implementation added (28 December 2026):
- `GET /api/v1/app/guest/session` creates or resumes a 30-day anonymous guest cookie session and returns `limit`, `seenCount`, `remaining`, `guestLimitReached`, and `gateOnNextProfile`.
- `POST /api/v1/app/guest/profile/discover` accepts `[longitude, latitude]` under `location.coordinates` (or separate `longitude` / `latitude`), optional filters, and up to 200 `excludeProfileIds`. It returns guest-safe card fields and never requires an account cookie.
- `POST /api/v1/app/guest/profile/seen` accepts `{ "profileId": "..." }`. The client should call it only once a card is visible. The server counts unique returned IDs and stops at 15; fetching or preloading profiles does not consume the quota. When profile 15 is visible, `gateOnNextProfile` is true so the client can let that card remain visible and show the gate only when the user tries to advance.
- Guest routes have a 60 requests per 15 minutes per-client limiter. The quota is tied to the anonymous cookie; clearing app data/cookies starts a new guest session.
- Authenticated `POST /api/v1/app/profile/discover` also accepts `excludeProfileIds` so the client can continue past cards seen as a guest.
- Repeated Like requests return success without adding another interaction or enqueueing a duplicate notification; Like/match notifications use deduplicated outbox events.

Client integration contract: keep the guest cookie between launches; call the seen endpoint on card visibility, persist visible IDs locally, pass those IDs to discovery after restart, and do not call `/interactions/reject` for guest Pass. A guest Like remains client-side pending intent until login/signup completes; the guest API never writes a Like.
