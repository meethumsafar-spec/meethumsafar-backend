# Frontend integration guide: guest discovery and login

This guide describes how a React Native client should call the backend routes for the guest-to-account flow.

## 1. Configure the API client

Use the deployed API origin and keep cookies enabled. Both the anonymous guest session and the signed-in account session are stored in HTTP-only cookies, so JavaScript must not try to read token values.

```js
import axios from "axios";

export const api = axios.create({
  baseURL: `${API_ORIGIN}/api/v1`,
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});
```

For React Native, verify on Android and iOS that the networking stack stores and resends `Set-Cookie` cookies. If it does not, configure the platform cookie manager and make sure its cookies are shared with the HTTP client. Keep the `guestDiscovery` cookie across launches. Keep `accessToken` across launches after sign-in. Production cookies use `Secure` and `SameSite=None`; the API's credentialed CORS origin must match the deployed client origin where applicable.

Every backend response uses this envelope:

```json
{
  "status": true,
  "message": "...",
  "data": {}
}
```

Use `response.data.data` for the route payload. Errors use the same envelope where handled by the API. Network errors have no API response and must not be converted into a guest state automatically.

## 2. Start or resume guest discovery

Call this on guest app entry and when restoring a guest session:

```http
GET /app/guest/session
```

Example `data`:

```json
{
  "limit": 15,
  "seenCount": 0,
  "remaining": 15,
  "guestLimitReached": false,
  "gateOnNextProfile": false
}
```

The first call creates the `guestDiscovery` HTTP-only cookie. Subsequent calls resume that session. Do not show the limit gate just because this endpoint is loading or failed.

## 3. Fetch guest cards

The guest route needs the device location because a guest has no saved backend profile location.

```http
POST /app/guest/profile/discover
Content-Type: application/json

{
  "location": { "coordinates": [ -73.9857, 40.7484 ] },
  "distance": 25,
  "limit": 10,
  "excludeProfileIds": [ "665f00000000000000000001" ],
  "minAge": 21,
  "maxAge": 35,
  "gender": "female"
}
```

`coordinates` are `[longitude, latitude]`. You may instead send numeric `longitude` and `latitude` fields. `excludeProfileIds` can contain at most 200 valid profile IDs. `limit` is capped at 15 and also capped by the session's remaining allowance.

Example response `data`:

```json
{
  "profiles": [
    {
      "id": "665f00000000000000000002",
      "fullName": "Avery",
      "age": 28,
      "gender": "female",
      "profession": "Designer",
      "interests": ["Travel", "Music"],
      "images": ["https://presigned-image-url"],
      "distance": 4.2,
      "display_distance": "4.2km"
    }
  ],
  "count": 1,
  "limit": 15,
  "seenCount": 0,
  "remaining": 15,
  "guestLimitReached": false,
  "gateOnNextProfile": false,
  "distance": 25,
  "hasMore": false
}
```

An empty `profiles` array with `guestLimitReached: false` means no eligible profiles matched the location/filters. Show the “no profiles match” state, not the signup gate. When `guestLimitReached` is true, no more cards can be fetched in that guest session.

## 4. Count a profile only when its card is visible

Call this when a profile card actually becomes visible, once per profile ID:

```http
POST /app/guest/profile/seen
Content-Type: application/json

{ "profileId": "665f00000000000000000002" }
```

The response `data` contains `seenCount`, `remaining`, `guestLimitReached`, and `gateOnNextProfile`. The backend accepts an ID only if it was recently returned to this same guest cookie session. Repeating the request for an already-seen ID is safe and does not increment the count.

For the 15th visible card, let the user view it fully. When `gateOnNextProfile` becomes true, show the login/signup gate only when the user tries to advance beyond that card. If the user restarts after seeing 10, the session reports 5 remaining. Send stored seen IDs as `excludeProfileIds` to avoid showing them again.

Guest Pass is local card advancement. Do not call the authenticated `/interactions/reject` route for a guest.

