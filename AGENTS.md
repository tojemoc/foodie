# Foodie — Food & Grocery Tracker

Expo food / grocery tracker — one React Native app serves web (`foodie.tjm.sk` via Expo Router static export → Cloudflare Pages), iOS and Android. Magic-link auth + Cloudflare KV sync.

**Version:** `3.0.0`  
**Packages:** Expo app (`mobile/`, also the web build) · Cloudflare Worker API (`worker/`). The old Vite PWA was deleted.

## Project status (for agents)

### How we got here
1. **React PoC** — Vite + React grocery expiry PWA (ZXing, Tesseract, Dexie, Open Food Facts).
2. **Architecture reset** — Repo switched to the **Cardex** vanilla-TS shell (passkey/magic-link + KV sync).
3. **Rebrand + PWA product** — Cardex → Foodie; grocery features on that shell.
4. **Native Expo rewrite** — PWA camera/OCR/iOS install fragility pushed a React Native client that reuses the Worker API and is distributed through the app stores. Patterns borrowed from the early React PoC and `tojemoc/vmp`’s Expo mobile app.
5. **Expo replaces the PWA** — the same `mobile/` app builds the web bundle (`expo export --platform web` → `mobile/dist` → Cloudflare Pages). Vite PWA deleted.

### Landed features
- Magic link (Brevo) + JWT session gate (all platforms; passkeys were PWA-only and are gone)
- Cloud-primary KV sync, LWW merge + tombstones
- Barcode scan, multi-format best-before parser (no LLM), multi-source product lookup + cache, offline produce catalog / photo recognition — native only, hidden on web
- Store build/submit CI for iOS and Android
- Web: Expo Router static export → Pages; email digest only (local notifications are native-only and the web Settings UI hides them); staging/prod CI

### Roadmap
- ML Kit OCR in prebuild, shared inventories, prod hardening
- Keep Worker `/items` schema stable for all clients (`/cards` is a legacy alias)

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
- React/React Native core versions are coupled to the Expo SDK; update them with `npx expo install --fix` during SDK upgrades rather than independently. Renovate intentionally leaves them frozen.

### Web build notes
- `npx expo export --platform web --clear` → `mobile/dist` (what the Pages deploys ship); keep `--clear` on environment-specific deploy builds because Metro cache can otherwise retain a prior `EXPO_PUBLIC_API_URL`
- Camera barcode scan, produce photo + OCR are native-only — the Add flow hides them on `Platform.OS === 'web'`; keep that guard when editing `app/(tabs)/add.tsx`
- `expo-notifications` calls are guarded for web in `src/notifications/expiryAlerts.ts`
- Magic-link emails carry one `/auth/verify?token=` app-handoff link plus a visible passcode. Web `/auth/verify` tries to hand off to the installed native app and must not auto-consume the token; legacy `/?magic=` links still forward through `app/(tabs)/index.tsx`
- Auth: magic link + deep link `foodie://` / Universal Links. No passkeys (they were PWA-only).
- Household ownership: joining logically moves the member's server inventory into `hh:{code}`, and `/items` self-heals older stranded personal inventories. Inactive personal keys are retained as late-write backups because KV cannot serialize cross-isolate ownership transitions; generation-scoped immutable `hhimported:{userId}:{code}` batch markers stop already-imported backups replaying after tombstone expiry or rejoining under a new membership. Leaving can copy or not copy; creator-only household deletion copies the final snapshot to every member before deleting the shared namespace. `householdLeave` purge tombstones suppress stale no-copy caches and must never be merged back into a household; successful copy-backs retire them only for restored item ids, and household teardown reroutes late writes to personal storage.
- Native iOS builds need Xcode 26.4+ for Expo SDK 57.

### Deploy reminders
- Staging: push to `main` → `.github/workflows/staging.yml` deploys `foodie-staging.tjm.sk` and `foodie-api-staging.tjm.sk`.
- Production: manual `.github/workflows/release.yml` dispatch with `patch`/`minor`/`major`; it runs CI, creates the `vMAJOR.MINOR.PATCH` tag and GitHub release, deploys production web/API, then builds production-configured store binaries. Android is submitted to Play internal testing for device testing and manual promotion in Play Console; iOS is submitted to App Store Connect/TestFlight. Do not push release tags manually.
- Store testing: manual `.github/workflows/store-testing.yml` dispatch reserves `vMAJOR.MINOR.PATCH-stagingN` for the next unreleased patch base, builds against staging, and submits Android internal / iOS TestFlight. iOS uses that numeric next-patch value as `CFBundleShortVersionString`; Android/display use the full staging label. Until the first clean production tag exists, legacy `development-vX.Y.Z-buildN` tags seed the version baseline to avoid store-version regressions.
- First production cutover: complete `docs/production-cutover.md` before merging or releasing this model. The legacy bindings currently put `foodie.tjm.sk` on the staging Pages project and `foodie-api.tjm.sk` on the staging Worker, so do not let a normal staging deploy run before the Pages production domain is moved.
- Store CI: Android runs on `self-hosted`, iOS on `xcode-27`; both use `.github/workflows/store-build-submit.yml` and require the GitHub secret `EXPO_TOKEN`; PostHog source-map upload uses GitHub OIDC trusted workload identity from committed `posthog.json`, not a stored personal API key; the PostHog project must trust `tojemoc/foodie` manual (`workflow_dispatch`) store-build runs with `error_tracking:write`. The shared workflow can be manually dispatched to rebuild/resubmit one platform without creating a release/tag; use this for binary recovery.
- Android App Links/credential sharing: `mobile/app.config.js` emits the verified HTTPS `/auth/verify` intent filter and `mobile/public/.well-known/assetlinks.json` must be deployed. It intentionally contains `delegate_permission/common.get_login_creds` plus the EAS upload-key fingerprint and all three Play app-signing fingerprints (classical deployment, hybrid classical, and hybrid post-quantum); keep all of them so App Links and password/passkey sharing work across Android versions.
- Android release minification is currently off (`android.enableMinifyInReleaseBuilds` unset/false), so Play Console's missing-deobfuscation-file warning is generic. Separately, Play's DEX optimization requirement becomes enforceable in February 2027 for apps over the DEX-size floor; enabling R8 later needs `proguard-android-optimize.txt`, reflection keep-rule validation, a release-device smoke test, and retention/upload of `android/app/build/outputs/mapping/release/mapping.txt` for each version.
- iOS 27/Xcode 27: keep `expo-build-properties` with `ios.enableSceneSupport: true` while on Expo SDK 57; without it store builds crash before JS in `_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`.
- App Store/EAS: `mobile/eas.json` production sets the production Worker URL. After `eas login`/`eas init`, use `eas build --platform ios --profile production` then `eas submit --platform ios`. Universal Links use `mobile/public/.well-known/apple-app-site-association` with Team ID `M9677S4NA9`; iPad support is disabled for the initial App Store release. `mobile/plugins/no-remote-notifications.js` strips the unused APNs entitlement because notifications are local-only; keep it before `expo-notifications` in the plugin list.
- Cron digest: hourly `[triggers] crons = ["0 * * * *"]` in `worker/wrangler.toml` — delivers around 08:00 in each user’s `prefs.timezone` (default `Europe/Bratislava`) for items expiring within 7 days; email requires `prefs.emailDigest`. The production environment sets `DIGEST_ENABLED=true`; the routeless production bootstrap and staging set it `false` so copied production users do not receive duplicate or premature digests. `MAINTENANCE_MODE` also suppresses the scheduled digest.
