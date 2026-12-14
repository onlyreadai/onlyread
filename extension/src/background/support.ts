// Support reports: the person picks refusals from the activity log on the settings page and sends them, with a note,
// to OnlyRead support (POST /v1/support). Nothing is sent without that click, and what is sent is what the page shows:
// the log's entries with their addresses masked here (secret-named query values, token-like runs) and their body
// previews as the log keeps them (already redacted when recorded, at most 2 KB), a body of bytes named as one instead
// (BINARY_PREVIEW). Pure: the log, the sites and the settings in.
import type { AuditEntry, Policy, SiteView, SupportItem, SupportList, SupportPreview, SupportReport, SupportRequest } from '../shared/types';
import { operationName, stoppedBy } from '../shared/refusals';
import { entryKey, isRefusal } from './activity';
import { binaryBody, isTargetHost } from './decision';
import { SECRET_KEY, redactTokens } from './fingerprint';
import { guardedSiteIds } from './sites';

/** The most refusals the list offers, and one report carries. */
export const SUPPORT_MAX = 50;
const NOTE_MAX = 2000;
const EMAIL_MAX = 200;
const PREVIEW_MAX = 2048;
/** What a report carries in place of a body of bytes (gzip, an encrypted protocol): nothing anyone could read, and
 *  text the service can store (Postgres refuses the NUL such a body holds). */
export const BINARY_PREVIEW = '[binary body, not shown]';
/** Half an emoji: a surrogate without its pair, as cutting a string to a length can leave one. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text cut to `max` that the service can store: Postgres refuses NUL and half an emoji, so each becomes U+FFFD. */
function storable(text: string, max: number): string {
  return text.slice(0, max).replaceAll('\0', '\uFFFD').replace(LONE_SURROGATE, '\uFFFD');
}

/** A body preview as a report carries it: a body of bytes named as one, else the log's text made storable. */
function reportPreview(preview: string): string {
  return binaryBody(preview) ? BINARY_PREVIEW : storable(preview, PREVIEW_MAX);
}

/** The address with secret-named query values replaced, and token-like runs (ids that work as keys) masked in each
 *  path segment and query value; the host stays. */
export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    u.pathname = u.pathname.split('/').map((seg) => redactTokens(seg)).join('/');
    for (const k of [...new Set(u.searchParams.keys())]) {
      const values = u.searchParams.getAll(k).map((v) => (SECRET_KEY.test(k) ? '[redacted]' : redactTokens(v)));
      u.searchParams.delete(k);
      for (const v of values) u.searchParams.append(k, v);
    }
    return u.toString();
  } catch { return redactTokens(url); }
}

/** One log entry as a report carries it. */
export function supportRequest(e: AuditEntry): SupportRequest {
  const r: SupportRequest = { ts: e.ts, method: e.method, url: maskUrl(e.url), verdict: e.verdict, source: e.source, reason: e.reason };
  if (typeof e.pWrite === 'number') r.pWrite = e.pWrite;
  if (e.judgeModel) r.judgeModel = e.judgeModel;
  if (e.judgeReason) r.judgeReason = storable(e.judgeReason, 300);
  if (e.fingerprint) r.fingerprint = storable(redactTokens(e.fingerprint), Infinity);
  if (e.contentType) r.contentType = e.contentType;
  if (e.bodyShape) r.bodyShape = storable(e.bodyShape, Infinity); // a body's own keys, and those can hold NUL
  if (e.bodyPreview) r.bodyPreview = reportPreview(e.bodyPreview);
  // What was clicked, the three actions nearest the request (the list is newest first): the element and its visible
  // name, not the addresses or field names the action also notes.
  if (e.lastUiActions?.length) r.lastUiActions = e.lastUiActions.slice(0, 3).map((a) => ({ type: a.type, tag: a.tag, ...(a.role ? { role: a.role } : {}), ...(a.name ? { name: storable(a.name, 80) } : {}) }));
  return r;
}


function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ''; }
}

/** This extension's settings that bear on a refusal. */
export function supportContext(p: Policy, version: string, dev: boolean, userAgent: string): SupportList['context'] {
  return {
    extension: {
      version, build: dev ? 'development' : 'release', mode: p.mode, attachWhen: p.attachWhen,
      judge: p.judge.provider, readTracking: Boolean(p.allowReadTracking), sites: guardedSiteIds(p),
    },
    userAgent: storable(userAgent, 300),
  };
}

/** How close to a refusal the others of its burst are: one click's refused request, the app's retries of it and the
 *  beacons after it come within a second or two of each other. */
export const BURST_MS = 10_000;

/** Refusals as a report would carry them: those named by `keys` (at any age), or the most recent ones, newest first.
 *  `entries` is the log newest first. */
export function supportItems(entries: AuditEntry[], sites: SiteView[], keys?: string[]): SupportItem[] {
  const refusals = entries.filter(isRefusal);
  const keyOf = stableKeys(refusals);
  const picked = keys ? new Set(keys) : undefined;
  return items(picked ? refusals.filter((e) => picked.has(keyOf.get(e)!)) : refusals.slice(0, SUPPORT_MAX), sites, keyOf);
}

