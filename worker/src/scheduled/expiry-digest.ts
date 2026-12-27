import type { Env, User, Item, DigestDeliveryStamp } from '../types.js';
import {
  getItems as kvGetItems,
  getPushSubscriptions,
  deletePushSubscription,
  getUserPrefs,
  getDigestStamp,
  putDigestStamp,
  endpointKeyHash,
  DEFAULT_DIGEST_TIMEZONE,
  type StoredPushSubscription,
} from '../lib/kv.js';
import { sendBrevoEmail } from '../lib/brevo.js';
import { sendPushNotification, PushSendError } from '../lib/webpush.js';
import type { PushPayload } from '../lib/webpush.js';
import { maintenanceModeEnabled } from '../lib/maintenance.js';

/** Inclusive day offset from local "today" (0 = today) → next 7 calendar days. */
const DIGEST_DAYS = 6;
/** Local hour (0–23) when the digest should fire. */
const DIGEST_LOCAL_HOUR = 8;
/** Keep plaintext within the guaranteed 4096-byte encrypted body after aes128gcm overhead. */
const MAX_PUSH_PLAINTEXT_BYTES = 4096 - 86 - 16 - 1;
const SHOWN_PUSH_ITEMS = 5;

interface ExpiringRow {
  name: string;
  expiry: string;
  placement: string;
}

interface LocalClock {
  hour: number;
  date: string; // YYYY-MM-DD in the given timezone
}

/**
 * Hourly cron: for each user whose local clock is at/after 08:00, email + Web Push a
 * list of items expiring within the next week (opt-in email via prefs).
 * Each channel / subscription is stamped only after a successful send so failed
 * Brevo/push attempts remain eligible for retry later the same local day.
 */
export function digestDeliveryEnabled(env: Pick<Env, 'DIGEST_ENABLED' | 'MAINTENANCE_MODE'>): boolean {
  if (maintenanceModeEnabled(env)) return false;
  const configured = env.DIGEST_ENABLED?.trim().toLowerCase();
  return configured !== '0' && configured !== 'false';
}

export async function runExpiryDigest(env: Env): Promise<void> {
  if (!digestDeliveryEnabled(env)) {
    console.log('expiry-digest: disabled for this environment, skipping');
    return;
  }

  const canEmail = !!env.BREVO_API_KEY;
  const canPush  = !!(env.VAPID_PRIVATE_KEY && env.VAPID_PUBLIC_KEY);

  if (!canEmail && !canPush) {
    console.warn('expiry-digest: neither BREVO_API_KEY nor VAPID keys set, skipping');
    return;
  }

  const now = new Date();
  let cursor: string | undefined;
  let processed = 0;
  let emailsSent = 0;
  let pushesSent = 0;
  let skippedHour = 0;
  let failedUsers = 0;

  do {
    const list = await env.FOODIE_KV.list({ prefix: 'user:', cursor });
    for (const { name: key } of list.keys) {
      const userId = key.slice('user:'.length);
      if (!userId) continue;

      try {
        const user = await env.FOODIE_KV.get<User>(key, 'json');
        if (!user?.email) continue;

        const prefs = await getUserPrefs(env, userId);
        const clock = localClock(now, prefs.timezone || DEFAULT_DIGEST_TIMEZONE);

        // Before 08:00 local — wait. At/after 08:00, allow retries when stamps are unset.
        if (clock.hour < DIGEST_LOCAL_HOUR) {
          skippedHour++;
          continue;
        }

        const stamp = await getDigestStamp(env, userId);
        const wantEmail = canEmail && prefs.emailDigest && stamp.email !== clock.date;
        const subs = canPush ? await getPushSubscriptions(env, userId) : [];
        const pendingPush = canPush
          ? await pendingPushSubs(subs, stamp, clock.date)
          : [];

        if (!wantEmail && !pendingPush.length && stamp.empty === clock.date) continue;

        const items = (await kvGetItems(env, userId)) ?? [];
        const expiring = filterExpiringSoon(items, clock.date);
        if (!expiring.length) {
          if (stamp.empty !== clock.date) {
            await putDigestStamp(env, userId, { ...stamp, empty: clock.date });
          }
          continue;
        }

        processed++;
        const nextStamp: DigestDeliveryStamp = {
          ...stamp,
          pushByEndpoint: { ...(stamp.pushByEndpoint ?? {}) },
        };

        if (wantEmail) {
          const html = buildDigestHtml(expiring, env.FRONTEND_ORIGIN || 'https://foodie.tjm.sk');
          const result = await sendBrevoEmail({
            apiKey:    env.BREVO_API_KEY!,
            to:        user.email,
            fromEmail: env.EMAIL_FROM      || 'foodie@tjm.sk',
            fromName:  env.EMAIL_FROM_NAME || 'Foodie',
            subject:   `Foodie — ${expiring.length} item(s) expiring in the next week`,
            html,
          });
          if (result.ok) {
            emailsSent++;
            nextStamp.email = clock.date;
          } else {
            console.error('expiry-digest: Brevo failed for', userId, result.body);
          }
        }

        if (pendingPush.length) {
          const delivered = await sendExpiryPush(env, userId, expiring, pendingPush);
          pushesSent += delivered.length;
          for (const hash of delivered) {
            nextStamp.pushByEndpoint![hash] = clock.date;
          }
          // Drop legacy whole-channel stamp once we track per subscription.
          if (nextStamp.push === clock.date) delete nextStamp.push;
        }

        if (
          nextStamp.email !== stamp.email ||
          nextStamp.push !== stamp.push ||
          nextStamp.empty !== stamp.empty ||
          JSON.stringify(nextStamp.pushByEndpoint ?? {}) !== JSON.stringify(stamp.pushByEndpoint ?? {})
        ) {
          await putDigestStamp(env, userId, nextStamp);
        }
      } catch (err) {
        failedUsers++;
        // Legacy keys can contain emails and parser errors can echo values.
        const diagnostic = err instanceof Error ? err.name : typeof err;
        console.error('expiry-digest: user processing failed, key hash', await endpointKeyHash(key), diagnostic);
      }
    }
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);

  console.log(
    `expiry-digest: done — delivered users ${processed}, emails ${emailsSent}, pushes ${pushesSent}, wrong-hour ${skippedHour}, failed users ${failedUsers}`,
  );
}

