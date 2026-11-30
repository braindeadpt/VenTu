import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callTool, InvalidToolArgumentsError } from './tools';

const ENV = { DATA_ORIGIN: 'https://ventu.test' };

function forecastRows(count: number) {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  return Array.from({ length: count }, (_, index) => {
    const time = new Date(start.getTime() + index * 3600000);
    return {
      time: time.toISOString().slice(0, 16) + '+00:00',
      waveHeight: 1.5,
      wavePeriod: 9.2,
      swellHeight: 1.3,
      swellPeriod: 8.5,
      waveDirection: 290,
      windSpeed: 5,
      windGust: 7,
      windDirection: 90,
      tideHeight: 0.4,
      waterTemp: 16.2,
    };
  });
}

const DATA: Record<string, unknown> = {
  '/data/spots-lite.json': [
    {
      slug: 'carcavelos',
      name: 'Carcavelos',
      nameEn: 'Carcavelos',
      region: 'Cascais',
      regionEn: 'Cascais',
      lat: 38.681,
      lon: -9.451,
    },
  ],
  '/data/conditions.json': {
    carcavelos: {
      waveHeight: 1.5,
      wavePeriod: 9.2,
      waveDirection: 290,
      swellHeight: 1.3,
      swellPeriod: 8.5,
      swellDirection: 290,
      windSpeed: 5,
      windDirection: 90,
      windGust: 7,
      waterTemp: 16.2,
      tideHeight: 0.4,
      tideLabel: 'Maré a Subir',
      updatedAt: '2026-11-30T10:00:00Z',
      notaV6: { t: '2026-11-30T10:00', surf: 8, bodyboard: 8, kite: 2, windsurf: 3, foil: 5 },
    },
  },
  '/data/forecasts/carcavelos.json': forecastRows(260),
  '/data/dawn-patrol.json': {
    date: '2026-11-30',
    generatedAt: '2026-11-30T05:00:00Z',
    pt: { headline: 'Hoje é dia de Carcavelos', advice: 'Vai cedo.', bestTime: '8:00' },
    en: { headline: 'Carcavelos day', advice: 'Go early.', bestTime: '8:00' },
    spots: [{ name: 'Carcavelos', slug: 'carcavelos', score: 80, verdict: 'go', ptReason: 'Excelente', enReason: 'Excellent' }],
  },
  '/data/news.json': [
    {
      title: 'Notícia de surf',
      summary: 'Resumo',
      url: 'https://example.com/news',
      publishedAt: '2026-11-30T08:00:00Z',
      source: 'Fonte',
      category: 'surf',
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url).pathname;
    if (path in DATA) {
      return new Response(JSON.stringify(DATA[path]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  });
});

describe('MCP tools', () => {
  it('list_spots returns catalog coordinates', async () => {
    const result = await callTool('list_spots', {}, ENV);
    expect(result.isError).toBe(false);
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(text).toContain('| Carcavelos | Cascais | 38.6810 | -9.4510 | `carcavelos` |');
  });

  it('list_spots falls back to spots-index coordinates while ventu-data serves legacy spots-lite', async () => {
    const originalLite = DATA['/data/spots-lite.json'];
    const hadIndex = Object.prototype.hasOwnProperty.call(DATA, '/data/spots-index.json');
    const originalIndex = DATA['/data/spots-index.json'];
    DATA['/data/spots-lite.json'] = [
      {
        slug: 'carcavelos',
        name: 'Carcavelos',
        nameEn: 'Carcavelos',
        region: 'Cascais',
        regionEn: 'Cascais',
      },
    ];
    DATA['/data/spots-index.json'] = {
      spots: [{ slug: 'carcavelos', lat: 38.681, lon: -9.451 }],
    };

    try {
      const result = await callTool('list_spots', {}, ENV);
      expect(result.isError).toBe(false);
      const text = (result.content as Array<{ text: string }>)[0].text;
      expect(text).toContain('| Carcavelos | Cascais | 38.6810 | -9.4510 | `carcavelos` |');
    } finally {
      DATA['/data/spots-lite.json'] = originalLite;
      if (hadIndex) DATA['/data/spots-index.json'] = originalIndex;
      else delete DATA['/data/spots-index.json'];
    }
  });

  it('get_conditions returns /10 scores, wave, wind and tide', async () => {
    const result = await callTool('get_conditions', { spot: 'carcavelos' }, ENV);
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(result.isError).toBe(false);
    expect(text).toContain('| Surf | 8/10 |');
    expect(text).toContain('Onda: 1.5 m @ 9.2 s');
    expect(text).toContain('Vento do modelo: 5.0 m/s (10 kt)');
    expect(text).toContain('Maré: Maré a Subir');
    expect(text).toContain('face ao nível médio do mar');
  });

  it('get_forecast clamps days to 10 and returns hourly rows', async () => {
    const result = await callTool('get_forecast', { spot: 'carcavelos', days: 99 }, ENV);
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(result.isError).toBe(false);
    expect(text).toContain('pedido 10 dia(s)');
    expect(text).toContain('Horas locais do spot');
    expect(text).toContain('| Hora | Onda | Período |');
  });

  it('get_dawn_patrol and get_news render markdown', async () => {
    const dawn = await callTool('get_dawn_patrol', {}, ENV);
    const news = await callTool('get_news', {}, ENV);
    expect((dawn.content as Array<{ text: string }>)[0].text).toContain('Hoje é dia de Carcavelos');
    expect((dawn.content as Array<{ text: string }>)[0].text).toContain('| [Carcavelos]');
    expect((news.content as Array<{ text: string }>)[0].text).toContain('[Notícia de surf](https://example.com/news)');
  });

  it('schema-invalid arguments throw InvalidToolArgumentsError', async () => {
    await expect(callTool('get_conditions', {}, ENV)).rejects.toBeInstanceOf(InvalidToolArgumentsError);
    await expect(callTool('get_conditions', { spot: 'carcavelos', days: 1 }, ENV)).rejects.toBeInstanceOf(
      InvalidToolArgumentsError,
    );
    await expect(callTool('get_forecast', { spot: 'carcavelos', days: 1.5 }, ENV)).rejects.toBeInstanceOf(
      InvalidToolArgumentsError,
    );
    await expect(callTool('get_forecast', { spot: 'bad--slug' }, ENV)).rejects.toBeInstanceOf(
      InvalidToolArgumentsError,
    );
    await expect(callTool('get_news', { extra: true }, ENV)).rejects.toBeInstanceOf(InvalidToolArgumentsError);
  });

  it('unknown validly-shaped spot is an isError tool result', async () => {
    const result = await callTool('get_conditions', { spot: 'nao-existe' }, ENV);
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toContain('Spot desconhecido');
  });
});
