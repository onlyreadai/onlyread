import { describe, expect, it } from 'vitest';
import { browserNameOf } from './agent-setup';

describe('browserNameOf', () => {
  it('returns undefined for non-string values', () => {
    expect(browserNameOf(undefined)).toBeUndefined();
    expect(browserNameOf(null)).toBeUndefined();
    expect(browserNameOf(42)).toBeUndefined();
    expect(browserNameOf({})).toBeUndefined();
  });

  it('returns undefined when no printable text remains', () => {
    expect(browserNameOf('')).toBeUndefined();
    expect(browserNameOf('   \t\n  ')).toBeUndefined();
    expect(browserNameOf('\x00\x1f\x7f')).toBeUndefined();
  });

  it('strips ASCII control characters including tabs and newlines', () => {
    expect(browserNameOf('My\x00Browser\x1f\t\nName\x7f')).toBe('MyBrowserName');
  });

  it('collapses ordinary whitespace and trims ends', () => {
    expect(browserNameOf('  My   Browser\u00a0\u2003Name  ')).toBe('My Browser Name');
  });

  it('truncates names longer than 40 characters', () => {
    const longName = 'a'.repeat(45);
    expect(browserNameOf(longName)).toBe('a'.repeat(40));
  });

  it('keeps a short clean name unchanged', () => {
    expect(browserNameOf('Work Chrome')).toBe('Work Chrome');
  });
});
