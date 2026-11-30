import { fetchDataJson, isRecord } from './data';
import type { Env } from './config';

export class InvalidToolArgumentsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidToolArgumentsError';
  }
}

export class ToolExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolExecutionError';
  }
}

interface SpotLite {
  slug: string;
  name: string;
  nameEn?: string;
  region: string;
  regionEn?: string;
  lat?: number;
  lon?: number;
}

interface SpotIndexEntry {
  slug?: unknown;
  lat?: unknown;
  lon?: unknown;
}

interface CatalogSpot extends SpotLite {
  lat?: number;
  lon?: number;
}

const SPORT_LABELS: Array<[string, string]> = [
  ['surf', 'Surf'],
  ['bodyboard', 'Bodyboard'],
  ['kite', 'Kitesurf'],
  ['windsurf', 'Windsurf'],
  ['foil', 'Foil'],
];

const EMPTY_OBJECT_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const;

export const MCP_TOOLS = [
  {
    name: 'list_spots',
    title: 'List VenTu spots',
    description:
      'List the VenTu catalog of Portuguese water-sports spots with name, region, coordinates and slug.',
    inputSchema: EMPTY_OBJECT_SCHEMA,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'get_conditions',
    title: 'Get current conditions',
    description:
      'Get current sport scores (/10), wave, wind, tide and water conditions for one VenTu spot slug.',
    inputSchema: {
      type: 'object',
      properties: {
        spot: {
          type: 'string',
          maxLength: 80,
          pattern: '^[a-z0-9][a-z0-9-]{0,79}$',
          description: 'Spot slug from list_spots, for example "carcavelos" or "guincho".',
        },
      },
      required: ['spot'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'get_forecast',
    title: 'Get spot forecast',
    description:
      'Get the hourly marine and weather forecast for one VenTu spot slug. Days are clamped to 1-10; current feeds usually contain 7 days.',
    inputSchema: {
      type: 'object',
      properties: {
        spot: {
          type: 'string',
          maxLength: 80,
          pattern: '^[a-z0-9][a-z0-9-]{0,79}$',
          description: 'Spot slug from list_spots, for example "carcavelos" or "guincho".',
        },
        days: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 3,
          description: 'Number of days to return (clamped to 1-10; default 3).',
        },
      },
      required: ['spot'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'get_dawn_patrol',
    title: 'Get Dawn Patrol',
    description: 'Get the latest VenTu Dawn Patrol morning report, in Portuguese and English.',
    inputSchema: EMPTY_OBJECT_SCHEMA,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'get_news',
    title: 'Get water-sports news',
    description: 'Get the latest curated surf, kitesurf and water-sports news published by VenTu.',
    inputSchema: EMPTY_OBJECT_SCHEMA,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
] as const;

function escapeMd(value: unknown): string {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function fmtNumber(value: unknown, digits = 1, suffix = ''): string {
  const n = numberOrNull(value);
  if (n === null) return '—';
  return `${n.toFixed(digits)}${suffix}`;
}

function fmtInteger(value: unknown, suffix = ''): string {
  const n = numberOrNull(value);
  if (n === null) return '—';
  return `${Math.round(n)}${suffix}`;
}

function msToKt(ms: number): number {
  return ms * 1.94384;
}

function fmtWindMs(value: unknown): string {
  const n = numberOrNull(value);
  if (n === null) return '—';
  return `${n.toFixed(1)} m/s (${Math.round(msToKt(n))} kt)`;
}

function cardinal(deg: number | null): string {
  if (deg === null) return '';
  const directions = [
    'N',
    'NNE',
    'NE',
    'ENE',
    'E',
    'ESE',
    'SE',
    'SSE',
    'S',
    'SSW',
    'SW',
    'WSW',
    'W',
    'WNW',
    'NW',
    'NNW',
  ];
  return directions[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

function fmtDirection(value: unknown): string {
  const n = numberOrNull(value);
  if (n === null) return '—';
  const card = cardinal(n);
  return card ? `${Math.round(n)}° ${card}` : `${Math.round(n)}°`;
}

function toSpotLite(value: unknown): SpotLite | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.slug !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.region !== 'string'
  ) {
    return null;
  }
  return {
    slug: value.slug,
    name: value.name,
    nameEn: typeof value.nameEn === 'string' ? value.nameEn : undefined,
    region: value.region,
    regionEn: typeof value.regionEn === 'string' ? value.regionEn : undefined,
    lat: numberOrNull(value.lat) ?? undefined,
    lon: numberOrNull(value.lon) ?? undefined,
  };
}

async function loadCatalog(env: Env, ctx?: ExecutionContext): Promise<CatalogSpot[]> {
  const raw = await fetchDataJson('/data/spots-lite.json', env, ctx, 3600);
  if (!Array.isArray(raw)) {
    throw new ToolExecutionError('spots-lite.json não é uma lista');
  }

  const spots = raw.map(toSpotLite).filter((spot): spot is SpotLite => spot !== null);
  if (!spots.length) {
    throw new ToolExecutionError('spots-lite.json não contém spots válidos');
  }

  // The historical spots-lite contract did not carry coordinates. New builds
  // do; the spots-index fallback keeps the worker correct if it is enabled
  // before the regenerated lite feed reaches production.
  if (spots.some((spot) => typeof spot.lat !== 'number' || typeof spot.lon !== 'number')) {
    try {
      const indexRaw = await fetchDataJson('/data/spots-index.json', env, ctx, 3600);
      const indexSpots = isRecord(indexRaw) && Array.isArray(indexRaw.spots) ? indexRaw.spots : [];
      const coordinates = new Map<string, { lat: number; lon: number }>();
      for (const entry of indexSpots as SpotIndexEntry[]) {
        if (typeof entry?.slug !== 'string') continue;
        const lat = numberOrNull(entry.lat);
        const lon = numberOrNull(entry.lon);
        if (lat !== null && lon !== null) coordinates.set(entry.slug, { lat, lon });
      }
      return spots.map((spot) => ({ ...spot, ...coordinates.get(spot.slug) }));
    } catch {
      return spots;
    }
  }

  return spots;
}

function assertEmptyArguments(args: unknown, toolName: string): void {
  if (args === undefined || args === null) return;
  if (!isRecord(args) || Object.keys(args).length > 0) {
    throw new InvalidToolArgumentsError(`${toolName} does not accept arguments`);
  }
}

function assertOnlyKeys(args: Record<string, unknown>, allowed: string[], toolName: string): void {
  const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new InvalidToolArgumentsError(`${toolName} received unknown argument(s): ${unknown.join(', ')}`);
  }
}

function parseSpotArguments(args: unknown, toolName: string, extraKeys: string[] = []): string {
  if (!isRecord(args)) throw new InvalidToolArgumentsError(`${toolName} arguments must be an object`);
  assertOnlyKeys(args, ['spot', ...extraKeys], toolName);
  if (typeof args.spot !== 'string' || !args.spot.trim()) {
    throw new InvalidToolArgumentsError(`${toolName} requires a non-empty string argument "spot"`);
  }
  const slug = args.spot.trim();
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug) || slug.includes('--')) {
    throw new InvalidToolArgumentsError('spot must be a valid lowercase slug');
  }
  return slug;
}

function parseForecastArguments(args: unknown): { spot: string; days: number } {
  const spot = parseSpotArguments(args, 'get_forecast', ['days']);
  const object = args as Record<string, unknown>;
  let days = 3;
  if (object.days !== undefined) {
    if (typeof object.days !== 'number' || !Number.isInteger(object.days)) {
      throw new InvalidToolArgumentsError('days must be an integer');
    }
    days = Math.max(1, Math.min(10, object.days));
  }
  return { spot, days };
}

function requireSpot(slug: string, catalog: CatalogSpot[]): CatalogSpot {
  const spot = catalog.find((entry) => entry.slug === slug);
  if (!spot) {
    throw new ToolExecutionError(
      `Spot desconhecido: "${slug}". Usa list_spots para obter slugs válidos.`,
    );
  }
  return spot;
}

function renderListSpots(spots: CatalogSpot[]): string {
  const lines = [
    '# Catálogo de spots VenTu',
    '',
    `Fonte: https://ventu.surf/data/spots-lite.json · ${spots.length} spots`,
    '',
    '| Spot | Região | Latitude | Longitude | Slug |',
    '|---|---:|---:|---:|---|',
  ];
  for (const spot of spots) {
    const name =
      spot.nameEn && spot.nameEn !== spot.name ? `${spot.name} / ${spot.nameEn}` : spot.name;
    lines.push(
      `| ${escapeMd(name)} | ${escapeMd(spot.region)} | ${fmtNumber(spot.lat, 4)} | ${fmtNumber(spot.lon, 4)} | \`${spot.slug}\` |`,
    );
  }
  return lines.join('\n');
}

function renderScores(notaV6: unknown): string[] {
  if (!isRecord(notaV6)) return ['Scores /10: indisponíveis'];
  const lines = [
    `## Scores atuais (/10)${typeof notaV6.t === 'string' ? ` — hora de referência ${escapeMd(notaV6.t)} (Europa/Lisboa)` : ''}`,
    '',
    '| Modalidade | Nota |',
    '|---|---:|',
  ];
  for (const [key, label] of SPORT_LABELS) {
    const value = numberOrNull(notaV6[key]);
    lines.push(`| ${label} | ${value === null ? '—' : `${Math.round(value)}/10`} |`);
  }
  lines.push('', 'Nota: `—` significa noite ou falta de dados, não zero operacional.');
  return lines;
}

function renderConditions(spot: CatalogSpot, conditions: unknown): string {
  if (!isRecord(conditions)) throw new ToolExecutionError(`conditions.json não tem dados para ${spot.slug}`);
  const observed = isRecord(conditions.observed) ? conditions.observed : null;
  const waterQuality = isRecord(conditions.waterQuality) ? conditions.waterQuality : null;

  const lines = [
    `# Condições — ${escapeMd(spot.name)}`,
    '',
    `Fonte: https://ventu.surf/data/conditions.json · slug \`${spot.slug}\` · atualizado ${escapeMd(conditions.updatedAt ?? '—')}`,
    '',
    ...renderScores(conditions.notaV6),
    '',
    '## Mar e vento',
    '',
    `- Onda: ${fmtNumber(conditions.waveHeight, 1, ' m')} @ ${fmtNumber(conditions.wavePeriod, 1, ' s')}, direção ${fmtDirection(conditions.waveDirection)}`,
    `- Swell: ${fmtNumber(conditions.swellHeight, 1, ' m')} @ ${fmtNumber(conditions.swellPeriod, 1, ' s')}, direção ${fmtDirection(conditions.swellDirection)}`,
    `- Vento do modelo: ${fmtWindMs(conditions.windSpeed)}, direção ${fmtDirection(conditions.windDirection)}, rajada ${fmtWindMs(conditions.windGust)}`,
    `- Água: ${fmtNumber(conditions.waterTemp, 1, ' °C')}`,
    `- Corrente: ${fmtNumber(conditions.currentSpeed, 2, ' m/s')}, direção ${fmtDirection(conditions.currentDir)}`,
    `- Maré: ${escapeMd(conditions.tideLabel ?? conditions.tideStatus ?? '—')} (${fmtNumber(conditions.tideHeight, 2, ' m')} face ao nível médio do mar)`,
  ];

  if (observed) {
    lines.push(
      `- Vento observado: ${fmtInteger(observed.windSpeedKt, ' kt')} ${escapeMd(observed.windCardinal ?? '')} em ${escapeMd(observed.stationName ?? 'estação')} (${fmtNumber(observed.distanceKm, 1, ' km')}, ${escapeMd(observed.observedAt ?? '—')}, fonte ${escapeMd(observed.source ?? '—')})`,
    );
  }

  if (waterQuality) {
    lines.push(
      `- Qualidade da água: ${escapeMd(waterQuality.adviceTitlePt ?? '—')} (${escapeMd(waterQuality.beach ?? 'praia')})`,
    );
  }

  if (typeof conditions.confidence === 'string') {
    lines.push(`- Confiança do modelo: ${escapeMd(conditions.confidence)}`);
  }

  return lines.join('\n');
}

function parseForecastRows(raw: unknown, slug: string): Record<string, unknown>[] {
  if (!Array.isArray(raw)) {
    throw new ToolExecutionError(`Forecast de ${slug} não é uma série horária`);
  }
  return raw.filter((row): row is Record<string, unknown> => isRecord(row) && typeof row.time === 'string');
}

function renderForecast(spot: CatalogSpot, raw: unknown, days: number, now = new Date()): string {
  const allRows = parseForecastRows(raw, spot.slug);
  if (!allRows.length) throw new ToolExecutionError(`Forecast de ${spot.slug} está vazio`);

  const hourFloor = new Date(now);
  hourFloor.setMinutes(0, 0, 0);
  const floorMs = hourFloor.getTime();
  let rows = allRows.filter((row) => Date.parse(String(row.time)) >= floorMs);
  let staleNote = '';
  if (!rows.length) {
    rows = allRows;
    staleNote =
      '\n> A série parece estar fora da janela temporal atual; mostra-se o início do ficheiro para diagnóstico.\n';
  }
  rows = rows.slice(0, days * 24);

  const lines = [
    `# Previsão — ${escapeMd(spot.name)}`,
    '',
    `Fonte: https://ventu.surf/data/forecasts/${spot.slug}.json · ${rows.length} horas mostradas · pedido ${days} dia(s)`,
    staleNote,
    'Horas locais do spot tal como publicadas, com o offset UTC explícito em cada linha. Vento em m/s, com conversão aproximada para nós.',
    '',
    '| Hora | Onda | Período | Swell | Dir. onda | Vento | Rajada | Dir. vento | Maré | Água |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const row of rows) {
    lines.push(
      `| ${escapeMd(row.time)} | ${fmtNumber(row.waveHeight, 1, ' m')} | ${fmtNumber(row.wavePeriod, 1, ' s')} | ${fmtNumber(row.swellHeight, 1, ' m')} | ${fmtDirection(row.waveDirection)} | ${fmtWindMs(row.windSpeed)} | ${fmtWindMs(row.windGust)} | ${fmtDirection(row.windDirection)} | ${fmtNumber(row.tideHeight, 2, ' m')} | ${fmtNumber(row.waterTemp, 1, ' °C')} |`,
    );
  }
  return lines.join('\n');
}

function renderDawnPatrol(raw: unknown): string {
  if (!isRecord(raw)) throw new ToolExecutionError('dawn-patrol.json tem formato inválido');
  const pt = isRecord(raw.pt) ? raw.pt : {};
  const en = isRecord(raw.en) ? raw.en : {};
  const spots = Array.isArray(raw.spots) ? raw.spots.filter(isRecord) : [];
  const scoreOut = (value: unknown) => {
    const score = numberOrNull(value);
    return score === null ? '—' : `${Math.round(score / 10)}/10`;
  };

  const lines = [
    '# Dawn Patrol VenTu',
    '',
    `Data: ${escapeMd(raw.date ?? '—')} · gerado ${escapeMd(raw.generatedAt ?? '—')}`,
    '',
    `## Português`,
    '',
    `**${escapeMd(pt.headline ?? 'Sem headline')}**`,
    '',
    escapeMd(pt.advice ?? ''),
    '',
    `- Melhor hora: ${escapeMd(pt.bestTime ?? '—')}`,
    `- Fato: ${escapeMd(pt.wetsuit ?? '—')}`,
    `- Crowd: ${escapeMd(pt.crowdTip ?? '—')}`,
    `- Lua/maré: ${escapeMd(pt.moonTideLine ?? '—')}`,
    '',
    '## English',
    '',
    `**${escapeMd(en.headline ?? 'No headline')}**`,
    '',
    escapeMd(en.advice ?? ''),
    '',
    `- Best time: ${escapeMd(en.bestTime ?? '—')}`,
    `- Wetsuit: ${escapeMd(en.wetsuit ?? '—')}`,
    `- Crowd: ${escapeMd(en.crowdTip ?? '—')}`,
    `- Moon/tide: ${escapeMd(en.moonTideLine ?? '—')}`,
    '',
    '## Spots destacados',
    '',
    '| Spot | Score | Veredicto | PT | EN |',
    '|---|---:|---|---|---|',
  ];

  for (const spot of spots) {
    const slug = typeof spot.slug === 'string' ? `https://ventu.surf/pt/spots/${spot.slug}/` : '';
    const name = escapeMd(spot.name ?? spot.slug ?? '—');
    lines.push(
      `| ${slug ? `[${name}](${slug})` : name} | ${scoreOut(spot.score)} | ${escapeMd(spot.verdict ?? '—')} | ${escapeMd(spot.ptReason ?? '')} | ${escapeMd(spot.enReason ?? '')} |`,
    );
  }
  return lines.join('\n');
}

function renderNews(raw: unknown): string {
  if (!Array.isArray(raw)) throw new ToolExecutionError('news.json não é uma lista');
  const items = raw
    .filter(isRecord)
    .sort((a, b) => Date.parse(String(b.publishedAt ?? '')) - Date.parse(String(a.publishedAt ?? '')))
    .slice(0, 10);

  const lines = [
    '# Notícias VenTu',
    '',
    'Fonte: https://ventu.surf/data/news.json · 10 itens mais recentes',
    '',
  ];

  for (const item of items) {
    const title = escapeMd(item.title ?? item.titleEn ?? 'Sem título');
    const url = typeof item.url === 'string' && /^https?:\/\//.test(item.url) ? item.url : '';
    lines.push(`## ${url ? `[${title}](${url})` : title}`);
    lines.push('');
    lines.push(
      `_${escapeMd(item.source ?? 'fonte')} · ${escapeMd(item.publishedAt ?? '—')} · ${escapeMd(item.category ?? item.defaultCategory ?? 'geral')}_`,
    );
    const summary = typeof item.summary === 'string' ? item.summary : item.summaryEn;
    if (typeof summary === 'string' && summary.trim()) {
      lines.push('', escapeMd(summary));
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

async function executeTool(
  name: string,
  args: unknown,
  env: Env,
  ctx?: ExecutionContext,
): Promise<string> {
  switch (name) {
    case 'list_spots': {
      assertEmptyArguments(args, name);
      return renderListSpots(await loadCatalog(env, ctx));
    }
    case 'get_conditions': {
      if (!isRecord(args)) throw new InvalidToolArgumentsError('get_conditions arguments must be an object');
      assertOnlyKeys(args, ['spot'], name);
      const slug = parseSpotArguments(args, name);
      const catalog = await loadCatalog(env, ctx);
      const spot = requireSpot(slug, catalog);
      const conditionsBySpot = await fetchDataJson('/data/conditions.json', env, ctx, 300);
      if (!isRecord(conditionsBySpot)) throw new ToolExecutionError('conditions.json tem formato inválido');
      return renderConditions(spot, conditionsBySpot[slug]);
    }
    case 'get_forecast': {
      const { spot: slug, days } = parseForecastArguments(args);
      const catalog = await loadCatalog(env, ctx);
      const spot = requireSpot(slug, catalog);
      const forecast = await fetchDataJson(`/data/forecasts/${slug}.json`, env, ctx, 1800);
      return renderForecast(spot, forecast, days);
    }
    case 'get_dawn_patrol': {
      assertEmptyArguments(args, name);
      return renderDawnPatrol(await fetchDataJson('/data/dawn-patrol.json', env, ctx, 3600));
    }
    case 'get_news': {
      assertEmptyArguments(args, name);
      return renderNews(await fetchDataJson('/data/news.json', env, ctx, 3600));
    }
    default:
      throw new InvalidToolArgumentsError(`Unknown tool: ${name}`);
  }
}

/**
 * Executes a tool and returns the MCP CallToolResult shape. Input/schema
 * problems are deliberately thrown so the JSON-RPC layer can answer -32602;
 * runtime/upstream problems become isError tool results, as the MCP spec
 * distinguishes tool execution failure from protocol failure.
 */
export async function callTool(
  name: string,
  args: unknown,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Record<string, unknown>> {
  try {
    const markdown = await executeTool(name, args, env, ctx);
    return {
      content: [{ type: 'text', text: markdown }],
      isError: false,
    };
  } catch (error) {
    if (error instanceof InvalidToolArgumentsError) throw error;
    const message = error instanceof Error ? error.message : 'Erro desconhecido';
    return {
      content: [{ type: 'text', text: `Erro ao executar ${name}: ${message}` }],
      isError: true,
    };
  }
}
