import {
  LATEST_PROTOCOL_VERSION,
  MCP_ENDPOINT,
  SERVER_NAME,
  SERVER_VERSION,
  SITE_ORIGIN,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './config';

/**
 * SEP-2127 Server Card (final extension shape). The schema deliberately does
 * not enumerate runtime primitives; tools remain discoverable via tools/list.
 */
export const SERVER_CARD_SEP2127 = {
  $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
  name: 'surf.ventu/conditions',
  version: SERVER_VERSION,
  title: 'VenTu Conditions',
  description: 'Condições, previsões, Dawn Patrol e notícias náuticas de Portugal.',
  websiteUrl: `${SITE_ORIGIN}/`,
  repository: {
    url: 'https://github.com/braindeadpt/VenTu',
    source: 'github',
    subfolder: 'worker-agents',
  },
  icons: [
    {
      src: `${SITE_ORIGIN}/favicon.svg`,
      mimeType: 'image/svg+xml',
      sizes: ['any'],
    },
  ],
  remotes: [
    {
      type: 'streamable-http',
      url: MCP_ENDPOINT,
      supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    },
  ],
} as const;

/**
 * Compatibility document for isitagentready.com and early SEP-1649 readers.
 * It is a superset of SEP-2127: the extra legacy fields are ignored by strict
 * JSON Schema validation (the Server Card schema does not forbid additional
 * properties), while older scanners still find serverInfo/transport/capabilities.
 */
export const SERVER_CARD_LEGACY_COMPAT = {
  ...SERVER_CARD_SEP2127,
  protocolVersion: LATEST_PROTOCOL_VERSION,
  serverInfo: {
    name: SERVER_NAME,
    version: SERVER_VERSION,
  },
  transport: {
    type: 'streamable-http',
    endpoint: MCP_ENDPOINT,
  },
  capabilities: {
    tools: {
      listChanged: false,
    },
  },
  authentication: {
    required: false,
    schemes: [],
  },
  tools: 'dynamic',
  instructions:
    'Read-only MCP server for Portuguese water-sports spots, current conditions, forecasts, Dawn Patrol and news.',
  _meta: {
    'surf.ventu/server-card': {
      shape: 'sep-2127 plus sep-1649 compatibility fields',
      canonicalCard: `${MCP_ENDPOINT}/server-card`,
    },
  },
} as const;