async function pendingPushSubs(
  subs: StoredPushSubscription[],
  stamp: DigestDeliveryStamp,
  localDate: string,
): Promise<StoredPushSubscription[]> {
  if (!subs.length) return [];
  // Legacy whole-channel success: treat every current sub as already delivered today.
  if (stamp.push === localDate) return [];
  const byEndpoint = stamp.pushByEndpoint ?? {};
  const pending: StoredPushSubscription[] = [];
  for (const sub of subs) {
    const hash = await endpointKeyHash(sub.endpoint);
    if (byEndpoint[hash] !== localDate) pending.push(sub);
  }
  return pending;
}

export function localClock(now: Date, timeZone: string): LocalClock {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
    const year = get('year');
    const month = get('month');
    const day = get('day');
    const hour = Number(get('hour'));
    return {
      hour: Number.isFinite(hour) ? hour : -1,
      date: `${year}-${month}-${day}`,
    };
  } catch {
    return {
      hour: now.getUTCHours(),
      date: now.toISOString().slice(0, 10),
    };
  }
}

const textEncoder = new TextEncoder();

function utf8Bytes(text: string): number {
  return textEncoder.encode(text).length;
}

function clipUtf8(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const ellipsis = '…';
  const contentBytes = maxBytes >= utf8Bytes(ellipsis) ? maxBytes - utf8Bytes(ellipsis) : maxBytes;
  let out = '';
  let used = 0;
  for (const char of text) {
    const size = utf8Bytes(char);
    if (used + size > contentBytes) break;
    out += char;
    used += size;
  }
  return maxBytes >= utf8Bytes(ellipsis) ? `${out}${ellipsis}` : out;
}

function expiryPushPayload(body: string): PushPayload {
  return {
    title: 'Foodie — expiring this week',
    body,
    url:   '/',
    tag:   'foodie-expiry',
  };
}

function pushBodyFits(body: string): boolean {
  return utf8Bytes(JSON.stringify(expiryPushPayload(body))) <= MAX_PUSH_PLAINTEXT_BYTES;
}

