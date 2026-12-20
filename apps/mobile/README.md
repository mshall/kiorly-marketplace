# Kiorly mobile (Expo)

Patient app for iOS, Android and web, built with Expo and Expo Router. It uses the same Kiorly API and Passport sign-in (client `kiorly-mobile`, PKCE) as the web app, with Arabic and English and RTL. Back to the [platform README](../../README.md).

```bash
npm run mobile:install       # from the repo root: installs apps/mobile
npm run mobile:web           # Expo web on http://localhost:8081
npm --prefix apps/mobile run ios
npm run mobile:test && npm run mobile:typecheck
npm run gen:api --prefix apps/mobile   # regenerate API types from the OpenAPI file
```

| Folder | What |
|---|---|
| `app/` | Routes: tabs, sign-in, doctor, checkout, appointment, records, family-share, care-plans, safety, telemedicine, waitlist, services, visit-status |
| `e2e-push/` | `xcrun simctl push` payloads + `send.sh` (appointment, results, pharmacy-order, lab-booking, telemedicine) |
| `src/` | Components, hooks, API client, i18n |
| `assets/` | Icons and splash generated from the brand kit (`npm run gen:assets`) |

Never redraw the logo; assets come from the workspace `_brand` kit. Design rules: [Docs/ARCHITECTURE.md](../../Docs/ARCHITECTURE.md).

## Imaging, prescriptions and pharmacy choice (sync of 30 Nov 2026)
Full matrix of what each app covers: [`_docs/mobile/MOBILE_STATUS_AND_TESTING.md`](../../../_docs/mobile/MOBILE_STATUS_AND_TESTING.md).

```mermaid
flowchart TD
  Services[Services: Imaging card] --> Imaging["/imaging: referrals + appointments"]
  Imaging -->|"Book at a centre (ISSUED, unbooked, valid)"| Book["/imaging/book/:referralId: centre, scan, time"]
  Book -->|POST /imaging/bookings| Imaging
  Record["/records/:id (prescription)"] --> State{"rxState / validUntil"}
  State -->|CANCELLED, SUPERSEDED, expired| Banner[Banner, QR hidden]
  State -->|active| Choice["Pharmacy card: GET/PUT /me/prescriptions/:id/pharmacy"]
  Choice --> Share[Confirm what is shared] --> Sent[Hand-off: waiting, delivered]
```

* **Imaging** (`app/(tabs)/(more)/imaging/`, `src/modules/imaging/api.ts`): the patient's referrals from the issuing clinic (states ready, booked, cancelled, replaced, expired, done; urgent and STAT badges) and their imaging appointments (cancel while in the future, "report ready" badge). Booking needs a referral (self-booking is blocked for every modality) and shows no price and no payment. Search, centres and booking sit behind the launch-locked flag `kiorly.radiology_bookings` (403 `FEATURE_DISABLED` renders "unavailable"); reading own referrals and bookings keeps working. Server refusals map to a closed set of messages (`imaging.err.*`).
* **Prescription detail** (`records/[id]`): `rxState` CANCELLED or SUPERSEDED, or a `validUntil` in the past, shows a banner and hides the QR; an active prescription shows its validity (days left under 8). The **pharmacy choice card** (`src/modules/erx/`) lists eligible pharmacies, opens the "confirm what is shared" sheet (four items, `acknowledgedShare:true` is the only way the server accepts the send), shows the hand-off state, and explains why a change is blocked (already dispensed, state unknown, content gone). No commission, rate or ranking field is ever read.
* **Dental** appears as a fourth care type while `dental.marketplace` is ON.
* Offline demo (`EXPO_PUBLIC_MOCK=1`) serves imaging referrals, centres, slots and a cancelled prescription, so every screen above can be exercised without a backend.

## Verticals pass (3 Dec 2026)
* **Lab corrections** (`src/modules/diagnostics/correction.ts`): a corrected report shows "Corrected (version n)". The older version (`verifyStatus: SUPERSEDED`) is listed last, with a banner. It cannot be shared.
* **Imaging booking** words `IMAGING_UNAVAILABLE` from the partner API path (`KX_IMAGING_HTTP_ENABLED`).
* **Hermetic web flows** (imaging results and viewer link, dental care, home-visit tracking, lab corrections; EN and AR): build with `EXPO_PUBLIC_API_URL=http://kiorly.mock.test EXPO_PUBLIC_OIDC_ISSUER=http://passport.mock.test npx expo export --platform web --output-dir $WEB_DIR`, then `cd e2e-web && WEB_DIR=$WEB_DIR npx playwright test -c verticals.config.ts`. Screenshots: `docs-screenshots/verticals/`. Matrix: workspace `_docs/mobile/MOBILE_STATUS_AND_TESTING.md`.