/** A refusal and the rest of its burst, for the report dialog: the one named by `key` (else the newest), then the other
 *  refusals of the same tab within BURST_MS of it, newest first, at most SUPPORT_MAX in all. */
export function supportBurst(entries: AuditEntry[], sites: SiteView[], key?: string): SupportItem[] {
  const refusals = entries.filter(isRefusal);
  const keyOf = stableKeys(refusals);
  // An Activity row names its entry by the plain entry key; the dialog's own keys are the stable ones below.
  const target = key ? refusals.find((e) => keyOf.get(e) === key) ?? refusals.find((e) => entryKey(e) === key) : refusals[0];
  if (!target) return [];
  const rest = refusals.filter((e) => e !== target && e.tabId === target.tabId && Math.abs(e.ts - target.ts) <= BURST_MS);
  return items([target, ...rest].slice(0, SUPPORT_MAX), sites, keyOf);
}

/** Each refusal's own key, stable while the dialog is open: entries logged before socket refusals carried an id
 *  can share an entry key (same host, same millisecond), and numbering them by their place in the log would
 *  renumber the previewed ones when a new refusal lands at the head of the log before Send, so Send could carry
 *  an entry the person never ticked. Instead the key carries a hash of what the report would send for the entry
 *  (and its tab), which no log change alters; entries identical even in that are numbered from the oldest, so a
 *  new one takes the next number and the previewed keys keep naming the same entries. */
function stableKeys(refusals: AuditEntry[]): Map<AuditEntry, string> {
  const seen = new Map<string, number>();
  const keyOf = new Map<AuditEntry, string>();
  for (const e of [...refusals].reverse()) { // oldest first, so numbering survives new entries at the head
    const base = `${entryKey(e)}#${contentHash(e)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    keyOf.set(e, `${base}.${n}`);
  }
  return keyOf;
}

/** A short hash of what a report carries for the entry, and its tab: two entries the dialog must tell apart
 *  differ here, and one entry's hash never changes. */
function contentHash(e: AuditEntry): string {
  const text = JSON.stringify([e.tabId, supportRequest(e)]);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return ((a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0'));
}

/** The refusals as items, each under its stable key. */
function items(entries: AuditEntry[], sites: SiteView[], keyOf: Map<AuditEntry, string>): SupportItem[] {
  return entries.map((e) => item(e, sites, keyOf.get(e)!));
}

/** One refusal as the dialog shows it and a report carries it. */
function item(e: AuditEntry, sites: SiteView[], key: string): SupportItem {
  const host = hostOf(e.url);
  const siteName = sites.find((s) => isTargetHost(host, s.domains))?.name ?? (host.replace(/^www\./, '') || 'a site');
  return { key, siteName, what: operationName(e.bodyShape) ?? `A change on ${siteName}`, by: stoppedBy(e).text, request: supportRequest(e) };
}

/** An email the person typed, when it looks like one. */
export function cleanEmail(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : undefined;
}

/** A value as JSON with object keys sorted, so two report entries compare by their exact content alone. */
function exactJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(exactJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${exactJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** The report for the refusals picked by key, or why there is none. `previewed` is the snapshot of the picked
 *  entries as the dialog showed them; the report is built from the log as it now stands, so it goes out only
 *  when every picked entry still resolves and its exact report content matches the snapshot. */
export function buildReport(items: SupportItem[], keys: string[], previewed: SupportPreview[], context: SupportList['context'], note?: string, email?: string): SupportReport | { error: string } {
  const picked = new Set(keys);
  const snapshot = new Map(previewed.map((p) => [p.key, p.request]));
  // A picked key the log no longer resolves, one without a previewed snapshot (or with two), or one whose
  // rebuilt content differs from the snapshot — the key's hash alone cannot promise it is the entry the person
  // saw — is a stale selection: refuse rather than send a subset of what was previewed (or, worse, whatever
  // now sits in its place), and let the person refresh the list.
  const stale = snapshot.size !== previewed.length || previewed.some((p) => !picked.has(p.key))
    || keys.some((k) => {
      const item = items.find((i) => i.key === k);
      return !item || !snapshot.has(k) || exactJson(item.request) !== exactJson(snapshot.get(k));
    });
  if (stale) return { error: 'The activity log changed since this list was shown. Close and reopen the report to refresh it.' };
  const requests = items.filter((i) => picked.has(i.key)).map((i) => i.request);
  if (!requests.length) return { error: 'Pick at least one refused request.' };
  const n = typeof note === 'string' ? storable(note.trim(), NOTE_MAX) : '';
  const e = cleanEmail(email);
  if (email?.trim() && !e) return { error: 'That email address does not look right.' };
  return { ...(n ? { note: n } : {}), ...(e ? { email: e } : {}), ...context, requests };
}