export function buildExpiryPushBody(rows: ExpiringRow[]): string {
  const render = (shownRows: ExpiringRow[], nameBytes: number, hidden: number) => {
    const shown = shownRows
      .map(r => `${clipUtf8(r.name, nameBytes)} (${r.expiry})`)
      .join(', ');
    return `${shown}${hidden ? ` (+${hidden} more)` : ''}`;
  };

  for (let count = Math.min(rows.length, SHOWN_PUSH_ITEMS); count > 0; count--) {
    const shownRows = rows.slice(0, count);
    const hidden = rows.length - count;
    if (!pushBodyFits(render(shownRows, 0, hidden))) continue;

    let low = 0;
    const maxNameBytes = Math.max(0, ...shownRows.map(r => utf8Bytes(r.name)));
    const full = render(shownRows, maxNameBytes, hidden);
    if (pushBodyFits(full)) return full;

    let high = maxNameBytes;
    let best = render(shownRows, 0, hidden);
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = render(shownRows, mid, hidden);
      if (pushBodyFits(candidate)) {
        best = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return best;
  }
  return '';
}

export function buildExpiryPushPayload(rows: ExpiringRow[]): PushPayload {
  return expiryPushPayload(buildExpiryPushBody(rows));
}

/** Returns endpoint hashes that received the push successfully. */
async function sendExpiryPush(
  env: Env,
  userId: string,
  rows: ExpiringRow[],
  subs: StoredPushSubscription[],
): Promise<string[]> {
  if (!subs.length) return [];

  const payload = buildExpiryPushPayload(rows);

  const delivered: string[] = [];

  for (const sub of subs) {
    const hash = await endpointKeyHash(sub.endpoint);
    try {
      await sendPushNotification(
        { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        payload,
        {
          VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY!,
          VAPID_PUBLIC_KEY:  env.VAPID_PUBLIC_KEY!,
          EMAIL_FROM:        env.EMAIL_FROM,
        },
      );
      delivered.push(hash);
    } catch (err) {
      if (err instanceof PushSendError && err.code === 'subscription_gone') {
        console.log('expiry-digest: pruning stale push sub for', userId);
        await deletePushSubscription(env, userId, sub.endpoint);
        continue;
      }
      console.error('expiry-digest: push failed for', userId, err);
    }
  }

  return delivered;
}

/** Exported for unit tests. `todayIso` is local YYYY-MM-DD. */
function safeItemName(value: unknown): string {
  try {
    return String(value);
  } catch {
    return 'Item';
  }
}

export function filterExpiringSoon(items: Item[], todayIso: string): ExpiringRow[] {
  const today = parseIsoDateUtc(todayIso);
  if (!today) return [];
  const out: ExpiringRow[] = [];

  for (const c of items) {
    if (!c.expiryDate) continue;
    const d = parseIsoDateUtc(c.expiryDate);
    if (!d) continue;
    const days = Math.floor((d.getTime() - today.getTime()) / 86_400_000);
    if (days < 0 || days > DIGEST_DAYS) continue;
    const name = safeItemName(c.productName || c.name || 'Item');
    const placement = c.placement || c.category || '—';
    out.push({ name, expiry: c.expiryDate, placement });
  }

  out.sort((a, b) => a.expiry.localeCompare(b.expiry));
  return out;
}

function parseIsoDateUtc(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

function buildDigestHtml(rows: ExpiringRow[], appOrigin: string): string {
  const rowsHtml = rows
    .map(
      r => `<tr>
        <td style="padding:10px 12px;border-bottom:1px solid #eee">${escapeHtml(r.name)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #eee;font-weight:600">${escapeHtml(r.expiry)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #eee;color:#555">${escapeHtml(r.placement)}</td>
      </tr>`,
    )
    .join('');

  return `
    <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:28px 20px;background:#fafafa">
      <h1 style="font-size:22px;font-weight:700;margin:0 0 8px;color:#0a0a0f">Expiring this week</h1>
      <p style="color:#555;margin:0 0 20px;line-height:1.5">
        Your daily Foodie recap — items expiring in the next <strong>7</strong> calendar days (including today).
      </p>
      <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.06)">
        <thead>
          <tr style="background:#f3f0ff;color:#3b2c6d">
            <th style="text-align:left;padding:12px;font-size:13px">Product</th>
            <th style="text-align:left;padding:12px;font-size:13px">Expiry</th>
            <th style="text-align:left;padding:12px;font-size:13px">Location</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p style="margin:24px 0 0">
        <a href="${escapeHtml(appOrigin)}/" style="display:inline-block;padding:12px 22px;background:linear-gradient(135deg,#7c6dfa,#fa6d9a);color:#fff;text-decoration:none;border-radius:10px;font-weight:600">
          Open Foodie
        </a>
      </p>
      <p style="color:#999;font-size:12px;margin:24px 0 0;line-height:1.5">
        Sent around 8:00 in your timezone because you registered for the daily email recap.
        Items come from your last cloud sync.
      </p>
    </div>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
