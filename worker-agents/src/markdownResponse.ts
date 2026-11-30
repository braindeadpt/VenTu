import {
  DEFAULT_MARKDOWN_CACHE_TTL_SECONDS,
  MAX_HTML_BYTES,
  dataOrigin,
  integerEnv,
  type Env,
} from './config';
import { convertHtmlToMarkdown } from './markdown';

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

function normalizeAccept(accept: string | null): string {
  return (accept ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function markdownCacheKey(url: string, accept: string | null): Request {
  const keyUrl =
    `https://cache.local/ventu-agents/markdown?v=2&u=${encodeURIComponent(url)}` +
    `&a=${encodeURIComponent(normalizeAccept(accept))}`;
  return new Request(keyUrl);
}

function waitUntilSafe(ctx: ExecutionContext | undefined, promise: Promise<unknown>): void {
  const guarded = promise.catch(() => undefined);
  if (ctx) ctx.waitUntil(guarded);
  else void guarded;
}

class HtmlTooLargeError extends Error {
  constructor() {
    super('HTML exceeds conversion limit');
  }
}

async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new HtmlTooLargeError();
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new HtmlTooLargeError();
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // A tee'd response body can keep this promise pending until the sibling
      // passthrough branch is also cancelled. Cancellation is best-effort;
      // never let it block the fallback response.
      void reader.cancel().catch(() => undefined);
      throw new HtmlTooLargeError();
    }
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

function mergeVary(existing: string | null): string {
  const values = (existing ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (values.some((value) => value === '*')) return '*';
  if (!values.some((value) => value.toLowerCase() === 'accept')) values.push('Accept');
  return values.join(', ');
}

function headerTokens(value: string | null): string[] {
  return (value ?? '')
    .toLowerCase()
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
}

/**
 * The Markdown cache key intentionally contains only URL + normalized Accept.
 * Convert only responses that cannot depend on caller credentials or another
 * non-Accept request header. `Accept-Encoding` is safe because this Worker
 * always asks the origin for identity before conversion.
 */
function isShareableOriginResponse(response: Response): boolean {
  if (response.headers.has('set-cookie')) return false;

  const cacheDirectives = headerTokens(response.headers.get('cache-control')).map(
    (token) => token.split('=', 1)[0],
  );
  if (cacheDirectives.includes('private') || cacheDirectives.includes('no-store')) return false;

  const vary = headerTokens(response.headers.get('vary'));
  return vary.every((token) => token === 'accept-encoding');
}

function convertedHeaders(origin: Response, markdownTtl: number): Headers {
  const headers = new Headers();
  const drop = new Set([
    'content-length',
    'content-encoding',
    'content-range',
    'transfer-encoding',
    'etag',
    'last-modified',
    'content-type',
    'vary',
    'cache-control',
    'age',
    'expires',
  ]);

  origin.headers.forEach((value, key) => {
    if (!drop.has(key.toLowerCase())) headers.append(key, value);
  });

  headers.set('Content-Type', 'text/markdown; charset=utf-8');
  headers.set('Vary', mergeVary(origin.headers.get('vary')));
  // The user-facing response and the Cache API entry share the same short TTL.
  // This is intentionally explicit: several static hosts emit no or revalidating
  // cache directives for HTML, which would otherwise make cache.put useless.
  headers.set('Cache-Control', `public, max-age=${markdownTtl}, s-maxage=${markdownTtl}`);
  headers.set('Expires', new Date(Date.now() + markdownTtl * 1000).toUTCString());
  if (!headers.has('Content-Signal')) {
    headers.set('Content-Signal', 'ai-train=yes, search=yes, ai-input=yes');
  }
  return headers;
}

/**
 * Fetches the HTML representation from the origin and converts it. Anything
 * that is not a successful HTML page is returned byte-for-byte as the origin
 * response; conversion failures also degrade to that same passthrough.
 */
export async function handleMarkdownRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const ttl = integerEnv(env.MARKDOWN_CACHE_TTL_SECONDS, DEFAULT_MARKDOWN_CACHE_TTL_SECONDS);
  const key = markdownCacheKey(request.url, request.headers.get('accept'));
  const cache = defaultCache();

  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch {
      // Conversion below remains authoritative.
    }
  }

  // In production this URL is exactly the incoming ventu.surf URL. Rewriting
  // the host to the configured public origin keeps `wrangler dev` useful:
  // otherwise fetching the incoming localhost request would recursively call
  // this same dev server instead of retrieving the real static HTML.
  const incomingUrl = new URL(request.url);
  const originUrl = new URL(dataOrigin(env));
  originUrl.pathname = incomingUrl.pathname;
  originUrl.search = incomingUrl.search;
  const originRequest = new Request(originUrl, request);
  // The configured origin is a static public site. Do not forward caller
  // credentials into a response that may be stored under a shared URL+Accept
  // cache key; this also keeps logged-in browser cookies out of the converter.
  originRequest.headers.delete('Cookie');
  originRequest.headers.delete('Authorization');
  originRequest.headers.delete('Proxy-Authorization');
  // The converter needs plain HTML text, not compressed bytes. This is the one
  // other deliberate transport-header adjustment; page semantics such as
  // method, query, Accept and user agent still come from the original request.
  originRequest.headers.set('Accept-Encoding', 'identity');
  const originResponse = await fetch(originRequest);
  const contentType = (originResponse.headers.get('content-type') ?? '').toLowerCase();
  if (originResponse.status !== 200 || !contentType.includes('text/html')) {
    return originResponse;
  }
  if (!isShareableOriginResponse(originResponse)) {
    return originResponse;
  }

  // Keep an unmolested clone available for every non-convertible/failing path.
  const passthrough = originResponse.clone();
  let html: string;
  try {
    html = await readTextLimited(originResponse, MAX_HTML_BYTES);
  } catch {
    return passthrough;
  }

  let markdown: string;
  try {
    markdown = convertHtmlToMarkdown(html, originUrl.href).markdown;
  } catch {
    return passthrough;
  }

  const encoded = new TextEncoder().encode(markdown);
  const streamedBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });
  const converted = new Response(streamedBody, {
    status: originResponse.status,
    statusText: originResponse.statusText,
    headers: convertedHeaders(originResponse, ttl),
  });

  if (cache) waitUntilSafe(ctx, cache.put(key, converted.clone()));
  return converted;
}
