import {
  LATEST_PROTOCOL_VERSION,
  MCP_ENDPOINT,
  SERVER_CARD_ENDPOINT,
  SERVER_CARD_WELL_KNOWN,
  SERVER_NAME,
  SERVER_VERSION,
  SITE_ORIGIN,
  SUPPORTED_PROTOCOL_VERSIONS,
  type Env,
} from './config';
import {
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  isPlainObject,
  jsonRpcError,
  jsonRpcResult,
  parseJsonRpcMessage,
  type JsonRpcId,
} from './jsonrpc';
import { SERVER_CARD_SEP2127 } from './serverCard';
import { InvalidToolArgumentsError, MCP_TOOLS, callTool } from './tools';

const MCP_JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
} as const;

// v1 tool arguments are intentionally small (a slug and, for forecasts, an
// optional day count). These application-level limits keep unauthenticated
// batch traffic bounded instead of relying only on platform/request limits.
const MAX_MCP_BODY_BYTES = 64 * 1024;
const MAX_MCP_BATCH_SIZE = 10;

class McpBodyTooLargeError extends Error {
  constructor() {
    super('MCP request body exceeds limit');
  }
}

async function readRequestTextLimited(request: Request, maxBytes: number): Promise<string> {
  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new McpBodyTooLargeError();
  }
  if (!request.body) {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new McpBodyTooLargeError();
    return text;
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw new McpBodyTooLargeError();
    }
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

function corsHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers':
      'Accept, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID, Authorization',
    'Access-Control-Max-Age': '86400',
    ...extra,
  });
}

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: corsHeaders({
      ...MCP_JSON_HEADERS,
      'MCP-Protocol-Version': LATEST_PROTOCOL_VERSION,
      ...(init.headers ?? {}),
    }),
  });
}

function noContentResponse(): Response {
  return new Response(null, { status: 202, headers: corsHeaders() });
}

export function isMcpEndpointPath(pathname: string): boolean {
  return pathname === '/mcp' || pathname === '/mcp/';
}

export function isMcpServerCardPath(pathname: string): boolean {
  return pathname === '/mcp/server-card' || pathname === '/mcp/server-card/';
}

export function isMcpPath(pathname: string): boolean {
  return isMcpEndpointPath(pathname) || isMcpServerCardPath(pathname);
}

function initializeResult(params: unknown): Record<string, unknown> {
  if (params !== undefined && !isPlainObject(params)) {
    throw new InvalidToolArgumentsError('initialize params must be an object');
  }

  const requested =
    isPlainObject(params) && typeof params.protocolVersion === 'string'
      ? params.protocolVersion
      : undefined;
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(
    requested as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number],
  )
    ? requested!
    : LATEST_PROTOCOL_VERSION;

  return {
    protocolVersion,
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    serverInfo: {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    instructions:
      'VenTu read-only tools: use list_spots first to discover valid Portuguese spot slugs, then call get_conditions or get_forecast. get_dawn_patrol and get_news need no arguments. Scores are presented on the product scale /10.',
  };
}

function discoverResult(): Record<string, unknown> {
  return {
    resultType: 'complete',
    supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    _meta: {
      'io.modelcontextprotocol/serverInfo': {
        name: SERVER_NAME,
        version: SERVER_VERSION,
      },
    },
    instructions:
      'Use list_spots to discover spot slugs, then get_conditions/get_forecast. Responses are markdown text content.',
    ttlMs: 3600000,
    cacheScope: 'public',
  };
}

function invalidParams(id: JsonRpcId, message: string): Record<string, unknown> {
  return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, message);
}

