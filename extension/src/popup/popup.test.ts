// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivitySummary, Message, SiteView, Status } from '../shared/types';

// The popup as it runs: its own markup (popup.html) in a simulated document, over a fake chrome whose background
// answers `sites:list`, `status:get` and `activity:get` from `answers` and every change with `answers.reply`, recording
// what was sent; like content/actions.test.ts for the content script. The popup refreshes on its own every three
// seconds, which the fake clock advances. Covers the popup's row rendering, the scope of "Guard this site", the
// account-only switch, a refusal from the Pro account with no lock held, and the footer's daily refusal count.
const sent: Message[] = [];
const activity = (refused = 0): ActivitySummary => ({ today: { refused, judged: 0, seen: 0 }, recent: [], more: false, total: 0, offset: 0 });
const answers: { sites: SiteView[]; status: Status; activity: ActivitySummary | Error; reply: unknown } = {
  sites: [], status: status(), activity: activity(0), reply: [],
};

function status(over: Partial<Status> = {}): Status {
  return {
    version: '0', extensionId: 'id', mode: 'enforce', dynamicRules: 0, targetDomains: [], sites: [], attachedTabs: 0, inFlight: 0, observations: 0, cacheSize: 0,
    judge: 'cloud', failClosed: true, blockResponse: 'fail', enabled: true, attachWhen: 'agent-session', agentSession: false, attachmentActive: false, devBuild: true,
    cloud: { provider: 'cloud', serviceUrl: 'http://localhost:4173/cloud', signedIn: true }, lock: { agent: false, pinSet: false, pinUnlocked: false }, ...over,
  };
}
const view = (over: Partial<SiteView> = {}): SiteView => ({
  id: 'app.example.com', name: 'App', domains: ['app.example.com'], enabled: true, builtin: false, verified: false, current: true, cacheSize: 0, local: true, account: false, ...over,
});