## 5. Gate guest Like and preserve the pending profile

On guest Like:

1. Save the target profile ID in client state (and in persistent local state if it should survive an app restart).
2. Show login/signup. Do not send `/interactions/like` while the user is a guest.
3. If the user closes the gate, clear the pending ID.
4. After login/signup, bootstrap the account session by calling `GET /user/profile` with cookies enabled.
5. Only when the profile bootstrap succeeds and `socket_token` plus `user` are present, send the pending Like once.
6. Clear the pending ID only after the Like API returns `status: true`. On a network failure, retain it and offer retry.

Authenticated Like request:

```http
POST /interactions/like
Content-Type: application/json

{ "targetProfileId": "665f00000000000000000002" }
```

Repeated requests are safe: the interaction is upserted for the profile pair and Like/match outbox notifications have stable deduplication keys. A successful response can have `data.alreadyLiked: true`; treat it as success. A mutual Like can return `data.matched: true` with match/thread data.

## 6. Complete login/signup through one session bootstrap

Password login accepts email or phone as `username`:

```http
POST /auth/password/sign-in
{ "username": "person@example.com", "password": "..." }
```

The login response sets the HTTP-only `accessToken` cookie and does not include a session token in JSON. Then fetch the profile:

```http
GET /user/profile
```

The response's `data` includes `user`, `profile`, `preferences`, `count`, `completionPercentage`, and `socket_token`. Store the profile/bootstrap data and the `socket_token` in the app's session state. Pass the `socket_token` to Socket.IO as `auth.token`; do not use it as the HTTP cookie.

Signup uses the existing `/auth/init-registration`, `/auth/verify-phone`, and profile setup routes. The `account_verification` cookie can call `GET /user/profile` during onboarding, so the client can hydrate an incomplete account. The completed profile prompt update can set the regular `accessToken` cookie. After every final signup step, use the same `GET /user/profile` bootstrap as password/OTP login; do not navigate to signed-in Home based only on the signup screen completing.

Suggested client state:

| State | Meaning | Like behavior |
|---|---|---|
| `checking` | Restoring cookie/profile session | Wait; do not show login gate |
| `guest` | Profile endpoint returns an auth response such as 401 | Show login/signup gate |
| `incomplete` | Profile exists but setup is unfinished | Send user to profile setup |
| `ready` | Profile bootstrap succeeded and account is complete | Send Like |
| `error` | Offline/server failure during bootstrap | Keep pending Like/session data; show Retry |

Treat an HTTP 401 as unauthenticated only after the profile request returned an actual API response. A timeout, DNS error, or 5xx is `error`, not `guest`.

## 7. Authenticated discovery after sign-in

The existing authenticated endpoint is:

```http
POST /app/profile/discover
```

It uses the account's saved profile location and accepts `excludeProfileIds` in the request body. Include visible guest-seen IDs when moving into signed-in Discover. Authenticated discovery can return up to 50 profiles per request; unlike guest discovery, it has no 15-profile cap.

## 8. Rate limits and cookie reset

Guest routes are limited to 60 requests per 15 minutes per client IP, in addition to the general API limiter. The 15-profile allowance is tied to the guest cookie for 30 days. Clearing app data/cookies creates a new anonymous session, so it is not a device-identity or fraud-proof quota. Do not clear the cookie during ordinary app startup or screen navigation.

## Route summary

| Purpose | Method and path |
|---|---|
| Start/resume guest allowance | `GET /api/v1/app/guest/session` |
| Fetch guest profiles | `POST /api/v1/app/guest/profile/discover` |
| Count visible guest card | `POST /api/v1/app/guest/profile/seen` |
| Login/signup profile bootstrap | `GET /api/v1/user/profile` |
| Send pending Like after bootstrap | `POST /api/v1/interactions/like` |
| Continue authenticated discovery | `POST /api/v1/app/profile/discover` |
