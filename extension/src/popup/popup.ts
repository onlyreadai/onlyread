import type { ActivitySummary, Message, SiteView, Status } from '../shared/types';
import { initTheme } from '../shared/theme';
import { reloadOnDevBuild } from '../shared/dev-reload';
import { setLockText } from '../shared/lock-text';
reloadOnDevBuild();
import { ACCOUNT_ONLY_SWITCH, GUARD_ALL_ACCOUNT_SWITCH, exclusionLine, popupFooter } from '../shared/status-text';
import { $, activeWebTab, faviconImg, iconImg, identify, installIconFallbacks, lockedBy, send, type SiteIdentity } from './ui';

installIconFallbacks();
void initTheme();
chrome.runtime.connect({ name: 'popup' }); // lets the background log when the popup opens and closes
let host = '';
let identity: SiteIdentity | undefined;

/** Why the last change was refused (the settings lock), kept until the lock lifts. */
let refused = '';
let refusedForPin = false;
/** Why the Pro account was not changed (not signed in, a lapsed subscription, the list at its cap, a conflict), kept
 *  until the next change goes through. Not the lock's refusal, so it is shown whatever the lock's state:
 *  `refused` is cleared by render() whenever no agent works and no PIN holds. */
let accountRefused = '';

/** The popup's own change still on its way, per control origin (the protection switch, the site and
 *  guard-every-site switch, the Guard this site button), with where the person put it while the change is in
 *  flight. Not the background's `waiting` (the Pro account's list): a change made here is on its way to the
 *  background even with an own key, and only this popup can hold it. */
const pending = new Map<string, { checked?: boolean }>();

/** The spinner in place of words for a change on its way (the same `.saving` mark as accountMark). */
function savingMark(): HTMLSpanElement {
  const mark = document.createElement('span');
  mark.className = 'saving';
  mark.setAttribute('role', 'status');
  mark.setAttribute('aria-label', 'Saving');
  mark.setAttribute('title', 'Saving');
  return mark;
}

/** Beside the protection switch: the spinner while that change is on its way (the header is not rebuilt). */
function drawProtectionMark(): void {
  const enforce = $('enforce');
  enforce.querySelector('.saving')?.remove();
  if (pending.has('mode')) enforce.append(savingMark());
}

function render(sites: SiteView[], status: Status, refusedToday = 0): void {
  const agentLock = status.lock?.agent === true;
  const mode = $('mode') as HTMLInputElement;
  // No AI judge: the popup is only the way to set one, as the settings page is (options.html #judge-gate). A fresh
  // install is here with protection on (the default): no switch, no settings button, no footer, one button.
  const noJudge = Boolean(status.judgeMissing);
  document.body.classList.toggle('no-judge', noJudge);
  $('enforce').hidden = noJudge;
  // A protection change on its way keeps the switch where the person put it, disabled, with the spinner
  // beside it; the three-second refresh must not move it back.
  const modePending = pending.get('mode');
  mode.checked = modePending?.checked ?? status.enabled;
  // While an agent works, protection can only go up: an on switch cannot be turned off.
  mode.disabled = modePending ? true : (agentLock && status.enabled) || status.lock?.agentBrowser === true;
  drawProtectionMark();
  if (!agentLock && (!status.lock?.pinSet || status.lock.pinUnlocked)) refused = '';
  renderNotes(status, agentLock, refusedToday);
  const box = $('current');
  if (noJudge) { box.replaceChildren(judgeCard()); return; }
  const site = sites.find((s) => s.current);
  if (!site && !host) { box.innerHTML = '<div class="empty">Open a web page to see whether it is guarded.</div>'; return; }
  box.replaceChildren(site ? knownSiteRow(site, status) : unknownSiteRow(status.lock?.agentBrowser === true));
}

/** The lock's box, the account's refusal and the footer. */
function renderNotes(status: Status, agentLock: boolean, refusedToday = 0): void {
  if (agentLock) renderLock(status.lock?.agentBrowser ? 'This browser belongs to an AI agent. Lowering protection is locked here. Release it from your OnlyRead Pro account page in your own browser.' : 'An AI agent is active in this browser. Lowering protection is locked until it finishes.', false);
  else renderLock(refused, refusedForPin);
  // A refusal of the change just made, else the last change the account refused after it was sent (cloud-sync.ts).
  const accountNote = accountRefused || status.accountRefused || '';
  $('note').hidden = !accountNote;
  $('note-text').textContent = accountNote;
  const foot = popupFooter(status, refusedToday);
  $('foot-left').textContent = foot.text;
  $('foot-left').className = foot.warn ? 'warn' : '';
  // A problem in the footer has the line to itself: reporting a refusal has nothing to do with it.
  $('report').hidden = foot.warn;
}

/** In place of the site card while there is no AI judge: the one thing to do, with the setup window's look
 *  (welcome.css). Fixed text only. */
