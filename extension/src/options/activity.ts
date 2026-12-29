// The Activity section on the settings page: the recent refusals, newest first, with paging and the per-page choice
// kept in this browser. Reads are not listed. Nothing here knows about the rest of the settings page.
import type { ActivityItem, ActivitySummary, SiteView } from '../shared/types';
import { $, faviconImg, iconImg } from '../popup/ui';
import { relativeTime } from '../shared/refusals';
import { MEGAPHONE, openReport } from './report';

/** The activity list's page sizes, and where the chosen one is kept in this browser. */
export const ACTIVITY_SIZES = [5, 10, 25, 50];
export const SIZE_KEY = 'onlyread.activityPageSize';

/** Read the saved page size, falling back to the smallest size when missing, invalid or unreadable. */
export function readPageSize(storage?: Pick<Storage, 'getItem'>): number {
  const fallback = ACTIVITY_SIZES[0]!;
  try {
    const store = storage ?? globalThis.localStorage;
    const n = Number(store.getItem(SIZE_KEY));
    return ACTIVITY_SIZES.includes(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

/** The pager's range label ("1–5 of 37"), empty when there are no refusals. */
export function activityRangeLabel(a: Pick<ActivitySummary, 'offset' | 'total' | 'recent'>): string {
  return a.total ? `${a.offset + 1}–${a.offset + a.recent.length} of ${a.total}` : '';
}

function textEl(tag: string, cls: string, text: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
}

/** A refusal's time: relative on screen, the exact date and time on hover. */
function whenAgo(ts: number, now: number): HTMLElement {
  const t = textEl('time', 'when-ago', relativeTime(ts, now));
  t.setAttribute('datetime', new Date(ts).toISOString());
  t.title = new Date(ts).toLocaleString();
  return t;
}

export function activityRow(
  a: ActivityItem,
  now: number,
  siteIcons: ReadonlyMap<string, string> = new Map(),
  onReport: (key: string) => void = (key) => void openReport(key),
): HTMLElement {
  const row = textEl('div', a.socket ? 'row socket' : 'row', '');
  row.title = a.code; // the internal codes, for whoever wants them
  const logo = textEl('div', 'logo', '');
  logo.append(a.siteId ? iconImg({ id: a.siteId, builtin: a.builtin, domains: [a.host], iconUrl: a.iconUrl ?? siteIcons.get(a.siteId) }) : faviconImg(a.host));
  const meta = textEl('div', 'meta', '');
  const name = textEl('div', 'name', a.what);
  if (a.count && a.count > 1) name.append(' ', textEl('span', 'times', `×${a.count}`));
  // A site's live connections kept closed: one quiet row, said for what it is, with nothing to report.
  if (a.socket) {
    meta.append(name, textEl('div', 'line', 'Not a write: OnlyRead can’t see inside them, so they stay closed'));
    row.append(logo, meta, whenAgo(a.ts, now));
    return row;
  }
  meta.append(name, textEl('div', 'line', `Refused on ${a.siteName}`));
  // Refused by mistake: report it (options/report.ts).
  const report = document.createElement('button');
  report.type = 'button';
  report.className = 'report-btn';
  report.title = 'Report a mistake';
  report.setAttribute('aria-label', `Report a mistake: ${a.what} on ${a.siteName}`);
  report.innerHTML = MEGAPHONE;
  report.addEventListener('click', () => onReport(a.key));
  row.append(logo, meta, whenAgo(a.ts, now), report);
  return row;
}

/** No refusal yet: what one looks like, on a loop: an agent's cursor clicks Send, and OnlyRead refuses it (CSS; still,
 *  the refusal shown, with reduced motion). Fixed markup. */
export function activityEmpty(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'activity-empty';
  box.innerHTML =
    '<div class="refuse-demo" aria-hidden="true">' +
    '<span class="rd-send">Send<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>' +
    '<span class="rd-lock"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></span></span>' +
    '<span class="rd-chip">Refused</span>' +
    '<span class="rd-cursor"><svg width="15" height="17" viewBox="0 0 18 20"><path d="M1 1v15l4.2-3.9 2.8 6.4 2.9-1.3-2.8-6.3H14z" fill="#fff" stroke="#1d1320" stroke-width="1.5" stroke-linejoin="round"/></svg></span></div>' +
    '<div class="words"><b>Nothing refused yet</b><span>When OnlyRead stops a write, it shows up here.</span></div>';
  return box;
}

export interface ActivityController {
  query(): { limit: number; offset: number };
  isCurrent(asked: { limit: number; offset: number }): boolean;
  setSiteIcons(sites: SiteView[]): void;
  render(a: ActivitySummary | undefined): void;
}

/** Wire the Activity section's pager controls and return the handle the settings page refreshes through. */
export function mountActivity(onChange: () => void): ActivityController {
  let activityLimit = readPageSize();
  let activityOffset = 0;
  /** Each site's icon, from the last Sites list, for activity entries that carry none. */
  let siteIcons = new Map<string, string>();
  let lastActivity = '';

  /** "1–5 of 37", the per-page choice and Newest/Previous/Next; hidden while one page holds every refusal. */
  function renderPager(a: ActivitySummary): void {
    // The page asked for was past the end (refusals aged out): stay on the last one the service gave.
    if (a.offset < activityOffset) activityOffset = a.offset;
    const total = a.total;
    $('activity-foot').hidden = total <= ACTIVITY_SIZES[0]!;
    $('activity-range').textContent = activityRangeLabel(a);
    $<HTMLSelectElement>('activity-size').value = String(activityLimit);
    $<HTMLButtonElement>('activity-newest').disabled = a.offset === 0;
    $<HTMLButtonElement>('activity-prev').disabled = a.offset === 0;
    $<HTMLButtonElement>('activity-next').disabled = !a.more;
  }

  $('activity-newest').addEventListener('click', () => { activityOffset = 0; onChange(); });
  $('activity-prev').addEventListener('click', () => { activityOffset = Math.max(0, activityOffset - activityLimit); onChange(); });
  $('activity-next').addEventListener('click', () => { activityOffset += activityLimit; onChange(); });
  $('activity-size').addEventListener('change', (ev) => {
    activityLimit = Number((ev.target as HTMLSelectElement).value) || 5;
    activityOffset = 0;
    try { localStorage.setItem(SIZE_KEY, String(activityLimit)); } catch { /* not kept */ }
    onChange();
  });

  return {
    query: () => ({ limit: activityLimit, offset: activityOffset }),
    isCurrent: (asked) => asked.limit === activityLimit && asked.offset === activityOffset,
    setSiteIcons: (sites) => {
      siteIcons = new Map(sites.filter((s) => s.iconUrl).map((s) => [s.id, s.iconUrl!]));
    },
    render: (a) => {
      if (!a) return;
      const sig = JSON.stringify([a.recent, a.more, a.total, a.offset, Math.floor(Date.now() / 30_000)]);
      if (sig === lastActivity) return;
      lastActivity = sig;
      const now = Date.now();
      $('activity-list').replaceChildren(...(a.recent.length ? a.recent.map((r) => activityRow(r, now, siteIcons)) : [activityEmpty()]));
      renderPager(a);
    },
  };
}
