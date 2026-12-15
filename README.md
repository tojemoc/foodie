# Foodie — Food & Grocery Tracker

## PSA: looking for testers

### if you are interested in testing this app for android, please first sign up on this form: https://forms.gle/xWsEtfdFjwU8jTga8 so I can add you to the internal testers' ring
### for iOS, we are available on testflight: https://testflight.apple.com/join/MT5fU57z

**Expo** food / grocery tracker — one React Native app serves the web (`foodie.tjm.sk`), iOS and Android, with magic-link auth and Cloudflare KV sync.

**Current version:** `3.0.0`  
**Stack:** Expo React Native + Expo Router (`mobile/`) · Cloudflare Worker API (`worker/`)

```
foodie/
├── mobile/                  # Expo React Native — web, iOS, Android
│   ├── app/                 # Expo Router screens
│   ├── src/                 # API client, sync, OCR, produce DB, product lookup
│   └── test/
├── worker/                  # Cloudflare Worker (shared API)
└── .github/workflows/       # Staging, production, store builds
```

---

## Project history

### 1. React PoC (early)

Vite + React PWA: barcode scan, Tesseract OCR, Dexie, Open Food Facts. Proved scan → place → track; stayed device-local.

### 2. Auth + sync on a Cardex shell

Vanilla TypeScript loyalty-card wallet shipped passkeys, magic link, JWT, KV sync. Foodie was reset onto that shell.

### 3. Rebrand and PWA product features

Cardex → Foodie. Grocery flows returned: OFF lookup, OCR, placement wizard, push digests.

### 4. Native Expo client (current direction)

PWA camera/OCR/iOS install quirks became an infinity loop. The product is being recreated as an **Expo React Native** app distributed through the app stores, keeping the Worker API + `/items` schema stable. Inspiration from the early React PoC and the Expo layout in `tojemoc/vmp`.

### 5. Expo replaces the PWA

The same Expo app now also ships the web build (Expo Router static export → Cloudflare Pages); the old Vite PWA was deleted.

---

## App highlights (`mobile/`)

| Area | Approach |
|---|---|
| Best-before OCR | On-device text recognition (optional ML Kit) + multi-format parser (EU/US/packed/Julian, multilingual keywords). **No LLM.** |
| Product lookup | Open Food Facts → Open Products Facts → Open Beauty Facts → UPCitemdb + local cache |
| Produce photos | Bundled offline catalog (bananas etc.) + colour/label matching + quantity heuristics; user corrections stay on device |
| Sync | Same `/items` LWW + tombstones API as the PWA (`/cards` kept as legacy alias) |
| Auth | Magic link only — passkeys lived on the old PWA and were not ported |
| Distribution | App Store / Google Play via EAS build + submit |

See [`mobile/README.md`](mobile/README.md).

---

## Features that have landed

| Area | Status |
|---|---|
| Magic-link auth (Brevo) + JWT session | Done |
| Cloud-primary KV sync + offline cache | Done |
| Last-write-wins merge + tombstones (multi-device) | Done |
| Add / edit / delete items, search | Done |
| Guided add flow (barcode / produce photo / manual → expiry → placement) | Done |
| Inventúra CSV import (`jedlo,koľko,miesto,dátum`) | Done |
| Camera barcode scan + Open Food Facts | Done (native only — no web scanner) |
| Expiry date OCR (on-device ML Kit / parser) | Done (native only) |
| Local expiry notifications + opt-in daily email digest (~8:00 local, next 7 days) | Done |
| Web build via Expo Router static export → Cloudflare Pages | Done |
| Staging / production CI/CD | Done |

---

## Roadmap

- [x] **Expo native client** — OCR / multi-source lookup / offline produce DB
- [x] **Daily expiry recap** — opt-in email + push/local notifications around 8:00 local for items expiring within 7 days
- [x] **CSV inventory import** — inventúra-style `jedlo,koľko,miesto,dátum` on PWA + mobile
- [ ] Optional `@react-native-ml-kit/text-recognition` in the native prebuild
- [ ] Family / shared inventories
- [ ] Passkey list/revoke on Worker; native passkey if/when practical
- [ ] Production hardening

---

## Prerequisites

- Node.js 20+ (CI uses `lts/*`)
- A [Cloudflare](https://cloudflare.com) account
- A [Brevo](https://brevo.com) account (free tier is fine) for magic links and digest email

---

## Worker setup

```bash
cd worker
npm install

# Create the KV namespace
wrangler kv:namespace create FOODIE_KV
# Copy the returned id into worker/wrangler.toml → kv_namespaces[0].id

# Edit wrangler.toml [vars] — set your Pages domain:
#   FRONTEND_ORIGIN = "https://your-project.pages.dev"
#   FRONTEND_RP_ID  = "your-project.pages.dev"
#   EMAIL_FROM      = "foodie@yourdomain.com"
#   EMAIL_FROM_NAME = "Foodie"

# Set secrets (never committed)
wrangler secret put JWT_SECRET
wrangler secret put BREVO_API_KEY
# Optional Web Push:
wrangler secret put VAPID_PRIVATE_KEY
wrangler secret put VAPID_PUBLIC_KEY
```

## Local app + Worker

```bash
# Terminal 1
cd worker && npm run dev

# Terminal 2 — web build (http://localhost:8081)
cd mobile
EXPO_PUBLIC_API_URL=http://127.0.0.1:8787 npx expo start --web

# …or the native dev client
cd mobile
EXPO_PUBLIC_API_URL=http://127.0.0.1:8787 npx expo start
```

## Release and deployment

- Push to `main` deploys staging web/API at `https://foodie-staging.tjm.sk` and `https://foodie-api-staging.tjm.sk`.
- **Build and Submit Store Testing** is manual. It reserves `vMAJOR.MINOR.PATCH-stagingN`, builds against staging, and submits Android internal / iOS TestFlight builds. Staging builds show a persistent banner and use the staging splash screen.
- **Release to Production** is manual. Choose `patch` (default), `minor`, or `major`; the workflow runs CI, creates the `vMAJOR.MINOR.PATCH` tag and GitHub release, deploys `https://foodie.tjm.sk` plus `https://foodie-api.tjm.sk`, then builds production-configured store binaries. Android is submitted to Play internal testing for device testing and manual promotion in Play Console; iOS is submitted to App Store Connect/TestFlight. Release tags are created by the workflow, not manually.
- **Store Build and Submit** can also be dispatched manually to rebuild/resubmit one platform without creating a release/tag; use this for binary recovery.
- The one-time production Cloudflare cutover, including KV backup/copy and domain rebinding, is documented in [`docs/production-cutover.md`](docs/production-cutover.md). Operators must complete that runbook before merging or releasing this deployment model.