beforeAll(async () => {
  vi.useFakeTimers();
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'popup.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[^>]*><\/script>/, '');
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'onlyread',
      connect: () => ({}),
      openOptionsPage: () => {},
      getURL: (p: string) => `chrome-extension://id${p}`,
      sendMessage: async (msg: Message) => {
        if (msg.type === 'sites:list') return answers.sites;
        if (msg.type === 'status:get') return answers.status;
        if (msg.type === 'activity:get') {
          if (answers.activity instanceof Error) throw answers.activity;
          return answers.activity;
        }
        sent.push(msg);
        return answers.reply;
      },
    },
    tabs: {
      query: async () => [{ id: 1, active: true, url: 'https://app.example.com/inbox', title: 'Inbox' }],
      sendMessage: async () => ({ title: 'Inbox', siteName: 'App' }),
    },
    storage: { local: { get: async () => ({}) }, onChanged: { addListener: () => {} } },
  });
  await import('./popup');
});
afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** The popup's next refresh (its three-second tick), rendered. */
async function refreshed(): Promise<void> {
  await vi.advanceTimersByTimeAsync(3000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
const row = () => document.querySelector('#current .site') as HTMLElement;
const click = (sel: string) => { row().querySelector<HTMLElement>(sel)!.click(); };
const flip = (checked: boolean) => {
  const input = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  input.checked = checked;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};
const subs = () => [...row().querySelectorAll('.actions .sub')].map((e) => e.textContent);
const modeInput = () => document.getElementById('mode') as HTMLInputElement;
/** A reply held open: `resolve`/`reject` settle the send whenever the test lets it. */
const deferred = () => {
  let resolve!: (v: unknown) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

beforeEach(async () => {
  sent.length = 0;
  answers.reply = [];
  answers.status = status();
  answers.activity = activity(0);
});

describe('"Guard this site" on a page OnlyRead does not know', () => {
  it('guards it in this browser, with no choice of scope, signed in to Pro or not', async () => {
    for (const signedIn of [false, true]) {
      answers.sites = [];
      answers.status = status({ cloud: { provider: 'cloud', serviceUrl: '', signedIn } });
      await refreshed();
      expect(row().querySelector('select')).toBeNull();
      click('#guard');
      await refreshed();
      expect(sent.at(-1)).toEqual({ type: 'site:add', host: 'app.example.com', name: 'App', iconUrl: undefined });
    }
  });

  // The account's refusal is kept apart from the lock's, which render() clears whenever no agent works and no PIN
  // holds.
  it('shows why the Pro account was not changed, with no lock held and under the lock alike, until a change goes through', async () => {
    answers.sites = [view({ local: false, account: true })];
    await refreshed();
    answers.reply = { ok: false, error: 'Sign in to OnlyRead Pro to change your account\'s sites.' };
    flip(false);
    await refreshed();
    const note = document.getElementById('note')!;
    expect(note.hidden).toBe(false);
    expect(document.getElementById('note-text')!.textContent).toBe('Sign in to OnlyRead Pro to change your account\'s sites.');
    expect(document.getElementById('lock')!.hidden).toBe(true);
    // It stays over the popup's own refreshes, and beside the lock's sentence when an agent starts.
    await refreshed();
    expect(note.hidden).toBe(false);
    answers.status = status({ lock: { agent: true, pinSet: false, pinUnlocked: false } });
    await refreshed();
    expect(note.hidden).toBe(false);
    expect(document.getElementById('lock')!.hidden).toBe(false);
    expect(document.getElementById('lock-text')!.textContent).toMatch(/^An AI agent is active/);
    // A change that goes through clears it.
    answers.status = status();
    answers.reply = [view({ enabled: false, local: false, account: false })];
    flip(false);
    await refreshed();
    expect(note.hidden).toBe(true);
    expect(document.getElementById('note-text')!.textContent).toBe('');
  });
});

describe('a site OnlyRead knows', () => {
  // The account's sites change only on the account page: here the switch is fixed, with a line saying where.
  it('a row the Pro account guards is fixed here and says where it is managed; a row this browser guards alone changes this browser', async () => {
    for (const local of [false, true]) {
      answers.sites = [view({ local, account: true })];
      await refreshed();
      expect(row().querySelector('.state')).toBeNull(); // no state line: the switch says it
      expect(subs()).toEqual(['On', 'Managed on your Pro account page']);
      const toggle = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(toggle.disabled).toBe(true);
      expect(toggle.getAttribute('aria-label')).toBe('App: guarded');
    }
    answers.sites = [view({ local: true, account: false })];
    await refreshed();
    expect(subs()).toEqual(['On']);
    flip(false);
    await refreshed();
    expect(sent.at(-1)).toEqual({ type: 'site:set', id: 'app.example.com', enabled: false, host: 'app.example.com' });
    // Switched off (nowhere guarded), the account line is not shown either.
    answers.sites = [view({ enabled: false, local: false, account: false })];
    await refreshed();
    expect(subs()).toEqual(['Off']);
  });

  // Every site guarded: the switch says whether the site is guarded, and allows it or guards it again.
  it('while every site is guarded, the switch allows the site or guards it again, and is fixed where the account holds it', async () => {
    const input = () => row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    answers.sites = [view({ enabled: false, local: false, account: false, guardAll: { on: true } })];
    await refreshed();
    expect(subs()).toEqual(['On']);
    expect([input().checked, input().disabled]).toEqual([true, false]);
    expect(input().getAttribute('aria-label')).toBe('App: guarded');
    flip(false);
    await refreshed();
    expect(sent.at(-1)).toEqual({ type: 'site:guard-all', id: 'app.example.com', on: false, host: 'app.example.com' });
    answers.sites = [view({ enabled: false, local: false, account: false, guardAll: { on: false } })];
    await refreshed();
    expect(subs()).toEqual(['Off']);
    expect(input().getAttribute('aria-label')).toBe('Guard App');
    flip(true);
    await refreshed();
    expect(sent.at(-1)).toEqual({ type: 'site:guard-all', id: 'app.example.com', on: true, host: 'app.example.com' });
    // Held by the account: fixed, saying where.
    answers.sites = [view({ enabled: false, local: false, account: false, guardAll: { on: true, fixed: true } })];
    await refreshed();
    expect(subs()).toEqual(['On', 'Every site is guarded by your Pro account']);
    expect(input().disabled).toBe(true);
    answers.sites = [view({ local: false, account: true, guardAll: { on: true, fixed: true } })];
    await refreshed();
    expect(subs()).toEqual(['On', 'Managed on your Pro account page']);
    answers.sites = [view({ enabled: false, local: false, account: false, guardAll: { on: true, fixed: true, with: 'Gmail' } })];
    await refreshed();
    expect(subs()).toEqual(['On', 'Guarded with Gmail']);
    answers.sites = [view({ enabled: false, local: true, account: false, guardAll: { on: true, fixed: true, shares: 'Gmail' } })];
    await refreshed();
    expect(subs()).toEqual(['On', 'Shares its address with Gmail']);
    answers.sites = [view({ enabled: false, local: false, account: false, guardAll: { on: true, fixed: true, shared: true } })];
    await refreshed();
    expect(subs()).toEqual(['On', 'Shared address: allow it in settings']);
    // Pro mode: an account site fixed for another reason says that reason, not the account page.
    answers.status = status({ managed: { version: 3, at: 1 } });
    answers.sites = [view({ enabled: true, local: false, account: true, guardAll: { on: true, fixed: true, with: 'Gmail' } })];
    await refreshed();
    expect(subs()).toEqual(['On', 'Guarded with Gmail']);
  });

  // Pro mode (a Pro judge, signed in, the account's lists in force): the switch changes the account's lists.
  it('in Pro mode a site on the account switches here, with a spinner while its change is on its way and no words', async () => {
    answers.status = status({ managed: { version: 3, at: 1 } });
    answers.sites = [view({ local: false, account: true, scopes: ['account'] })];
    await refreshed();
    expect(row().querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(false);
    expect(subs()).toEqual(['On']);
    expect(row().querySelector('.saving')).toBeNull();
    flip(false);
    await refreshed();
    expect(sent.at(-1)).toEqual({ type: 'site:set', id: 'app.example.com', enabled: false, host: 'app.example.com' });
    answers.sites = [view({ local: false, account: true, scopes: ['account'], waiting: true })];
    await refreshed();
    expect(subs()).toEqual(['On']);
    expect(row().querySelector('.saving')?.getAttribute('aria-label')).toBe('Saving to your account');
    // A change the account refused after it was sent is said until a later one is taken.
    answers.status = status({ managed: { version: 3, at: 1 }, accountRefused: 'Your Pro account did not take App: its list is full. It is not guarded.' });
    await refreshed();
    expect(document.getElementById('note')!.hidden).toBe(false);
    expect(document.getElementById('note-text')!.textContent).toMatch(/its list is full/);
  });

  // No AI judge: nothing can be guarded, so the popup is only the way to set one: no site switch, no protection switch,
  // no settings button, no footer. A fresh install is here with protection on, the default.
  for (const enabled of [false, true]) it(`with no AI judge (protection ${enabled ? 'on' : 'off'}), the popup only asks to set one`, async () => {
    answers.sites = [view({ local: true, account: false })];
    answers.status = status({ judgeMissing: true, enabled });
    await refreshed();
    const card = document.querySelector('#current .judge-needed')!;
    expect(card.querySelector('input[type="checkbox"]')).toBeNull();
    expect(card.querySelector('#judge-card-set')?.textContent).toBe('Set up AI judge');
    expect(document.getElementById('enforce')!.hidden).toBe(true);
    expect(document.body.classList.contains('no-judge')).toBe(true);
    expect(document.getElementById('set-judge')).toBeNull();
  });

  it('while an agent works, an on switch is disabled and the lock box says why', async () => {
    answers.sites = [view({ local: false, account: true })];
    answers.status = status({ lock: { agent: true, pinSet: false, pinUnlocked: false } });
    await refreshed();
    expect(row().querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect(document.getElementById('lock')!.hidden).toBe(false);
  });
});

describe('a site\'s domains under its name', () => {
  const domains = () => row().querySelector('.meta > .sub') as HTMLElement;
  it('names one or two domains in full, with no count and no title', async () => {
    answers.sites = [view({ domains: ['app.example.com'] })];
    await refreshed();
    expect(domains().textContent).toBe('app.example.com');
    expect(domains().title).toBe('');
    answers.sites = [view({ domains: ['app.example.com', 'app.example.org'] })];
    await refreshed();
    expect(domains().textContent).toBe('app.example.com, app.example.org');
    expect(domains().title).toBe('');
    expect(domains().classList.contains('wrap')).toBe(false);
  });

  it('shortens a long list to the first two and a count, with every domain in the title, leaving subdomains out', async () => {
    answers.sites = [view({ domains: ['app.example.com', 'api.app.example.com', 'b.example', 'c.example', 'upload.c.example', 'd.example', 'e.example'] })];
    await refreshed();
    expect(domains().textContent).toBe('app.example.com, b.example and 3 more');
    expect(domains().title).toBe('app.example.com, b.example, c.example, d.example, e.example');
    // The line wraps instead of ending in an ellipsis, so the count stays in view.
    expect(domains().classList.contains('wrap')).toBe(true);
  });
});

describe('a site\'s unguarded part', () => {
  it('names what the site leaves unguarded under its address, and nothing for a site with no such part', async () => {
    answers.sites = [view({ id: 'facebook', name: 'Facebook', domains: ['facebook.com'], outOfScope: ['Messenger (chats and sending messages): not guarded, so messages are delivered even in enforce'] })];
    await refreshed();
    expect(row().querySelector('.excl')?.textContent).toBe('Messenger is not guarded.');
    answers.sites = [view()];
    await refreshed();
    expect(row().querySelector('.excl')).toBeNull();
  });
});

describe('the footer\'s refusal count', () => {
  it('shows today\'s refusal count on calm protecting footers, keeps it across redraws, and falls back cleanly on error', async () => {
    answers.sites = [view()];
    answers.status = status({ attachmentActive: true, attachedTabs: 1 });
    answers.activity = activity(3);
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Protecting, writes are refused · 3 refused today');
    // Stays on redraw without flickering back to the old line.
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Protecting, writes are refused · 3 refused today');
    // Singular and zero.
    answers.activity = activity(1);
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Protecting, writes are refused · 1 refused today');
    answers.activity = activity(0);
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Protecting, writes are refused');
    // No guarded site open.
    answers.status = status({ attachmentActive: true, attachedTabs: 0 });
    answers.activity = activity(2);
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Protecting, no guarded site open · 2 refused today');
    // Warning line stays unchanged.
    answers.status = status({ attachmentActive: true, mode: 'monitor', attachedTabs: 1 });
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Monitor mode: nothing is refused');
    // Failed activity:get falls back to no count rather than an error.
    answers.status = status({ attachmentActive: true, attachedTabs: 1 });
    answers.activity = new Error('activity unavailable');
    await refreshed();
    expect(document.getElementById('foot-left')!.textContent).toBe('Protecting, writes are refused');
  });
});

describe('a change on its way', () => {
  // A switch held where the person put it, disabled with the spinner, through the three-second refresh.
  it('keeps the site switch where the person put it, disabled with the spinner, across the three-second refresh', async () => {
    answers.sites = [view()];
    await refreshed();
    const reply = deferred();
    answers.reply = reply.promise;
    try {
      flip(false);
      expect(row().querySelector('input')!.getAttribute('aria-label')).toBe('Guard App');
      await refreshed(); // the three-second tick redraws while the change is still on its way
      const held = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(held.getAttribute('aria-label')).toBe('Guard App');
      expect(held.checked).toBe(false);
      expect(held.disabled).toBe(true);
      expect(row().querySelector('.saving')).not.toBeNull();
      reply.resolve([]);
      await refreshed(); // the change settles: the hold clears and the popup re-renders
      const settled = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(settled.disabled).toBe(false);
      expect(settled.checked).toBe(true); // the stored state, not the in-flight choice
      expect(settled.getAttribute('aria-label')).toBe('App: guarded');
      expect(row().querySelector('.saving')).toBeNull();
    } finally {
      reply.resolve([]); // release the send if an assertion failed mid-flight
      await refreshed();
    }
  });

  // The same, for the guard-every-site switch.
  it('keeps the guard-every-site switch where the person put it, across the three-second refresh', async () => {
    answers.sites = [view({ enabled: false, local: false, account: false, guardAll: { on: true } })];
    await refreshed();
    const reply = deferred();
    answers.reply = reply.promise;
    try {
      flip(false);
      await refreshed();
      const held = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(held.checked).toBe(false);
      expect(held.disabled).toBe(true);
      expect(row().querySelector('.saving')).not.toBeNull();
      reply.resolve([]);
      await refreshed();
      const settled = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(settled.disabled).toBe(false);
      expect(settled.checked).toBe(true); // guard-every-site is still on in the stored state
      expect(row().querySelector('.saving')).toBeNull();
    } finally {
      reply.resolve([]);
      await refreshed();
    }
  });

  // The same, for the protection switch.
  it('keeps the protection switch where the person put it, disabled with the spinner, across the three-second refresh', async () => {
    await refreshed();
    const reply = deferred();
    answers.reply = reply.promise;
    try {
      const input = modeInput();
      input.checked = false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await refreshed();
      const held = modeInput();
      expect(held.checked).toBe(false);
      expect(held.disabled).toBe(true);
      expect(document.getElementById('enforce')!.querySelector('.saving')).not.toBeNull();
      reply.resolve([]);
      await refreshed();
      const settled = modeInput();
      expect(settled.disabled).toBe(false);
      expect(settled.checked).toBe(true); // protection is on in the stored state
      expect(document.getElementById('enforce')!.querySelector('.saving')).toBeNull();
    } finally {
      reply.resolve([]);
      await refreshed();
    }
  });

  // The same, for the Guard this site button.
  it('holds the Guard this site button disabled with the spinner across the three-second refresh', async () => {
    answers.sites = [];
    await refreshed();
    const reply = deferred();
    answers.reply = reply.promise;
    try {
      click('#guard');
      await refreshed();
      const held = row().querySelector<HTMLButtonElement>('#guard')!;
      expect(held.disabled).toBe(true);
      expect(row().querySelector('.saving')).not.toBeNull();
      reply.resolve([]);
      await refreshed();
      const settled = row().querySelector<HTMLButtonElement>('#guard')!;
      expect(settled.disabled).toBe(false);
      expect(row().querySelector('.saving')).toBeNull();
    } finally {
      reply.resolve([]);
      await refreshed();
    }
  });

  // The refusal still goes through while the spinner is up: it is cleared with the hold, not swallowed.
  it('clears the spinner and shows the account refusal when a site change is refused', async () => {
    answers.sites = [view({ local: false, account: true })];
    await refreshed();
    const reply = deferred();
    answers.reply = reply.promise;
    try {
      flip(false);
      await refreshed();
      expect(row().querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
      reply.resolve({ ok: false, error: 'Sign in to OnlyRead Pro to change your account\'s sites.' });
      await refreshed();
      // The row is account-only here, so the switch stays fixed — the refusal is what lands.
      expect(row().querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
      expect(row().querySelector('.saving')).toBeNull();
      const note = document.getElementById('note')!;
      expect(note.hidden).toBe(false);
      expect(document.getElementById('note-text')!.textContent).toBe('Sign in to OnlyRead Pro to change your account\'s sites.');
    } finally {
      reply.resolve([]);
      await refreshed();
    }
  });

  // The settings lock refusal is also cleared with the hold.
  it('clears the spinner and shows the lock sentence when a site change is refused by the lock', async () => {
    answers.status = status({ lock: { agent: false, pinSet: true, pinUnlocked: false } });
    answers.sites = [view()];
    await refreshed();
    const reply = deferred();
    answers.reply = reply.promise;
    try {
      flip(false);
      await refreshed();
      expect(row().querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
      reply.reject(new Error('locked:pin:Your settings are locked.'));
      await refreshed();
      const input = row().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(input.disabled).toBe(false);
      expect(row().querySelector('.saving')).toBeNull();
      expect(document.getElementById('lock')!.hidden).toBe(false);
      expect(document.getElementById('lock-text')!.textContent).toMatch(/^Your settings are locked\./);
    } finally {
      reply.resolve([]);
      await refreshed();
    }
  });
});