function judgeCard(): HTMLElement {
  const row = document.createElement('div');
  row.className = 'welcome-kit judge-needed';
  row.innerHTML =
    '<div class="hero"><div class="tile-logo"><img src="assets/icon-128.png" alt=""></div></div>' +
    '<div class="title">Turn on OnlyRead</div>' +
    '<p class="lede">Choose an AI judge, and your agent can read everything but never send, post or delete.</p>' +
    '<button type="button" class="btn primary cta" id="judge-card-set"><svg class="lead" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l1.9 5.6 5.6 1.9-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9z"/><path d="M19 15l.8 2.2 2.2.8-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" opacity=".8"/></svg>Set up AI judge<svg class="arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>' +
    '<p class="small">Free to start: 1,000 requests with OnlyRead Pro</p>';
  row.querySelector('#judge-card-set')!.addEventListener('click', openJudge);
  return row;
}

function renderLock(text: string, settingsLink: boolean): void {
  $('lock').hidden = !text;
  setLockText($('lock-text'), text);
  $('lock-settings').hidden = !settingsLink;
}

/** Send a change; a refusal by the settings lock is shown, and so is a refusal from the Pro account (not signed in, a
 *  list at its cap), each in its own place; anything else is rethrown. The control the change came from is held
 *  where the person put it (disabled, spinner beside it) until the change settles, whether it went through or
 *  was refused. */
async function change(msg: Message, origin: string, checked?: boolean): Promise<void> {
  pending.set(origin, checked === undefined ? {} : { checked });
  try {
    const r = await send<unknown>(msg);
    const notChanged = r && typeof r === 'object' && !Array.isArray(r) && (r as { ok?: unknown }).ok === false;
    accountRefused = notChanged ? String((r as { error?: unknown }).error ?? 'Not changed.') : '';
  } catch (err) {
    const locked = lockedBy(err);
    if (!locked) throw err;
    refused = locked.reason === 'pin' ? `${locked.text} The PIN is entered in` : locked.text;
    refusedForPin = locked.reason === 'pin';
  } finally {
    pending.delete(origin);
    await refresh();
  }
}

/** Pro mode (a Pro judge, signed in, the account's lists in force): the switch changes the account's lists. */
const proMode = (st: Status) => st.cloud?.provider === 'cloud' && Boolean(st.cloud.signedIn) && Boolean(st.managed);

/** Beside a site the account guards: in Pro mode nothing once saved there, a small spinner while a change is on its
 *  way; with an own key, where it is changed (the account page). */
function accountMark(site: SiteView, pro: boolean): string {
  if (!pro) return `<span class="sub scope-note">${ACCOUNT_ONLY_SWITCH}</span>`;
  return site.waiting ? '<span class="saving" role="status" aria-label="Saving to your account" title="Saving to your account"></span>' : '';
}

/** Under a guard-every-site switch that is fixed: why (SiteView.guardAll). */
function guardAllNote(site: SiteView, pro: boolean): string {
  const all = site.guardAll;
  // In Pro mode the popup changes the account's sites: a fixed switch there has another reason, said below.
  if (site.account && !pro) return ACCOUNT_ONLY_SWITCH;
  if (all?.with) return `Guarded with ${all.with}`;
  if (all?.shares) return `Shares its address with ${all.shares}`;
  if (all?.shared) return 'Shared address: allow it in settings';
  return GUARD_ALL_ACCOUNT_SWITCH;
}

/** What the row's switch shows: where the person put it while a change is on its way — the person's choice, disabled,
 *  with the spinner beside it — or the stored state (the stored-enabled value, whether it is fixed here, and the
 *  account's mark). */
function switchState(site: SiteView, pro: boolean, status: Status): { all: SiteView['guardAll']; on: boolean; locked: boolean; note: string; held: boolean } {
  const all = site.guardAll;
  const sitePending = pending.get(`site:${site.id}`);
  const on = sitePending?.checked ?? (all ? all.on : site.enabled);
  const locked = sitePending
    ? true
    : (all ? all.fixed === true : site.account && !pro) || (on && status.lock?.agent) || status.lock?.agentBrowser === true;
  const note = sitePending
    ? ''
    : all?.fixed
      ? '<span class="sub scope-note"></span>'
      : !all && site.account && site.enabled
        ? accountMark(site, pro)
        : '';
  return { all, on, locked, note, held: sitePending !== undefined };
}

/** The current page belongs to a site OnlyRead knows (verified or added): its switch. In Pro mode it changes the
 *  account's lists (saved there, said under it); with an own key, a site the Pro account guards is changed only on the
 *  account page: its switch is fixed here, with a line saying where. */