## Navigation and sign-out
* Pushed screens (appointment, care-plans, doctor, lab, pharmacy, records/*, results, review, safety, settings/*, telemedicine list, waitlist, family-share) live in `app/(tabs)/(more)/`: one hidden tab inside `(tabs)` with its own Stack, so the bottom tab bar stays and a back button is always there (Home fallback for deep links). URLs are unchanged. In expo-router 58 `href: null` tabs are not navigable, so the tab stays mounted with its button hidden. `checkout/[id]` (payment) and `telemedicine/room/[id]` stay full-screen on the root Stack on purpose.
* Sign out: Home header button and Account (button above the list and at the bottom) open `SignOutSheet` (confirm), which removes this device's push registration (`DELETE /me/devices/:id`), clears the session and the query cache and returns to `/sign-in`. Strings `signOutDlg.*` (ar/en).
* **Sign-out ends the Passport session too** (`src/auth/endSession.ts`): after the local session is cleared, `AuthProvider.logout()` runs RP-initiated logout against the IdP `end_session_endpoint` with `id_token_hint` and `post_logout_redirect_uri` (`kiorly-patient://auth/logout` on device, `<origin>/` on web; both registered for client `kiorly-mobile`). With the hint Passport confirms by itself, so there is no "Stay signed in" page, and the next "Continue with Kiorly Passport" asks for the phone again instead of silently re-using the browser SSO cookie. Failure (offline, sheet dismissed) never blocks the local sign-out. Cold-start 401s without a token no longer sign the patient out (`api/client.ts`); screens that call authed endpoints sit behind `RequireAuth`.
* Web e2e against the real stack: `e2e-web/` (`npx expo start --web --port 8081`, then `cd e2e-web && npx playwright test`).
* Offline UI check: `EXPO_PUBLIC_MOCK=1 npx expo start --web` then Continue with Passport (mock session). Expo Go 58 lacks `ExpoCrypto`, so device runs need a dev build.

## Services, family link and push taps
* **Services** (`app/(tabs)/(more)/services.tsx`, linked from Home "All services" and Account): Telemedicine, Pharmacy, Lab, Safety, Reminders cards with Available / Awaiting approval / Temporarily unavailable badges from `GET /flags/effective` (same flags as web), plus the WhatsApp booking card (steps, privacy note). The `wa.me` button shows only when `EXPO_PUBLIC_WHATSAPP_NUMBER` is set; otherwise "announced at launch". The tab bar stays visible (it is in the `(more)` stack).
* **Family visit status** (`app/visit-status/[token].tsx`, root Stack, no login): `kiorly-patient://visit-status/<token>`. Steps timeline, ETA, provider name, stop-sharing button, gone (404 or malformed token) state. `lib/visitStatus.ts` whitelists fields, so address, fee, phone and reason can never render. The web has no universal-link / associated-domain config for `/visit-status/:token`, so only the custom scheme is registered (add `ios.associatedDomains` / Android intent filters when the domain is decided). Offline demo tokens: any token works; `gone-token` is 404, `stopped-token` is stopped.
* **Video visits (Clinic-owned P2P)** (`components/TelehealthVisit.tsx`, `app/telemedicine/join/[bookingId].tsx`, `lib/telehealth.ts`): a booking that carries a `telehealth` block (from the Clinic via Kiorly) shows state, a countdown to the join window (15 min before the visit unless the Clinic sends one), moved / cancelled / changed-to-in-person states and **Join video visit**, which opens the Clinic patient page (`/v/<token>`) in an in-app `react-native-webview` (same-origin only; other links go to the system browser). No media or vendor SDK in the app. Camera and microphone: iOS `NSCameraUsageDescription` + `NSMicrophoneUsageDescription` (EN + AR, `app.json` and `src/i18n/infoplist/*`), WebView `allowsInlineMediaPlayback` + `mediaPlaybackRequiresUserAction={false}` + `mediaCapturePermissionGrantType="grant"`; Android `CAMERA`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS` in `app.json`, requested up front with `PermissionsAndroid` and mapped by the WebView `onPermissionRequest` (denied: settings / open-in-browser fallback). `react-native-webview` is a native module: a new dev/production build is needed (`expo prebuild` / EAS), not an OTA update. On Expo web the Clinic page opens in a browser tab.
* **Push taps** (`lib/pushRoute.ts`, `lib/pushTap.ts`, `hooks/usePushRouting.ts`): foreground, background and cold-start taps are routed from the payload under the `body` key (object or JSON string; flat data also accepted): `bookingId` -> `/appointment/:id`, `resultId` -> `/results`, `pharmacyOrderId` -> `/pharmacy/order/:id`, `labBookingId` -> `/lab/booking/:id`, `sessionId` / telemedicine template -> `/telemedicine`. Ids are validated; unknown payloads just open the app. A tap while signed out is replayed after sign-in. Simulator: `./e2e-push/send.sh appointment` (needs the dev build `com.kiorly.app.dev`; terminate the app first to test cold start).
* Not verified on a device or simulator in this change: only Jest and `tsc`. The API's real push `data` keys for the patient app are assumed (listed above) and should be confirmed with the backend.

## Native changes need a new build, never an OTA update

`react-native-webview` (Telehealth join screen) and the camera/microphone permission strings are native. Over-the-air updates carry JavaScript and assets only. The EAS runtime version uses the `fingerprint` policy, so any native change gets a new runtime version and an OTA published for it is never delivered to an older binary. Ship native changes as a new development, preview or production build (`eas build`, or `npx expo run:ios|android` locally), then publish OTA updates only for JavaScript-only changes on top of that build.

## App identity and build variants (11 Dec 2026)
This is the patient app **Kiorly** (كيورلي), `com.kiorly.app`; the business app is `com.kiorly.business`. `APP_ENV` picks the variant (`.dev`, `.test`, `.pilot`, none for production), its name and icon ribbon, and the build refuses service addresses of another environment. The rules are `@kiorly/mobile-foundation`, vendored from the `kiorly-business-mobile` repo. Test and pilot web hosts must set `PATIENT_APP_ID_SUFFIX` on the API so Universal Links name the suffixed build. The URL scheme stays `kiorly-patient://` until Passport registers a new one. Nothing is registered with Apple or Google yet.
