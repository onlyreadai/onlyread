// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { setLockText } from './lock-text';

// The lock message shared by the popup and the settings page. Every test gets
// a fresh element, so no node or text from one case can survive into another.
describe('setLockText', () => {
  let el: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '';
    el = document.createElement('p');
    document.body.append(el);
  });

  it('renders text without a sentence break as plain text, with no bold element', () => {
    setLockText(el, 'No period here');

    expect(el.textContent).toBe('No period here');
    expect(el.querySelector('b')).toBeNull();
  });

  it('renders empty text as an empty element', () => {
    setLockText(el, '');

    expect(el.textContent).toBe('');
    expect(el.childNodes).toHaveLength(0);
  });

  it('bolds only the first sentence and keeps the rest as text', () => {
    setLockText(el, 'First sentence. Second sentence. Third sentence.');

    expect(el.textContent).toBe('First sentence. Second sentence. Third sentence.');
    expect(el.querySelectorAll('b')).toHaveLength(1);
    expect(el.querySelector('b')?.textContent).toBe('First sentence.');
    expect(el.childNodes).toHaveLength(2);
    expect(el.childNodes[1]?.textContent).toBe(' Second sentence. Third sentence.');
  });

  it('does not split a period that has no following whitespace', () => {
    setLockText(el, 'version 1.2.3 stays together.');

    expect(el.textContent).toBe('version 1.2.3 stays together.');
    expect(el.querySelector('b')).toBeNull();
  });

  it('shows HTML-looking text literally and creates no elements from it', () => {
    const text = '<img src=x onerror=alert(1)>. <script>alert(1)</script>';

    setLockText(el, text);

    expect(el.textContent).toBe(text);
    expect(el.querySelectorAll('b')).toHaveLength(1);
    expect(el.querySelector('b')?.textContent).toBe('<img src=x onerror=alert(1)>.');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('a')).toBeNull();
  });

  it('replaces old content when the text changes shape', () => {
    setLockText(el, 'Split. Remainder');
    expect(el.querySelector('b')?.textContent).toBe('Split.');

    setLockText(el, 'Unsplit text');
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toBe('Unsplit text');

    setLockText(el, 'Again. Split');
    expect(el.querySelectorAll('b')).toHaveLength(1);
    expect(el.querySelector('b')?.textContent).toBe('Again.');

    setLockText(el, 'New. Split');
    expect(el.querySelectorAll('b')).toHaveLength(1);
    expect(el.querySelector('b')?.textContent).toBe('New.');
    expect(el.textContent).toBe('New. Split');
  });
});
