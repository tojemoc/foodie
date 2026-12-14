#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STAGING_KV = 'f14a4873b1144683b90317d75b6a79ab';
const PRODUCTION_KV = 'c10dfc1b686d4d95a207bc18f5f96573';
const ZONE_NAME = 'tjm.sk';
const PAGES_DOMAINS = [
  ['foodie.tjm.sk', 'foodie-production'],
  ['foodie-staging.tjm.sk', 'foodie-staging'],
];
const WORKER_DOMAINS = [
  ['foodie-api.tjm.sk', 'foodie-api-production'],
  ['foodie-api-staging.tjm.sk', 'foodie-api-staging'],
];
const COPY_TTL_MARGIN_SECONDS = 120;

class OperationalError extends Error {}

export function redactDiagnosticPath(path) {
  return path.replace(/\/values\/[^/?]+/g, '/values/[redacted]');
}

function accountId() {
  const id = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!id) throw new OperationalError('Set CLOUDFLARE_ACCOUNT_ID before running the cutover script');
  return id;
}

let cachedApiToken;
function apiToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  if (cachedApiToken) return cachedApiToken;
  let output;
  try {
    output = execFileSync('npx', ['wrangler', 'auth', 'token', '--json'], {
      cwd: fileURLToPath(new URL('../worker', import.meta.url)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new OperationalError('Could not read the Wrangler OAuth token; run wrangler login or set CLOUDFLARE_API_TOKEN');
  }
  const token = JSON.parse(output).token;
  if (!token) throw new OperationalError('Wrangler did not return an auth token');
  cachedApiToken = token;
  return cachedApiToken;
}

async function cf(method, path, body) {
  const diagnosticPath = redactDiagnosticPath(path);
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${apiToken()}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new OperationalError(`Cloudflare returned non-JSON ${response.status} for ${method} ${diagnosticPath}`);
  }
  if (!response.ok || payload?.success === false) {
    const detail = payload?.errors?.map((error) => `${error.code}: ${error.message}`).join('; ');
    throw new OperationalError(`Cloudflare ${method} ${diagnosticPath} failed (${response.status})${detail ? `: ${detail}` : ''}`);
  }
  return payload?.result;
}

async function getKvValue(namespaceId, key) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId()}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}`, {
    headers: { authorization: `Bearer ${apiToken()}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new OperationalError(`Cloudflare KV value GET failed (${response.status}) for namespace ${namespaceId}`);
  return response.text();
}

async function listKvKeys(namespaceId) {
  const keys = [];
  let cursor = '';
  do {
    const query = cursor ? `?limit=1000&cursor=${encodeURIComponent(cursor)}` : '?limit=1000';
    const path = `/accounts/${accountId()}/storage/kv/namespaces/${namespaceId}/keys${query}`;
    const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      headers: { authorization: `Bearer ${apiToken()}` },
    });
    const payload = await response.json();
    if (!response.ok || payload.success === false) {
      throw new OperationalError(`Cloudflare KV list failed: ${payload.errors?.map((error) => error.message).join('; ') ?? response.status}`);
    }
    keys.push(...payload.result);
    cursor = payload.result_info?.cursor ?? '';
  } while (cursor);
  return keys;
}

async function exportKv(namespaceId) {
  const keys = await listKvKeys(namespaceId);
  const entries = [];
  for (let index = 0; index < keys.length; index += 10) {
    const batch = keys.slice(index, index + 10);
    const batchEntries = await Promise.all(batch.map(async ({ name, expiration, metadata }) => {
      const value = await getKvValue(namespaceId, name);
      if (value === null) return null;
      return {
        key: name,
        value,
        ...(expiration ? { expiration } : {}),
        ...(metadata ? { metadata } : {}),
      };
    }));
    entries.push(...batchEntries.filter((entry) => entry !== null));
  }
  return { exportedAt: new Date().toISOString(), namespaceId, entries };
}

