# Foodie — Food & Grocery Tracker

**Expo** food / grocery tracker — one React Native app serves the web (`foodie.tjm.sk`), iOS and Android, with magic-link auth and Cloudflare KV sync.

**Current version:** `3.0.0`  
**Stack:** Expo React Native + Expo Router (`mobile/`) · Cloudflare Worker API (`worker/`)

```
foodie/
├── mobile/                  # Expo React Native — web build + SideStore / AltStore
│   ├── app/                 # Expo Router screens
│   ├── src/                 # API client, sync, OCR, produce DB, product lookup
│   └── test/
├── worker/                  # Cloudflare Worker (shared API)
├── docs/                    # SideStore playbook + AltStore source meta
├── scripts/                 # IPA packaging + AltStore source generator
└── .github/workflows/       # Staging, production, mobile artifacts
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

PWA camera/OCR/iOS install quirks became an infinity loop. The product is being recreated as an **Expo React Native** app installable via **SideStore**, keeping the Worker API + `/items` schema stable. Inspiration from the early React PoC and the Expo layout in `tojemoc/vmp`.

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
| Distribution | Unsigned IPA via GitHub Actions → SideStore |

See [`mobile/README.md`](mobile/README.md) and [`docs/ios-sidestore-distribution-playbook.md`](docs/ios-sidestore-distribution-playbook.md).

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

- [x] **Expo native client** — SideStore-ready scaffold with OCR / multi-source lookup / offline produce DB
- [x] Wire GitHub Pages to serve `altstore-source.json` + nightly.link IPA/APK install site after mobile publishes
- [x] **Daily expiry recap** — opt-in email + push/local notifications around 8:00 local for items expiring within 7 days
- [x] **CSV inventory import** — inventúra-style `jedlo,koľko,miesto,dátum` on PWA + mobile
- [ ] Optional `@react-native-ml-kit/text-recognition` in the SideStore prebuild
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

## SideStore IPA

Actions → **Mobile artifacts** → run from `main` with your Worker `api_url` and `frontend_host`.  
Details: [`docs/ios-sidestore-distribution-playbook.md`](docs/ios-sidestore-distribution-playbook.md).
