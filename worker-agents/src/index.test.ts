import { beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../test-fixtures/page.html?raw';
import worker from './index';

const ENV = { DATA_ORIGIN: 'https://ventu.test', MARKDOWN_CACHE_TTL_SECONDS: '600' };
const CTX = { waitUntil: () => undefined } as unknown as ExecutionContext;

async function callWorker(request: Request): Promise<Response> {
  return worker.fetch(request, ENV, CTX);
}

describe('worker routing and passthrough', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('passes assets and well-known files through even when Accept asks markdown', async () => {
    for (const path of ['/.well-known/assetlinks.json', '/data/conditions.json', '/manifest.json', '/_next/static/app.js']) {
      const origin = new Response('asset-passthrough', { status: 200 });
      vi.stubGlobal('fetch', async () => origin);
      const result = await callWorker(
        new Request(`https://ventu.surf${path}`, { headers: { Accept: 'text/markdown' } }),
      );
      expect(result).toBe(origin);
    }
  });

  it('passes GET pages without markdown Accept through exactly', async () => {
    const origin = new Response('<html>browser html</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
    vi.stubGlobal('fetch', async () => origin);
    const result = await callWorker(new Request('https://ventu.surf/pt/', { headers: { Accept: 'text/html' } }));
    expect(result).toBe(origin);
  });

  it('passes non-GET page requests through exactly', async () => {
    const origin = new Response(null, { status: 204 });
    vi.stubGlobal('fetch', async () => origin);
    const result = await callWorker(
      new Request('https://ventu.surf/pt/', { method: 'HEAD', headers: { Accept: 'text/markdown' } }),
    );
    expect(result).toBe(origin);
  });

  it('converts extensionless HTML pages when text/markdown is accepted', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(fixture, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'max-age=600',
            Vary: 'Accept-Encoding',
            ETag: 'abc',
            'Content-Length': '1000',
            'X-Origin-Test': 'preserved',
          },
        }),
    );
    const result = await callWorker(
      new Request('https://ventu.surf/pt/spots/carcavelos/', { headers: { Accept: 'text/markdown' } }),
    );
    expect(result.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(result.headers.get('vary')).toContain('Accept');
    expect(result.headers.get('x-origin-test')).toBe('preserved');
    expect(result.headers.get('etag')).toBeNull();
    expect(result.headers.get('content-length')).toBeNull();
    expect(result.headers.get('x-markdown-tokens')).toBeNull();
    const body = await result.text();
    expect(body).toContain('agent:');
    expect(body).toContain('# Carcavelos');
  });

  it('does not forward caller credentials when fetching the static public origin', async () => {
    let originRequest: Request | undefined;
    vi.stubGlobal('fetch', async (input: unknown) => {
      originRequest = input as Request;
      return new Response(fixture, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    });

    const result = await callWorker(
      new Request('https://ventu.surf/pt/spots/carcavelos/', {
        headers: {
          Accept: 'text/markdown',
          Cookie: 'session=secret',
          Authorization: 'Bearer secret',
          'Proxy-Authorization': 'Basic secret',
        },
      }),
    );
    expect(result.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(originRequest?.headers.get('cookie')).toBeNull();
    expect(originRequest?.headers.get('authorization')).toBeNull();
    expect(originRequest?.headers.get('proxy-authorization')).toBeNull();
  });

  it('does not convert private, cookied or caller-varying HTML responses', async () => {
    const unsafeHeaders: Array<Record<string, string>> = [
      { 'Cache-Control': 'private, max-age=60' },
      { 'Cache-Control': 'no-store' },
      { Vary: 'Cookie' },
      { Vary: '*' },
      { 'Set-Cookie': 'session=secret; Path=/' },
    ];

    for (const extraHeaders of unsafeHeaders) {
      const origin = new Response(fixture, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          ...extraHeaders,
        },
      });
      vi.stubGlobal('fetch', async () => origin);
      const result = await callWorker(
        new Request('https://ventu.surf/pt/spots/carcavelos/', { headers: { Accept: 'text/markdown' } }),
      );
      expect(result).toBe(origin);
    }
  });

  it('does not convert non-200 HTML responses', async () => {
    const origin = new Response('<html>not found</html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html' },
    });
    vi.stubGlobal('fetch', async () => origin);
    const result = await callWorker(
      new Request('https://ventu.surf/pt/not-found/', { headers: { Accept: 'text/markdown' } }),
    );
    expect(result).toBe(origin);
  });

  it('returns the passthrough promptly when a streamed HTML body exceeds the conversion limit', async () => {
    // Keep the source open: cancelling one branch of a Response.clone() tee only
    // settles when the sibling branch is cancelled too. The handler must not
    // await that cancellation before falling back to passthrough.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1536 * 1024 + 1));
      },
    });
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    );

    const result = await Promise.race([
      callWorker(new Request('https://ventu.surf/pt/spots/carcavelos/', { headers: { Accept: 'text/markdown' } })),
      new Promise<Response>((_resolve, reject) => {
        setTimeout(() => reject(new Error('oversized passthrough timed out')), 250);
      }),
    ]);
    expect(result.status).toBe(200);
    expect(result.headers.get('content-type')).toBe('text/html; charset=utf-8');
    await result.body?.cancel();
  });
});
