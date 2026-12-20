# Production cutover runbook

Target state:

| Use | Web | API | Worker / Pages project | KV |
| --- | --- | --- | --- | --- |
| Production | `https://foodie.tjm.sk` | `https://foodie-api.tjm.sk` | `foodie-production` Pages, `foodie-api-production` Worker | `c10dfc1b686d4d95a207bc18f5f96573` |
| Staging | `https://foodie-staging.tjm.sk` | `https://foodie-api-staging.tjm.sk` | `foodie-staging` Pages, `foodie-api-staging` Worker | `f14a4873b1144683b90317d75b6a79ab` |

Current pre-cutover state is unusual: `foodie.tjm.sk` is a custom domain on the `foodie-staging` Pages project, and `foodie-api.tjm.sk` points at the `foodie-api-staging` Worker. Do not let the normal staging deploy run before the Pages production domain is moved, or it will publish staging web content to `foodie.tjm.sk`.

## Preflight

Run from the commit being cut over, with dependencies installed:

```sh
(cd worker && npm ci)
(cd mobile && npm ci)
export CLOUDFLARE_ACCOUNT_ID=8298ebe2fc93e55a92f8bc5727d5f331
node scripts/cloudflare-cutover.mjs status
```

The script uses `CLOUDFLARE_API_TOKEN` when present, otherwise the local `wrangler login` OAuth token. The Wrangler OAuth token is enough for inventory, Pages project creation, and KV copy, but not for Pages DNS rebinding. Before `rebind-pages`, set `CLOUDFLARE_API_TOKEN` to a token with at least account **Cloudflare Pages Edit**, account **Workers KV Storage Edit**, account **Workers Scripts/Routes Edit**, zone **Zone Read**, and zone **DNS Edit** for `tjm.sk`. KV backups are written outside the repository to `~/.cache/foodie-kv-backups` by default; override with `KV_BACKUP_DIR` if needed.

Before starting the cutover, freeze merges to `main` and disable the **Deploy to Staging** GitHub workflow so a push cannot race the temporary Worker/Pages state:

```sh
gh workflow disable "Deploy to Staging"
gh run list --workflow "Deploy to Staging" --status in_progress
gh run list --workflow "Deploy to Staging" --status queued
```

If either list has a run, cancel it before it reaches its deploy step (`gh run cancel <run-id>`) or wait for it to finish completely (`gh run watch <run-id>`). Do not begin while any staging deployment is active, and keep the workflow disabled until step 11; disabling it does not stop runs that are already queued or in progress. The pause must span the merge as well as the hostname move, because pre-cutover `main` still contains the old domain configuration.

## Cutover steps

1. Create the missing Pages project:

   ```sh
   node scripts/cloudflare-cutover.mjs create
   ```

2. Build and deploy production web without attaching it to the live domain yet:

   ```sh
   (cd mobile && EXPO_PUBLIC_API_URL=https://foodie-api.tjm.sk EXPO_PUBLIC_APP_ENV=production npx expo export --platform web --clear) && \
   (cd worker && npx wrangler pages deploy ../mobile/dist --project-name=foodie-production --branch=main)
   ```

   Verify `https://foodie-production.pages.dev` before continuing.

3. Put the currently live API Worker into production-origin compatibility mode while keeping `foodie-api.tjm.sk` attached to it:

   ```sh
   (cd worker && npx wrangler deploy --env staging --domain foodie-api.tjm.sk --var FRONTEND_ORIGIN:https://foodie.tjm.sk --var FRONTEND_RP_ID:foodie.tjm.sk --var DIGEST_ENABLED:true)
   ```

   This does not move API traffic. It lets browser requests from `https://foodie.tjm.sk` succeed as soon as the production Pages domain moves, while the intentional API route remains `https://foodie-api.tjm.sk`. The digest override keeps the currently live service responsible for digests until the write freeze; the staging default of `DIGEST_ENABLED=false` is for the post-cutover staging environment. Do not replace this with a normal staging deploy yet; the extra `--domain` keeps the production API hostname attached.

