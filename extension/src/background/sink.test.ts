import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('dev sink', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('accepts only http(s) URLs and ignores sends when unconfigured or rejected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const sink = await import('./sink');

    // Never configured
    sink.send('decision', { id: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).not.toHaveBeenCalled();

    // Rejected values
    for (const bad of ['localhost:8787/sink', 'file:///tmp/sink', 'ftp://example.com/sink', '', null, undefined]) {
      sink.configure(bad);
      sink.send('observation', { bad });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchMock).not.toHaveBeenCalled();
    }

    // Accepted http:// and https:// URLs
    for (const good of ['http://127.0.0.1:8787/sink', 'https://example.com/sink']) {
      sink.configure(good);
      sink.send('system', { good });
      await vi.advanceTimersByTimeAsync(500);
      expect(fetchMock).toHaveBeenLastCalledWith(
        good,
        expect.objectContaining({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify([{ kind: 'system', payload: { good } }]),
        }),
      );
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('batches multiple sends inside the 500ms window in order with instance tag', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const sink = await import('./sink');

    sink.configure('http://127.0.0.1:9999/events');
    sink.setInstance('profile-a');
    sink.send('decision', { seq: 1 });
    await vi.advanceTimersByTimeAsync(499);
    sink.send('observation', { seq: 2 });
    sink.send('system', { seq: 3 });
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [endpoint, init] = fetchMock.mock.calls[0]!;
    expect(endpoint).toBe('http://127.0.0.1:9999/events');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual([
      { kind: 'decision', payload: { seq: 1 }, instance: 'profile-a' },
      { kind: 'observation', payload: { seq: 2 }, instance: 'profile-a' },
      { kind: 'system', payload: { seq: 3 }, instance: 'profile-a' },
    ]);
  });

  it('splits batches over 256 KB across multiple POSTs without splitting items or reordering', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const sink = await import('./sink');

    sink.configure('https://127.0.0.1:9999/chunks');
    sink.setInstance('chunk-test');

    const bigPayload = 'x'.repeat(100 * 1024);
    for (let i = 0; i < 4; i++) {
      sink.send('observation', { index: i, data: bigPayload });
    }
    await vi.advanceTimersByTimeAsync(500);

    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    const received: Array<{ kind: string; payload: { index: number; data: string }; instance: string }> = [];
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.body.length).toBeLessThanOrEqual(256 * 1024);
      const chunk = JSON.parse(init.body);
      expect(Array.isArray(chunk)).toBe(true);
      expect(chunk.length).toBeGreaterThan(0);
      received.push(...chunk);
    }

    expect(received.map((item) => item.payload.index)).toEqual([0, 1, 2, 3]);
    for (const item of received) {
      expect(item.kind).toBe('observation');
      expect(item.instance).toBe('chunk-test');
      expect(item.payload.data).toBe(bigPayload);
    }
  });

  it('sends a single oversized item (>256 KB) in its own chunk without emitting an empty chunk', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const sink = await import('./sink');

    sink.configure('http://127.0.0.1:9999/oversize');
    const huge = 'y'.repeat(270 * 1024);
    sink.send('decision', { huge });
    sink.send('system', { after: true });
    await vi.advanceTimersByTimeAsync(500);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(fetchMock.mock.calls[0]![1].body);
    const second = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(first).toHaveLength(1);
    expect(first[0].payload.huge).toBe(huge);
    expect(second).toEqual([{ kind: 'system', payload: { after: true } }]);
  });

  it('drops a failed chunk without throwing and still sends subsequent batches', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const sink = await import('./sink');

    sink.configure('http://127.0.0.1:9999/retry');
    sink.send('decision', { batch: 1 });
    await vi.advanceTimersByTimeAsync(500);

    sink.send('decision', { batch: 2 });
    await vi.advanceTimersByTimeAsync(500);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual([{ kind: 'decision', payload: { batch: 2 } }]);
  });

  it('ownOrigin strips the trailing slash from chrome.runtime.getURL', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: (p: string) => `chrome-extension://abcdefghijklmnop/${p}`,
      },
    });
    const sink = await import('./sink');
    expect(sink.ownOrigin()).toBe('chrome-extension://abcdefghijklmnop');
  });
});
