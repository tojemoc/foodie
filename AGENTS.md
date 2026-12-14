# Foodie — Food & Grocery Tracker

Expo food / grocery tracker — one React Native app serves web (`foodie.tjm.sk` via Expo Router static export → Cloudflare Pages), iOS and Android. Magic-link auth + Cloudflare KV sync.

**Version:** `3.0.0`  
**Packages:** Expo app (`mobile/`, also the web build) · Cloudflare Worker API (`worker/`). The old Vite PWA was deleted.

## Project status (for agents)

### How we got here
1. **React PoC** — Vite + React grocery expiry PWA (ZXing, Tesseract, Dexie, Open Food Facts).
2. **Architecture reset** — Repo switched to the **Cardex** vanilla-TS shell (passkey/magic-link + KV sync).
3. **Rebrand + PWA product** — Cardex → Foodie; grocery features on that shell.
4. **Native Expo rewrite** — PWA camera/OCR/iOS install fragility pushed a SideStore-installable React Native client that reuses the Worker API. Patterns borrowed from the early React PoC and `tojemoc/vmp`’s Expo mobile app.
5. **Expo replaces the PWA** — the same `mobile/` app builds the web bundle (`expo export --platform web` → `mobile/dist` → Cloudflare Pages). Vite PWA deleted.

### Landed features
- Magic link (Brevo) + JWT session gate (all platforms; passkeys were PWA-only and are gone)
- Cloud-primary KV sync, LWW merge + tombstones
- Barcode scan, multi-format best-before parser (no LLM), multi-source product lookup + cache, offline produce catalog / photo recognition — native only, hidden on web
- SideStore IPA workflow (`.github/workflows/mobile-artifacts.yml`)
- Web: Expo Router static export → Pages; email digest only (local notifications are native-only and the web Settings UI hides them); staging/prod CI

### Roadmap
- ML Kit OCR in prebuild, shared inventories, prod hardening
- Keep Worker `/items` schema stable for all clients (`/cards` is a legacy alias)

### SideStore / GitHub Pages
- Install site: `https://tojemoc.github.io/foodie/` (`altstore-source.json`, `downloads.json` with nightly.link IPA + APK)
- Published by `mobile-artifacts.yml` (on `publish_release`, waits for Android when enabled) and `publish-sidestore-pages.yml`
- Artifact names: `mobile-ios-ipa`, `mobile-android-apk`
- Do not re-run GitHub’s dynamic `pages-build-deployment` — it wipes the Actions site
- **SideStore caveat:** CI must bump `CFBundleShortVersionString` every release (`scripts/ios-sidestore-marketing-version.mjs` → `major.minor.<build>`); build-number-only bumps do not show Update in SideStore

Prefer reading `README.md` and `mobile/README.md`.

## Cursor Cloud specific instructions

### Project structure
- **App** (`mobile/`): Expo 57 + Expo Router — one codebase for web, iOS, Android. Dev: `cd mobile && npx expo start` (`--web` for browser)
- **Worker API** (`worker/`): Cloudflare Worker + Wrangler 4. Dev: `cd worker && npm run dev` → `http://localhost:8787`

### Local environment files (not committed)
- `mobile/.env.local` — `EXPO_PUBLIC_API_URL=http://127.0.0.1:8787` (use LAN IP on a physical device)
- `worker/.dev.vars` — `JWT_SECRET=…`, optional VAPID + `BREVO_API_KEY`

### Running dev servers
```
# Worker
cd worker && npm run dev

# App — web build or native dev client
cd mobile && EXPO_PUBLIC_API_URL=http://127.0.0.1:8787 npx expo start
```

### Lint / type-check / test
- App: `cd mobile && npm run typecheck && npm test`
- Worker: `cd worker && npm run type-check`
- No ESLint/Prettier in the repo.

### Dependencies
- `mobile/` and `worker/`: plain `npm install` / `npm ci`

### Web build notes
- `npx expo export --platform web` → `mobile/dist` (what the Pages deploys ship)
- Camera barcode scan, produce photo + OCR are native-only — the Add flow hides them on `Platform.OS === 'web'`; keep that guard when editing `app/(tabs)/add.tsx`
- `expo-notifications` calls are guarded for web in `src/notifications/expiryAlerts.ts`
- Magic-link emails carry one `/auth/verify?token=` app-handoff link plus a visible passcode. Web `/auth/verify` tries to hand off to the installed native app and must not auto-consume the token; legacy `/?magic=` links still forward through `app/(tabs)/index.tsx`
- Auth: magic link + deep link `foodie://` / Universal Links. No passkeys (they were PWA-only).
- Household ownership: joining logically moves the member's server inventory into `hh:{code}`, and `/items` self-heals older stranded personal inventories. Inactive personal keys are retained as late-write backups because KV cannot serialize cross-isolate ownership transitions; generation-scoped immutable `hhimported:{userId}:{code}` batch markers stop already-imported backups replaying after tombstone expiry or rejoining under a new membership. Leaving can copy or not copy; creator-only household deletion copies the final snapshot to every member before deleting the shared namespace. `householdLeave` purge tombstones suppress stale no-copy caches and must never be merged back into a household; successful copy-backs retire them only for restored item ids, and household teardown reroutes late writes to personal storage.
- SideStore: see `docs/ios-sidestore-distribution-playbook.md`. IPA builds need the macOS job in `mobile-artifacts.yml` (`macos-26` / Xcode 26.4+ for Expo SDK 57).

### Deploy reminders
- Staging: push to `main` → `.github/workflows/staging.yml`
- Production: tag `v*` → `.github/workflows/release.yml`
- Store CI: pushes to `main` locally build and submit staging binaries to testing; `v*` tags locally build production binaries and submit them for release. Android runs on `self-hosted`, iOS on `macos-latest`; both use `.github/workflows/store-build-submit.yml` and require GitHub secrets `EXPO_TOKEN` and `POSTHOG_CLI_API_KEY`.
- Mobile IPA: workflow_dispatch → `.github/workflows/mobile-artifacts.yml`
- Android App Links: `mobile/app.config.js` emits the verified HTTPS `/auth/verify` intent filter and `mobile/public/.well-known/assetlinks.json` must be deployed. The file currently contains the EAS upload-key fingerprint; if Play App Signing uses a different certificate, add the Play Console app-signing SHA256 fingerprint too.
- iOS 27/Xcode 27: keep `expo-build-properties` with `ios.enableSceneSupport: true` while on Expo SDK 57; without it store builds crash before JS in `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`.
- App Store/EAS: `mobile/eas.json` production sets `EXPO_PUBLIC_APP_STORE=1` (hides SideStore/update-download UI) and the production Worker URL. After `eas login`/`eas init`, use `eas build --platform ios --profile production` then `eas submit --platform ios`. Universal Links use `mobile/public/.well-known/apple-app-site-association` with Team ID `M9677S4NA9`; iPad support is disabled for the initial App Store release. `mobile/plugins/no-remote-notifications.js` strips the unused APNs entitlement because notifications are local-only; keep it before `expo-notifications` in the plugin list.
- Cron digest: hourly `[triggers] crons = ["0 * * * *"]` in `worker/wrangler.toml` — delivers around 08:00 in each user’s `prefs.timezone` (default `Europe/Bratislava`) for items expiring within 7 days; email requires `prefs.emailDigest`