4. Move the Pages custom domains. This is the first live-traffic step:

   ```sh
   node scripts/cloudflare-cutover.mjs rebind-pages --yes
   ```

   Verify:

   - `https://foodie.tjm.sk` serves the production Pages deployment
   - `https://foodie-staging.tjm.sk` serves the staging Pages project

   At this point `foodie.tjm.sk` still talks to the old API Worker through `foodie-api.tjm.sk`; that is intentional.

5. Prepare a secrets file outside the repository, for example `~/.foodie-production-secrets.json` with mode `600`:

   ```json
   {
     "JWT_SECRET": "...",
     "BREVO_API_KEY": "...",
     "VAPID_PRIVATE_KEY": "...",
     "VAPID_PUBLIC_KEY": "..."
   }
   ```

   Cloudflare secrets are per Worker service, so they cannot be copied from `foodie-api-staging`. Use the existing values where required; rotating `JWT_SECRET` invalidates current sessions, and the Worker refuses to issue or verify sessions when it is absent. Use JSON rather than dotenv here so dollar signs in secret values are not expanded.

6. In one low-traffic window, put the currently live API into maintenance mode while keeping `foodie-api.tjm.sk` attached to the staging Worker:

   ```sh
   (cd worker && npx wrangler deploy --env staging --domain foodie-api.tjm.sk --var MAINTENANCE_MODE:1 --var FRONTEND_ORIGIN:https://foodie.tjm.sk --var FRONTEND_RP_ID:foodie.tjm.sk --var DIGEST_ENABLED:false)
   ```

   The extra `--domain` is required for this one deploy because Wrangler reconciles custom domains with the deploy target list; without it, the staging deploy can detach `foodie-api.tjm.sk` before production is ready. Wait at least 60 seconds for deployment propagation and in-flight requests, then verify `https://foodie-api.tjm.sk/auth/me` returns 503. This is the write freeze that prevents inventory changes being lost between the KV copy and the hostname move. Maintenance mode also prevents scheduled digest delivery during the freeze. If the cutover is aborted before the hostname moves, restore service without maintenance mode but with the production hostname retained: `(cd worker && npx wrangler deploy --env staging --domain foodie-api.tjm.sk --var FRONTEND_ORIGIN:https://foodie.tjm.sk --var FRONTEND_RP_ID:foodie.tjm.sk --var DIGEST_ENABLED:true)`.

   Before taking the KV snapshot, drain any digest invocation that was already running when maintenance mode deployed. Record the UTC time when the 503 verification first succeeds (`date -u`). Do not run the next step until at least 15 minutes after that time; 15 minutes is the maximum duration of a scheduled Worker invocation, so every pre-maintenance digest run has finished by then even if the platform does not stop running invocations during a deployment. For additional confirmation, watch `(cd worker && npx wrangler tail foodie-api-staging)` or the Worker's Observability invocations during the drain and wait for any in-flight cron invocation to report its completion. This wait is required even though newly started maintenance-mode invocations exit before digest delivery.

