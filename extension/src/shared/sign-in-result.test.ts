import { afterEach, describe, expect, it, vi } from 'vitest';
import { signInBack, takeSignInResult, withSignInResult } from './sign-in-result';

const pageUrl = 'https://example.com/options.html';
const cleanUrl = `${pageUrl}?tab=pro&source=setup#account`;

describe('signInBack', () => {
  it('removes the result and keeps other query parameters and the hash', () => {
    const url = `${pageUrl}?tab=pro&signin=failed&reason=Cancelled&source=setup#account`;
    expect(signInBack(url)).toBe(cleanUrl);
  });
});

describe('withSignInResult', () => {
  it('adds a successful result when there is no error', () => {
    const params = new URL(withSignInResult(cleanUrl)).searchParams;
    expect(params.get('signin')).toBe('ok');
    expect(params.has('reason')).toBe(false);
  });

  it('adds a failed result with the error as its reason', () => {
    const reason = 'Sign-in cancelled & account unavailable';
    const params = new URL(withSignInResult(cleanUrl, reason)).searchParams;
    expect(params.get('signin')).toBe('failed');
    expect(params.get('reason')).toBe(reason);
  });

  it('limits the reason to its first 200 characters', () => {
    const prefix = 'x'.repeat(200);
    const params = new URL(withSignInResult(cleanUrl, `${prefix}extra`)).searchParams;
    expect(params.get('reason')).toBe(prefix);
  });

  it('replaces a previous result and drops its old reason', () => {
    const previousUrl = `${pageUrl}?tab=pro&signin=failed&reason=Cancelled#account`;
    const params = new URL(withSignInResult(previousUrl)).searchParams;
    expect(params.getAll('signin')).toEqual(['ok']);
    expect(params.has('reason')).toBe(false);
  });

  it('replaces a previous failure and its reason', () => {
    const previousUrl = `${pageUrl}?tab=pro&signin=failed&reason=Cancelled#account`;
    const reason = 'Retry failed';
    const params = new URL(withSignInResult(previousUrl, reason)).searchParams;
    expect(params.getAll('signin')).toEqual(['failed']);
    expect(params.getAll('reason')).toEqual([reason]);
  });
});

describe('takeSignInResult', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function stubAddress(href: string) {
    const address = { href };
    const replaceState: History['replaceState'] = (_state, _unused, url) => {
      address.href = new URL(url ?? address.href, address.href).href;
    };
    vi.stubGlobal('location', address);
    vi.stubGlobal('history', { replaceState });
    return address;
  }

  it('returns undefined when the address has no result', () => {
    const address = stubAddress(cleanUrl);
    expect(takeSignInResult()).toBeUndefined();
    expect(address.href).toBe(cleanUrl);
  });

  it.each([
    ['signin=ok', { ok: true }],
    ['signin=failed&reason=Sign-in+cancelled', { ok: false, reason: 'Sign-in cancelled' }],
    ['signin=failed', { ok: false, reason: undefined }],
  ])('reads %s once and clears the result from the address', (query, result) => {
    const address = stubAddress(`${pageUrl}?tab=pro&${query}&source=setup#account`);
    expect(takeSignInResult()).toStrictEqual(result);
    expect(address.href).toBe(cleanUrl);
    expect(takeSignInResult()).toBeUndefined();
  });
});
