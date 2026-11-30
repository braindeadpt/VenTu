import { dataOrigin, type Env } from './config';

export class DataFetchError extends Error {
  constructor(
    message: string,
    readonly path: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DataFetchError';
  }
}

interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

function defaultCache(): CacheLike | null {
  try {
    return typeof caches === 'undefined' ? null : caches.default;
  } catch {
    return null;
  }
}

function cacheKey(kind: string, value: string): Request {
  return new Request(`https://cache.local/ventu-agents/${kind}?v=1&u=${encodeURIComponent(value)}`);
}

function waitUntilSafe(ctx: ExecutionContext | undefined, promise: Promise<unknown>): void {
  const guarded = promise.catch(() => undefined);
  if (ctx) {
    ctx.waitUntil(guarded);
  } else {
    // In unit tests there is no Cloudflare execution context. Keep the write
    // best-effort exactly as it is at the edge, but never let it fail a tool.
    void guarded;
  }
}

/**
 * Fetches one of the public static JSON files through the site's own origin,
 * with a short Cache API TTL in every colo. The same-zone subrequest bypasses
 * Workers routing and reaches GitHub Pages directly, so there is no recursion.
 */
export async function fetchDataJson(
  path: string,
  env: Env,
  ctx?: ExecutionContext,
  ttlSeconds = 300,
): Promise<unknown> {
  if (!/^\/data\/[A-Za-z0-9./_-]+\.json$/.test(path) || path.includes('..')) {
    throw new DataFetchError(`Invalid data path: ${path}`, path);
  }

  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? Math.floor(ttlSeconds) : 300;
  const url = `${dataOrigin(env)}${path}`;
  const key = cacheKey('data', url);
  const cache = defaultCache();

  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return (await hit.json()) as unknown;
    } catch {
      // Cache API is an optimization; never fail the read because of it.
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': `ventu-agents/1.0 (+https://ventu.surf)`,
      },
    });
  } catch (error) {
    throw new DataFetchError(
      `Could not fetch ${path}: ${error instanceof Error ? error.message : 'network error'}`,
      path,
    );
  }

  if (!response.ok) {
    throw new DataFetchError(`Could not fetch ${path}: HTTP ${response.status}`, path, response.status);
  }

  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    throw new DataFetchError(`Could not parse ${path} as JSON`, path, response.status);
  }

  if (cache) {
    const cached = new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttl}`,
      },
    });
    waitUntilSafe(ctx, cache.put(key, cached));
  }

  return json;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