function backupDir() {
  const dir = process.env.KV_BACKUP_DIR ?? join(homedir(), '.cache', 'foodie-kv-backups');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function backupPath(namespaceId) {
  return join(backupDir(), `${new Date().toISOString().replaceAll(':', '-')}-${namespaceId}.json`);
}

function migrationStatePath() {
  return join(backupDir(), 'production-copy-state.json');
}

function writeJsonAtomic(path, value) {
  const temporaryPath = `${path}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, path);
}

function readMigrationState() {
  const path = migrationStatePath();
  if (!existsSync(path)) return null;
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    if (state?.version !== 1 || !['in-progress', 'complete'].includes(state.status) || typeof state.productionBackupPath !== 'string' || !Array.isArray(state.writtenKeys)) {
      throw new Error('invalid schema');
    }
    return state;
  } catch {
    throw new OperationalError(`KV copy state at ${path} is unreadable; restore it or reconcile production manually from the pre-copy backup before retrying`);
  }
}

async function backupKv(namespaceId) {
  const backup = await exportKv(namespaceId);
  const path = backupPath(namespaceId);
  writeFileSync(path, `${JSON.stringify(backup, null, 2)}\n`, { mode: 0o600 });
  return { path, count: backup.entries.length, backup };
}

export function shouldCopyKvKey(key) {
  return !['magiclink:', 'magiccode:', 'magicfail:', 'challenge:'].some((prefix) => key.startsWith(prefix));
}

export function hasMinimumTtl(expiration, nowSeconds, minimumSeconds = 60) {
  return !expiration || expiration > nowSeconds + minimumSeconds;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function copySnapshotEqual(beforeEntries, afterEntries, nowSeconds = Math.floor(Date.now() / 1000)) {
  const normalize = (entries) => entries
    .filter(({ key }) => shouldCopyKvKey(key))
    .filter(({ expiration }) => !expiration || expiration > nowSeconds)
    .map(({ key, value, expiration, metadata }) => ({ key, value, expiration, metadata }))
    .sort((a, b) => a.key.localeCompare(b.key));
  return stableStringify(normalize(beforeEntries)) === stableStringify(normalize(afterEntries));
}

function kvEntriesEqual(a, b) {
  return a.value === b.value
    && (a.expiration ?? null) === (b.expiration ?? null)
    && stableStringify(a.metadata ?? null) === stableStringify(b.metadata ?? null);
}

function copyableEntry(entry) {
  return {
    key: entry.key,
    value: entry.value,
    ...(entry.expiration ? { expiration: entry.expiration } : {}),
    ...(entry.metadata ? { metadata: entry.metadata } : {}),
  };
}

export function reconciliationPlan(baselineEntries, currentEntries, nowSeconds, affectedKeys) {
  const restorableBaseline = new Map();
  for (const entry of baselineEntries) {
    if (!shouldCopyKvKey(entry.key)) continue;
    if (!hasMinimumTtl(entry.expiration, nowSeconds, COPY_TTL_MARGIN_SECONDS)) continue;
    restorableBaseline.set(entry.key, copyableEntry(entry));
  }

  const currentPersistent = new Map();
  for (const entry of currentEntries) {
    if (shouldCopyKvKey(entry.key)) currentPersistent.set(entry.key, entry);
  }

  const writes = [];
  const deletes = [];
  for (const key of new Set(affectedKeys)) {
    const baseline = restorableBaseline.get(key);
    const current = currentPersistent.get(key);
    if (baseline && (!current || !kvEntriesEqual(baseline, current))) writes.push(baseline);
    if (!baseline && current) deletes.push(key);
  }
  return { writes, deletes };
}

async function assertMaintenanceMode() {
  let response;
  try {
    response = await fetch('https://foodie-api.tjm.sk/auth/me');
  } catch {
    throw new OperationalError('Could not reach foodie-api.tjm.sk; enable maintenance mode before copying KV');
  }
  const body = await response.text();
  if (response.status !== 503 || !body.includes('temporarily unavailable')) {
    throw new OperationalError('Refusing to copy KV until the live API is in maintenance mode; follow the maintenance-mode step in docs/production-cutover.md');
  }
}

async function bulkWriteKv(namespaceId, entries) {
  let written = 0;
  const successfulKeys = [];
  const unsuccessfulKeys = [];
  for (let index = 0; index < entries.length; index += 500) {
    const batch = entries.slice(index, index + 500);
    const result = await cf('PUT', `/accounts/${accountId()}/storage/kv/namespaces/${namespaceId}/bulk`, batch);
    if (typeof result?.successful_key_count !== 'number') throw new OperationalError('KV bulk write response did not report successful_key_count');
    const failed = new Set(result.unsuccessful_keys ?? []);
    written += result.successful_key_count;
    successfulKeys.push(...batch.filter(({ key }) => !failed.has(key)).map(({ key }) => key));
    unsuccessfulKeys.push(...failed);
  }
  return { written, successfulKeys, unsuccessfulKeys };
}

async function bulkDeleteKv(namespaceId, keys) {
  const unsuccessfulKeys = [];
  for (let index = 0; index < keys.length; index += 500) {
    const result = await cf('POST', `/accounts/${accountId()}/storage/kv/namespaces/${namespaceId}/bulk/delete`, keys.slice(index, index + 500));
    if (typeof result?.successful_key_count !== 'number') throw new OperationalError('KV bulk delete response did not report successful_key_count');
    unsuccessfulKeys.push(...(result.unsuccessful_keys ?? []));
  }
  return { unsuccessfulKeys };
}

function readProductionBackup(path) {
  try {
    const backup = JSON.parse(readFileSync(path, 'utf8'));
    if (backup?.namespaceId !== PRODUCTION_KV || !Array.isArray(backup.entries)) throw new Error('invalid schema');
    return backup;
  } catch {
    throw new OperationalError(`Could not read the pre-copy production backup at ${path}; restore that file before retrying copy-kv`);
  }
}

async function reconcileProductionToBackup(path, affectedKeys) {
  const baseline = readProductionBackup(path);
  const current = await exportKv(PRODUCTION_KV);
  const plan = reconciliationPlan(baseline.entries, current.entries, Math.floor(Date.now() / 1000), affectedKeys);
  if (!plan.writes.length && !plan.deletes.length) {
    console.log('Production KV already matches the pre-copy baseline for persistent keys');
    return;
  }

  const writes = await bulkWriteKv(PRODUCTION_KV, plan.writes);
  if (writes.unsuccessfulKeys.length) {
    throw new OperationalError(`Production KV reconciliation could not restore ${writes.unsuccessfulKeys.length} keys; rerun copy-kv before deploying production`);
  }
  const deletes = await bulkDeleteKv(PRODUCTION_KV, plan.deletes);
  if (deletes.unsuccessfulKeys.length) {
    throw new OperationalError(`Production KV reconciliation could not remove ${deletes.unsuccessfulKeys.length} prior migration keys; rerun copy-kv before deploying production`);
  }
  console.log(`Reconciled production KV to the pre-copy baseline: restored ${plan.writes.length} keys and removed ${plan.deletes.length} prior migration keys`);
}

function writeMigrationState(state) {
  writeJsonAtomic(migrationStatePath(), {
    ...state,
    updatedAt: new Date().toISOString(),
  });
}

async function copyKv(yes) {
  if (!yes) throw new OperationalError('copy-kv overwrites matching production keys; rerun with --yes after reviewing the plan');
  await assertMaintenanceMode();
  console.log('Backing up staging and production KV namespaces...');
  const [stagingBackup, productionBackup] = await Promise.all([backupKv(STAGING_KV), backupKv(PRODUCTION_KV)]);
  console.log(`Staging backup: ${stagingBackup.count} keys -> ${stagingBackup.path}`);
  console.log(`Production backup: ${productionBackup.count} keys -> ${productionBackup.path}`);

  const priorState = readMigrationState();
  let state;
  if (priorState?.status === 'in-progress') {
    console.log('Reconciling production KV from the prior incomplete copy before retrying...');
    await reconcileProductionToBackup(priorState.productionBackupPath, priorState.writtenKeys);
    state = { ...priorState, writtenKeys: [] };
  } else {
    state = {
      version: 1,
      status: 'in-progress',
      productionBackupPath: productionBackup.path,
      writtenKeys: [],
    };
  }
  writeMigrationState(state);

  const entries = stagingBackup.backup.entries
    .filter(({ key }) => shouldCopyKvKey(key))
    .map(copyableEntry);
  const skippedTransient = stagingBackup.backup.entries.length - entries.length;

  let written = 0;
  let skippedExpiring = 0;
  const unsuccessful = [];
  for (let index = 0; index < entries.length; index += 500) {
    const now = Math.floor(Date.now() / 1000);
    const batch = entries.slice(index, index + 500).filter(({ expiration }) => {
      if (hasMinimumTtl(expiration, now, COPY_TTL_MARGIN_SECONDS)) return true;
      skippedExpiring++;
      return false;
    });
    if (!batch.length) continue;
    state.writtenKeys = [...new Set([...state.writtenKeys, ...batch.map(({ key }) => key)])];
    writeMigrationState(state);
    const result = await bulkWriteKv(PRODUCTION_KV, batch);
    written += result.written;
    unsuccessful.push(...result.unsuccessfulKeys);
  }
  if (unsuccessful.length) throw new OperationalError(`KV copy incomplete for ${unsuccessful.length} keys; rerun copy-kv. The retry will first reconcile production KV from ${state.productionBackupPath}`);

  console.log('Verifying the staging snapshot remained frozen during the copy...');
  const verification = await exportKv(STAGING_KV);
  if (!copySnapshotEqual(stagingBackup.backup.entries, verification.entries)) {
    throw new OperationalError(`Staging KV changed during the copy. Production KV was written, but the production hostname was not moved; investigate the write freeze, then rerun copy-kv. The retry will first reconcile production KV from ${state.productionBackupPath}`);
  }

  writeMigrationState({ ...state, status: 'complete' });
  const skipped = skippedTransient + skippedExpiring;
  console.log(`Copied ${written}/${entries.length} staging keys into production KV.${skipped ? ` Skipped ${skippedTransient} transient auth keys and ${skippedExpiring} keys with less than two minutes remaining.` : ''}`);
}

async function listPagesProjects() {
  const projects = [];
  for (let page = 1; ; page += 1) {
    const result = await cf('GET', `/accounts/${accountId()}/pages/projects?page=${page}&per_page=10`);
    projects.push(...result);
    if (result.length < 10) return projects;
  }
}

async function createPagesProject(name) {
  const projects = await listPagesProjects();
  if (projects.some((project) => project.name === name)) {
    console.log(`Pages project ${name} already exists`);
    return;
  }
  await cf('POST', `/accounts/${accountId()}/pages/projects`, { name, production_branch: 'main' });
  console.log(`Created Pages project ${name}`);
}

async function createResources() {
  await createPagesProject('foodie-production');
  await createPagesProject('foodie-staging');
  console.log('Workers are created by wrangler deploy; run the runbook steps before rebinding domains.');
}

async function pagesDomains(projectName) {
  return cf('GET', `/accounts/${accountId()}/pages/projects/${encodeURIComponent(projectName)}/domains`);
}

let cachedZoneId;
async function zoneId() {
  if (cachedZoneId) return cachedZoneId;
  const zones = await cf('GET', `/zones?name=${encodeURIComponent(ZONE_NAME)}`);
  const zone = zones.find((candidate) => candidate.name === ZONE_NAME);
  if (!zone) throw new OperationalError(`Cloudflare zone ${ZONE_NAME} not found`);
  cachedZoneId = zone.id;
  return cachedZoneId;
}

async function ensurePagesDnsRecord(hostname, projectName) {
  const zone = await zoneId();
  const target = `${projectName}.pages.dev`;
  const records = await cf('GET', `/zones/${zone}/dns_records?name=${encodeURIComponent(hostname)}`);
  const conflicts = records.filter((record) => record.type !== 'CNAME');
  if (conflicts.length) {
    throw new OperationalError(`${hostname} has non-CNAME DNS records (${conflicts.map((record) => record.type).join(', ')}); remove or move them manually before cutover`);
  }

  const body = { type: 'CNAME', name: hostname, content: target, proxied: true, ttl: 1 };
  const existing = records.find((record) => record.type === 'CNAME');
  if (!existing) {
    await cf('POST', `/zones/${zone}/dns_records`, body);
    console.log(`Created DNS CNAME ${hostname} -> ${target}`);
  } else if (existing.content !== target || existing.proxied !== true) {
    await cf('PATCH', `/zones/${zone}/dns_records/${existing.id}`, body);
    console.log(`Updated DNS CNAME ${hostname} -> ${target}`);
  } else {
    console.log(`DNS CNAME ${hostname} already points at ${target}`);
  }
}

async function rebindPagesDomain(hostname, targetProject) {
  const projects = await listPagesProjects();
  const domainsByProject = new Map();
  for (const project of projects) {
    domainsByProject.set(project.name, await pagesDomains(project.name));
  }
  const targetDomains = domainsByProject.get(targetProject) ?? await pagesDomains(targetProject);
  const sourceProjects = projects
    .filter((project) => project.name !== targetProject)
    .filter((project) => domainsByProject.get(project.name)?.some((domain) => domain.name === hostname))
    .map((project) => project.name);
  const alreadyAttached = targetDomains.some((domain) => domain.name === hostname);

  const detachedFrom = [];
  let replacementAttachAttempted = false;
  try {
    for (const projectName of sourceProjects) {
      await cf('DELETE', `/accounts/${accountId()}/pages/projects/${encodeURIComponent(projectName)}/domains/${encodeURIComponent(hostname)}`);
      detachedFrom.push(projectName);
      console.log(`Removed ${hostname} from Pages project ${projectName}`);
    }

    if (!alreadyAttached) {
      replacementAttachAttempted = true;
      await cf('POST', `/accounts/${accountId()}/pages/projects/${encodeURIComponent(targetProject)}/domains`, { name: hostname });
      console.log(`Attached ${hostname} to Pages project ${targetProject}`);
    } else {
      console.log(`${hostname} already attached to Pages project ${targetProject}`);
    }
    await ensurePagesDnsRecord(hostname, targetProject);
  } catch (error) {
    let rollbackFailed = false;
    if (replacementAttachAttempted) {
      try {
        const currentTargetDomains = await pagesDomains(targetProject);
        if (currentTargetDomains.some((domain) => domain.name === hostname)) {
          await cf('DELETE', `/accounts/${accountId()}/pages/projects/${encodeURIComponent(targetProject)}/domains/${encodeURIComponent(hostname)}`);
        }
      } catch {
        rollbackFailed = true;
      }
    }
    for (const projectName of detachedFrom) {
      try {
        await cf('POST', `/accounts/${accountId()}/pages/projects/${encodeURIComponent(projectName)}/domains`, { name: hostname });
        console.error(`Restored ${hostname} to Pages project ${projectName} after the replacement failed`);
      } catch {
        rollbackFailed = true;
      }
    }
    if (rollbackFailed) {
      throw new OperationalError(`Failed to move ${hostname} to Pages project ${targetProject}, and rollback to the previous Pages project also failed; repair the Pages custom domain manually before continuing`);
    }
    throw error;
  }
}

async function assertPagesDnsAccess() {
  let zone;
  try {
    zone = await zoneId();
  } catch {
    throw new OperationalError(`Pages rebinding requires a CLOUDFLARE_API_TOKEN with Zone Read and DNS Edit for ${ZONE_NAME}`);
  }

  const probeName = `_foodie-cutover-preflight-${randomUUID()}.${ZONE_NAME}`;
  let probeId;
  try {
    const created = await cf('POST', `/zones/${zone}/dns_records`, {
      type: 'TXT',
      name: probeName,
      content: 'cutover-preflight',
      ttl: 120,
    });
    probeId = created?.id;
  } catch {
    throw new OperationalError(`Pages rebinding requires a CLOUDFLARE_API_TOKEN with DNS Edit for ${ZONE_NAME}; the temporary TXT write probe failed`);
  }
  if (!probeId) throw new OperationalError('Cloudflare DNS write probe did not return a record id');
  try {
    await cf('DELETE', `/zones/${zone}/dns_records/${probeId}`);
  } catch {
    throw new OperationalError(`Cloudflare DNS write probe created ${probeName} but could not delete it; remove that TXT record manually before rerunning the cutover`);
  }
}

async function assertPagesDnsConflicts() {
  const zone = await zoneId();
  for (const [hostname] of PAGES_DOMAINS) {
    const records = await cf('GET', `/zones/${zone}/dns_records?name=${encodeURIComponent(hostname)}`);
    const conflicts = records.filter((record) => record.type !== 'CNAME');
    if (conflicts.length) {
      throw new OperationalError(`${hostname} has non-CNAME DNS records (${conflicts.map((record) => record.type).join(', ')}); remove or move them manually before cutover`);
    }
  }
}

async function rebindWorkerDomain(hostname, service) {
  const existing = (await cf('GET', `/accounts/${accountId()}/workers/domains?hostname=${encodeURIComponent(hostname)}`))
    .find((domain) => domain.hostname === hostname);
  if (existing?.service === service) {
    console.log(`${hostname} already attached to Worker ${service}`);
    return;
  }
  if (existing) {
    await cf('DELETE', `/accounts/${accountId()}/workers/domains/${existing.id}`);
    console.log(`Detached ${hostname} from Worker ${existing.service}`);
  }
  try {
    await cf('PUT', `/accounts/${accountId()}/workers/domains`, { hostname, service, zone_name: ZONE_NAME });
  } catch (error) {
    if (existing) {
      try {
        await cf('PUT', `/accounts/${accountId()}/workers/domains`, { hostname, service: existing.service, zone_name: ZONE_NAME });
        console.error(`Restored ${hostname} to Worker ${existing.service} after the replacement attach failed`);
      } catch {
        throw new OperationalError(`Failed to attach ${hostname} to Worker ${service}, and rollback to Worker ${existing.service} also failed; repair the Worker domain manually before continuing`);
      }
    }
    throw error;
  }
  console.log(`Attached ${hostname} to Worker ${service}`);
}

async function rebindWorkerDomains(yes) {
  if (!yes) throw new OperationalError('rebind-workers briefly moves live hostnames; rerun with --yes during the cutover window');
  for (const [hostname, service] of WORKER_DOMAINS) await rebindWorkerDomain(hostname, service);
}

async function rebindPagesDomains(yes, preflight = true) {
  if (!yes) throw new OperationalError('rebind-pages briefly moves live hostnames; rerun with --yes during the cutover window');
  if (preflight) {
    await assertPagesDnsAccess();
    await assertPagesDnsConflicts();
  }
  for (const [hostname, project] of PAGES_DOMAINS) await rebindPagesDomain(hostname, project);
}

async function rebindDomains(yes) {
  if (!yes) throw new OperationalError('rebind-domains briefly moves live hostnames; rerun with --yes during the cutover window');
  await assertPagesDnsAccess();
  await assertPagesDnsConflicts();
  await rebindWorkerDomains(yes);
  await rebindPagesDomains(yes, false);
}

async function status() {
  const projects = await listPagesProjects();
  console.log('Pages projects:');
  for (const name of ['foodie-production', 'foodie-staging']) {
    const project = projects.find((candidate) => candidate.name === name);
    if (!project) {
      console.log(`  ${name}: missing`);
      continue;
    }
    const domains = await pagesDomains(name);
    console.log(`  ${name}: ${domains.map((domain) => `${domain.name}${domain.status === 'active' ? '' : ` (${domain.status}${domain.verification_data?.error_message ? `: ${domain.verification_data.error_message}` : ''})`}`).join(', ') || 'no custom domains'}`);
  }
  console.log('Worker domains:');
  for (const [hostname] of WORKER_DOMAINS) {
    const matches = await cf('GET', `/accounts/${accountId()}/workers/domains?hostname=${encodeURIComponent(hostname)}`);
    const match = matches.find((domain) => domain.hostname === hostname);
    console.log(`  ${hostname}: ${match?.service ?? 'unattached'}`);
  }
  console.log('KV key counts:');
  console.log(`  staging: ${(await listKvKeys(STAGING_KV)).length}`);
  console.log(`  production: ${(await listKvKeys(PRODUCTION_KV)).length}`);
}

const [command, ...args] = process.argv.slice(2);
const yes = args.includes('--yes');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (command === 'status') await status();
    else if (command === 'create') await createResources();
    else if (command === 'copy-kv') await copyKv(yes);
    else if (command === 'rebind-pages') await rebindPagesDomains(yes);
    else if (command === 'rebind-workers') await rebindWorkerDomains(yes);
    else if (command === 'rebind-domains') await rebindDomains(yes);
    else {
      throw new OperationalError('Usage: cloudflare-cutover.mjs status | create | copy-kv --yes | rebind-pages --yes | rebind-workers --yes | rebind-domains --yes');
    }
  } catch (error) {
    if (error instanceof OperationalError) console.error(error.message);
    else console.error('Unexpected cutover error; check Wrangler, network access, and credential configuration');
    process.exitCode = 1;
  }
}
