export const SERVER_NAME = 'ventu';
export const SERVER_VERSION = '1.0.0';
export const SITE_ORIGIN = 'https://ventu.surf';

/**
 * MCP protocol revisions supported by this implementation.
 *
 * 2025-11-25 is the latest final revision that still uses the initialize
 * handshake and the Streamable HTTP POST/GET shape most deployed MCP clients
 * implement. We also answer 2025-06-18 and 2025-03-26 when requested during
 * initialize. The newer 2026-07-28 revision is intentionally not claimed: it
 * changes discovery/transport semantics and is not needed for v1.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const MCP_ENDPOINT = `${SITE_ORIGIN}/mcp`;
export const SERVER_CARD_WELL_KNOWN = `${SITE_ORIGIN}/.well-known/mcp/server-card.json`;
export const SERVER_CARD_ENDPOINT = `${SITE_ORIGIN}/mcp/server-card`;

export const DEFAULT_MARKDOWN_CACHE_TTL_SECONDS = 600;
export const MAX_HTML_BYTES = 1536 * 1024;

export interface Env {
  DATA_ORIGIN?: string;
  MARKDOWN_CACHE_TTL_SECONDS?: string;
}

export function dataOrigin(env: Env): string {
  const value = env.DATA_ORIGIN?.trim() || SITE_ORIGIN;
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

export function integerEnv(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