7. Copy staging KV into production KV, create the production Worker without moving the API hostname, and immediately move the hostname:

   ```sh
   node scripts/cloudflare-cutover.mjs copy-kv --yes && \
   (cd worker && npx wrangler deploy --env="" --secrets-file ~/.foodie-production-secrets.json) && \
   (cd worker && npx wrangler deploy --env production)
   ```

   The top-level Wrangler config intentionally has the production name/bindings but no route, so the first deploy creates `foodie-api-production` with its secrets already attached. The second deploy adds the custom domain. Wrangler will ask whether to move the existing `foodie-api.tjm.sk` custom domain from `foodie-api-staging`; confirm it. In non-interactive CI it moves automatically. The copy first verifies that the live API is returning the maintenance-mode 503. It overlays persistent staging keys onto production and preserves production-only keys; both namespaces are backed up first. It does not delete production keys that are absent from staging. Transient magic-link/passcode, passkey-challenge, and rate-limit keys are deliberately not copied, so a credential minted before the switch cannot be consumed independently through both Workers. After copying, the script exports staging again and compares it with the original snapshot. If a persistent key changed, the command fails after writing production KV but before the chained hostname deploys run; investigate the write freeze and rerun `copy-kv` in that case. A retry first reconciles only the tracked production writes from the incomplete copy back to the pre-copy production backup, so keys copied for records later deleted from staging do not remain behind while genuine production-only keys are preserved. Keep the KV backup directory and `production-copy-state.json` until the cutover is verified; the retry path depends on them. Digest delivery ownership moves without overlap: maintenance disables it on the old Worker before the snapshot, the routeless bootstrap production deploy keeps it disabled, and the final production-domain deploy enables it only when production becomes the owner.

   Securely remove the temporary secrets file after the deploys succeed.

8. Deploy the staging Worker normally with its new hostname and staging frontend origin. This removes both the temporary maintenance variable and the temporary production custom-domain target:

   ```sh
   (cd worker && npx wrangler deploy --env staging)
   ```

9. Verify and repair domain bindings if needed:

   ```sh
   node scripts/cloudflare-cutover.mjs status
   node scripts/cloudflare-cutover.mjs rebind-domains --yes
   ```

   Expected status:

   - `foodie-production`: `foodie.tjm.sk`
   - `foodie-staging`: `foodie-staging.tjm.sk`
   - `foodie-api.tjm.sk`: `foodie-api-production`
   - `foodie-api-staging.tjm.sk`: `foodie-api-staging`

10. Exercise the real flows before opening the production release workflow:

   - production web sign-in magic link and item sync
   - staging web sign-in magic link and item sync
   - production hourly digest delivery enabled; staging digest delivery intentionally disabled so migrated users are not emailed or pushed twice
   - Android App Links / credential-sharing file at `https://foodie.tjm.sk/.well-known/assetlinks.json`
   - iOS association file at `https://foodie.tjm.sk/.well-known/apple-app-site-association`

11. Merge the cutover commit into `main`, then re-enable and manually start staging automation:

   ```sh
   gh workflow enable "Deploy to Staging"
   gh workflow run "Deploy to Staging" --ref main
   ```

   The manual dispatch is required because GitHub does not queue the merge event while the workflow is disabled. Monitor that run before allowing further merges.

## Release model after cutover

- Push to `main` deploys staging web/API.
- Manual **Build and Submit Store Testing** reserves `vMAJOR.MINOR.PATCH-stagingN` for the next unreleased patch base, builds against staging, and submits Android internal / iOS TestFlight. iOS uses that numeric next-patch value as `CFBundleShortVersionString` so uploads remain acceptable after the preceding production release; the full staging label is used in Android/version display, the splash screen, and the persistent banner.
- Manual **Release to Production** runs CI, creates `vMAJOR.MINOR.PATCH` plus a GitHub release, deploys production web/API, then builds production-configured store binaries. Android is submitted to Play internal testing for device testing and manual promotion in Play Console; iOS is submitted to App Store Connect/TestFlight. The bump input is `patch` by default; `minor` and `major` reset the lower digits.
- Until the first clean production tag exists, legacy `development-vX.Y.Z-buildN` tags are treated as the store-version baseline so the new scheme does not regress below already uploaded testing versions.

The shared **Store Build and Submit** workflow can be manually dispatched to rebuild/resubmit one platform without creating a release/tag; use this for binary recovery.

Required GitHub secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `EXPO_TOKEN`. PostHog source-map upload uses GitHub OIDC trusted workload identity from committed `posthog.json`; the PostHog project must trust `tojemoc/foodie` manual (`workflow_dispatch`) store-build runs with `error_tracking:write`.