function knownSiteRow(site: SiteView, status: Status): HTMLElement {
  const row = document.createElement('div');
  row.className = 'site';
  const pro = proMode(status);
  const { all, on, locked, note, held } = switchState(site, pro, status);
  row.innerHTML =
    '<div class="logo"></div>' +
    `<div class="meta"><div class="name"><span class="n"></span></div><div class="sub"></div>` +
    `<div class="actions"><label class="switch"><input type="checkbox" ${on ? 'checked' : ''} ${locked ? 'disabled' : ''}><span></span></label><span class="sub">${on ? 'On' : 'Off'}</span>${note}</div></div>`;
  row.querySelector('.logo')!.append(iconImg(site));
  if (held) row.querySelector('.actions')!.append(savingMark());
  // A site name goes in as text, never markup.
  const why = row.querySelector('.scope-note');
  if (why && all?.fixed) why.textContent = guardAllNote(site, pro);
  (row.querySelector('.n') as HTMLElement).textContent = site.name;
  // The site's own domains, not their subdomains (x.com, not api.x.com and upload.x.com beside it).
  const mains = site.domains.filter((d) => !site.domains.some((o) => o !== d && d.endsWith(`.${o}`)));
  showDomains(row.querySelector('.sub') as HTMLElement, mains);
  // A significant part of the site OnlyRead does not guard (the profile's outOfScope) stays in view, as on the settings page.
  const excl = exclusionLine(site.outOfScope);
  if (excl) row.querySelector('.meta > .sub')!.after(Object.assign(document.createElement('div'), { className: 'excl', textContent: excl }));
  const input = row.querySelector('input')!;
  const nameSwitch = () => input.setAttribute('aria-label', input.checked ? `${site.name}: guarded` : `Guard ${site.name}`);
  nameSwitch();
  input.addEventListener('change', () => {
    const checked = input.checked;
    nameSwitch();
    input.disabled = true; // hold the switch where the person put it while the change is on its way
    row.querySelector('.actions')!.append(savingMark());
    void change(all ? { type: 'site:guard-all', id: site.id, on: checked, host } : { type: 'site:set', id: site.id, enabled: checked, host }, `site:${site.id}`, checked);
  });
  return row;
}

/** Two domains at most by name, then a count of the rest (`a.example, b.example and 3 more`); hovering shows every one.
 *  A shortened list wraps rather than being cut, so long names never hide the count. */
function showDomains(el: HTMLElement, domains: string[]): void {
  el.classList.toggle('wrap', domains.length > 2);
  el.textContent = domains.length > 2 ? `${domains.slice(0, 2).join(', ')} and ${domains.length - 2} more` : domains.join(', ');
  if (domains.length > 2) el.title = domains.join(', ');
}

/** A page on a site OnlyRead does not know yet: offer to guard it (by the AI judge) in this browser. Putting a site on the
 *  Pro account's list is done from the account page, not here. */
function unknownSiteRow(managed = false): HTMLElement {
  const row = document.createElement('div');
  row.className = 'site';
  const addPending = pending.get(`add:${host}`);
  row.innerHTML =
    '<div class="logo"></div>' +
    `<div class="meta"><div class="name"><span class="n"></span></div><div class="sub"></div><div class="state off">Not guarded</div>` +
    (managed
      ? '<div class="actions"><span class="sub">Managed from your OnlyRead Pro account page</span></div></div>'
      : `<div class="actions"><button id="guard" class="btn primary"${addPending ? ' disabled' : ''}>Guard this site</button><span class="sub">writes refused by the AI judge</span></div></div>`);
  row.querySelector('.logo')!.append(faviconImg(host, identity?.iconUrl));
  (row.querySelector('.n') as HTMLElement).textContent = identity?.name ?? host;
  (row.querySelector('.meta > .sub') as HTMLElement).textContent = host;
  if (addPending) row.querySelector('.actions')!.append(savingMark());
  row.querySelector('#guard')?.addEventListener('click', async () => {
    const button = row.querySelector<HTMLButtonElement>('#guard')!;
    button.disabled = true; // hold the button where the person put it while the change is on its way
    row.querySelector('.actions')!.append(savingMark());
    await change({ type: 'site:add', host, name: identity?.name, iconUrl: identity?.iconUrl }, `add:${host}`);
  });
  return row;
}

async function refresh(): Promise<void> {
  const active = await activeWebTab();
  host = active?.host ?? '';
  const [sites, status, activity] = await Promise.all([
    send<SiteView[]>({ type: 'sites:list', host }),
    send<Status>({ type: 'status:get' }),
    send<ActivitySummary>({ type: 'activity:get', limit: 1 }).catch(() => undefined),
  ]);
  if (active && !sites.some((s) => s.current)) identity = await identify(active.tab, host); else identity = undefined;
  render(sites, status, activity?.today?.refused);
}

// Settings: the Pro account page in Pro mode, this browser's own page otherwise (background messages.ts openSettings).
const openSettings = (section: 'overview' | 'security') => { void send({ type: 'settings:open', section }).finally(() => window.close()); };
$('options').addEventListener('click', () => openSettings('overview'));
$('mode').addEventListener('change', (ev) => {
  const input = ev.target as HTMLInputElement;
  const checked = input.checked;
  input.disabled = true; // hold the switch where the person put it while the change is on its way
  void change({ type: 'guard:set', enabled: checked }, 'mode', checked);
  drawProtectionMark();
});
$('lock-settings').addEventListener('click', () => openSettings('security'));
/** The settings page, which with no AI judge is only the way to set one. */
function openJudge(): void { void chrome.tabs.create({ url: chrome.runtime.getURL('options.html') }); window.close(); }
$('report').addEventListener('click', () => { void chrome.tabs.create({ url: chrome.runtime.getURL('options.html#report') }); window.close(); });
void refresh();
setInterval(() => void refresh(), 3000);