async function processRpcMessage(
  value: unknown,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Record<string, unknown> | null> {
  const message = parseJsonRpcMessage(value);
  if (message.kind === 'invalid') {
    return jsonRpcError(message.id, JSON_RPC_INVALID_REQUEST, `Invalid Request: ${message.reason}`);
  }

  // JSON-RPC notifications never produce a response. For a stateless server,
  // initialized/cancelled and even unknown notifications can be accepted and
  // ignored without affecting subsequent requests.
  if (message.kind === 'notification') return null;

  const id = message.id;
  try {
    switch (message.method) {
      case 'initialize':
        return jsonRpcResult(id, initializeResult(message.params));
      case 'ping':
        return jsonRpcResult(id, {});
      case 'server/discover':
        return jsonRpcResult(id, discoverResult());
      case 'tools/list':
        return jsonRpcResult(id, { tools: [...MCP_TOOLS] });
      case 'tools/call': {
        if (!isPlainObject(message.params)) {
          return invalidParams(id, 'tools/call params must be an object');
        }
        if (typeof message.params.name !== 'string' || !message.params.name) {
          return invalidParams(id, 'tools/call requires a non-empty string "name"');
        }
        const toolName = message.params.name;
        if (!MCP_TOOLS.some((tool) => tool.name === toolName)) {
          return invalidParams(id, `Unknown tool: ${toolName}`);
        }
        const args = Object.prototype.hasOwnProperty.call(message.params, 'arguments')
          ? message.params.arguments
          : {};
        try {
          return jsonRpcResult(id, await callTool(toolName, args, env, ctx));
        } catch (error) {
          if (error instanceof InvalidToolArgumentsError) {
            return invalidParams(id, error.message);
          }
          throw error;
        }
      }
      default:
        return jsonRpcError(id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${message.method}`);
    }
  } catch (error) {
    if (error instanceof InvalidToolArgumentsError) {
      return invalidParams(id, error.message);
    }
    return jsonRpcError(
      id,
      JSON_RPC_INTERNAL_ERROR,
      error instanceof Error ? error.message : 'Internal error',
    );
  }
}

function hasAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    // Same-origin browser embedding is allowed; non-browser MCP clients normally
    // omit Origin entirely. This is intentionally narrow because accepting every
    // browser Origin would defeat the DNS-rebinding protection required by MCP.
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

function forbiddenOriginResponse(): Response {
  return jsonResponse(
    {
      jsonrpc: '2.0',
      error: {
        code: JSON_RPC_INVALID_REQUEST,
        message: 'Forbidden Origin',
      },
    },
    { status: 403 },
  );
}

function healthInfo(): Record<string, unknown> {
  return {
    ok: true,
    service: 'ventu-agents',
    version: SERVER_VERSION,
    mcp: {
      endpoint: MCP_ENDPOINT,
      transport: 'streamable-http',
      responseMode: 'application/json',
      sse: false,
      stateless: true,
      protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      serverCard: SERVER_CARD_ENDPOINT,
      wellKnownServerCard: SERVER_CARD_WELL_KNOWN,
    },
    tools: MCP_TOOLS.map((tool) => tool.name),
    dataOrigin: SITE_ORIGIN,
  };
}

async function handleMcpPost(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const protocolHeader = request.headers.get('mcp-protocol-version');
  if (
    protocolHeader &&
    !SUPPORTED_PROTOCOL_VERSIONS.includes(
      protocolHeader as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number],
    )
  ) {
    return jsonResponse(
      jsonRpcError(null, JSON_RPC_INVALID_PARAMS, 'Unsupported protocol version', {
        supported: [...SUPPORTED_PROTOCOL_VERSIONS],
        requested: protocolHeader,
      }),
      { status: 400 },
    );
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return jsonResponse(
      jsonRpcError(null, JSON_RPC_INVALID_REQUEST, 'Content-Type must be application/json'),
      { status: 415 },
    );
  }

  let bodyText: string;
  try {
    bodyText = await readRequestTextLimited(request, MAX_MCP_BODY_BYTES);
  } catch (error) {
    if (error instanceof McpBodyTooLargeError) {
      return jsonResponse(
        jsonRpcError(
          null,
          JSON_RPC_INVALID_REQUEST,
          `Invalid Request: body exceeds ${MAX_MCP_BODY_BYTES / 1024} KiB`,
        ),
        { status: 413 },
      );
    }
    throw error;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(bodyText) as unknown;
  } catch {
    return jsonResponse(jsonRpcError(null, JSON_RPC_PARSE_ERROR, 'Parse error'), { status: 400 });
  }

  if (Array.isArray(payload)) {
    if (!payload.length) {
      return jsonResponse(jsonRpcError(null, JSON_RPC_INVALID_REQUEST, 'Invalid Request: empty batch'), {
        status: 400,
      });
    }
    if (payload.length > MAX_MCP_BATCH_SIZE) {
      return jsonResponse(
        jsonRpcError(
          null,
          JSON_RPC_INVALID_REQUEST,
          `Invalid Request: batch exceeds ${MAX_MCP_BATCH_SIZE} messages`,
        ),
        { status: 400 },
      );
    }
    const responses = [];
    for (const item of payload) {
      const response = await processRpcMessage(item, env, ctx);
      if (response) responses.push(response);
    }
    if (!responses.length) return noContentResponse();
    return jsonResponse(responses);
  }

  const response = await processRpcMessage(payload, env, ctx);
  if (!response) return noContentResponse();
  return jsonResponse(response);
}

/** Handles /mcp and /mcp/server-card. All responses in this namespace are CORS-open. */
export async function handleMcp(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);

  if (!hasAllowedOrigin(request)) return forbiddenOriginResponse();

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (isMcpServerCardPath(url.pathname)) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse(
        { error: 'Method not allowed' },
        { status: 405, headers: { Allow: 'GET, HEAD, OPTIONS' } },
      );
    }
    const body = request.method === 'HEAD' ? null : JSON.stringify(SERVER_CARD_SEP2127, null, 2);
    return new Response(body, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/mcp-server-card+json; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      }),
    });
  }

  if (!isMcpEndpointPath(url.pathname)) {
    return jsonResponse({ error: 'Not found' }, { status: 404 });
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    // Streamable HTTP permits a server not to offer the optional GET SSE
    // stream by answering 405 to SSE clients. Plain browsers/curl get the
    // operator-facing health document requested for this endpoint.
    if ((request.headers.get('accept') ?? '').toLowerCase().includes('text/event-stream')) {
      return jsonResponse(
        { error: 'This stateless server does not offer a GET SSE stream; use POST.' },
        { status: 405, headers: { Allow: 'POST, OPTIONS' } },
      );
    }
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(healthInfo(), null, 2), {
      status: 200,
      headers: corsHeaders({
        ...MCP_JSON_HEADERS,
        'Cache-Control': 'no-store',
      }),
    });
  }

  if (request.method !== 'POST') {
    return jsonResponse(
      { error: 'Method not allowed' },
      { status: 405, headers: { Allow: 'GET, POST, OPTIONS' } },
    );
  }

  return handleMcpPost(request, env, ctx);
}
