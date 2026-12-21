// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The frames on the OnlyRead Pro account page (account-frames.ts), in a simulated page: only the background's yes puts
// a frame in a placeholder; every other answer marks it with data-onlyread-state and leaves the page's own words. The
// background is stubbed by account, so each placeholder gets the answer its test is about.
const STATE = 'data-onlyread-state';
const asked: { type: string; account: string }[] = [];
const answers: Record<string, () => Promise<unknown>> = {
  'person@example.com': async () => ({ ok: true }),
  'other@example.com': async () => ({ ok: false, reason: 'other-account' }),
  'nobody@example.com': async () => ({ ok: false }),
  'reloaded@example.com': async () => { throw new Error('Extension context invalidated.'); },
};

const tick = () => new Promise((r) => setTimeout(r, 0));
/** A placeholder as the account page draws it, with the page's own words inside. */
const placeholder = (section: string, account: string) => {
  const el = document.createElement('div');
  el.dataset.onlyreadFrame = section;
  el.dataset.account = account;
  el.textContent = `The page's own text for ${account}`;
  document.body.append(el);
  return el;
};
const realTop = Object.getOwnPropertyDescriptor(window, 'top');

beforeAll(() => {
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: async (msg: { type: string; account: string }) => {
      asked.push(msg);
      return answers[msg.account]?.() ?? { ok: false, reason: 'signed-out' };
    },
    getURL: (path: string) => `chrome-extension://onlyread-test/${path}`,
  } });
});

afterAll(() => {
  if (realTop) Object.defineProperty(window, 'top', realTop);
});

describe('inside a nested frame', () => {
  it('does nothing: no check is asked for and the placeholder stays as the page drew it', async () => {
    Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) });
    vi.resetModules();
    const { installAccountFrames } = await import('./account-frames');
    const el = placeholder('activity', 'person@example.com');
    installAccountFrames();
    await tick(); await tick();
    expect(asked).toEqual([]);
    expect(el.hasAttribute(STATE)).toBe(false);
    expect(el.querySelector('iframe')).toBeNull();
    el.remove();
    if (realTop) Object.defineProperty(window, 'top', realTop);
  });
});

describe('on the account page', () => {
  let first: HTMLElement;
  beforeAll(async () => {
    document.documentElement.dataset.theme = 'dark';
    first = placeholder('activity', 'person@example.com');
    vi.resetModules();
    const { installAccountFrames } = await import('./account-frames');
    installAccountFrames();
    await tick(); await tick();
  });

  it('asks the background to check this page and the account the placeholder names', () => {
    expect(asked).toContainEqual({ type: 'page:frame-check', account: 'person@example.com' });
  });

  it('a check that passes puts in exactly one frame: the section after the #, the page\'s theme and its title', () => {
    expect(first.getAttribute(STATE)).toBe('framed');
    const frames = first.querySelectorAll('iframe');
    expect(frames).toHaveLength(1);
    const frame = frames[0]!;
    const src = new URL(frame.src);
    expect(src.pathname).toBe('/options.html');
    expect(src.searchParams.get('framed')).toBe('1');
    expect(src.searchParams.get('theme')).toBe('dark');
    expect(src.hash).toBe('#activity');
    expect(frame.title).toBe('OnlyRead activity in this browser');
    expect(first.textContent).not.toContain("The page's own text");
  });

  it('picks up a placeholder the page draws after load', async () => {
    const later = placeholder('security', 'person@example.com');
    await tick(); await tick();
    expect(later.getAttribute(STATE)).toBe('framed');
    expect(later.querySelectorAll('iframe')).toHaveLength(1);
    expect(new URL(later.querySelector('iframe')!.src).hash).toBe('#security');
    expect(later.querySelector('iframe')!.title).toBe('OnlyRead protection in this browser');
  });

  it('a section it does not frame ends as unknown-section, without asking and without a frame', async () => {
    const before = asked.length;
    const el = placeholder('billing', 'person@example.com');
    await tick(); await tick();
    expect(el.getAttribute(STATE)).toBe('unknown-section');
    expect(asked).toHaveLength(before);
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.textContent).toBe("The page's own text for person@example.com");
  });

  it('a check that is not ok leaves its reason and the page\'s own text', async () => {
    const el = placeholder('activity', 'other@example.com');
    await tick(); await tick();
    expect(el.getAttribute(STATE)).toBe('other-account');
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.textContent).toBe("The page's own text for other@example.com");
  });

  it('a check that is not ok and gives no reason ends as unavailable', async () => {
    const el = placeholder('activity', 'nobody@example.com');
    await tick(); await tick();
    expect(el.getAttribute(STATE)).toBe('unavailable');
    expect(el.querySelector('iframe')).toBeNull();
  });

  it('a check that throws (the extension reloaded) ends as unavailable, with the page\'s own text', async () => {
    const el = placeholder('activity', 'reloaded@example.com');
    await tick(); await tick();
    expect(el.getAttribute(STATE)).toBe('unavailable');
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.textContent).toBe("The page's own text for reloaded@example.com");
  });
});
