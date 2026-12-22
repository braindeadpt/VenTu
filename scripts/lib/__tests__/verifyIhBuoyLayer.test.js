/**
 * Unit tests for scripts/verify-ih-buoy-layer.js — o gate do workflow que
 * falha o job quando IH_API_KEY está configurada mas a camada de ondas não
 * ficou no ih-buoys.json.
 *
 * Contrato (validado em 2026-09-02 com a key real): `getDatawellData` só
 * serve a família Datawell — a Fugro (2/1010/1011) devolve série vazia com
 * as estações vivas na OGC keyless. Logo:
 *   - FALHA só se `hasWaveData !== true` OU se NENHUMA Datawell costeira
 *     (Leixões 4, Sines 19, Faro 20, Caniçal 33) tiver `latest` fresco.
 *   - A Fugro 2 e cada Datawell individual em falta são AVISOS (não falham).
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  verifyIhBuoyLayer,
  isIhAuthRejected,
  FUGRO_2_KEY,
  FUGRO_2_FAMILY,
  DATAWELL_FAMILY,
  DATAWELL_COASTAL_BUOYS,
} = require('../../verify-ih-buoy-layer.js');

/** Estação Fugro — hoje SEM leitura esperada (família não servida por getDatawellData). */
const FUGRO_2_NO_LATEST = {
  idEst: 2,
  name: 'CSA88/2',
  family: 'fugro',
  area: 'Boia Nazaré Costeira',
  last_data: '2026-09-02T11:00:00Z',
};

/**
 * Leixões (4) / Sines (19) / Faro (20) / Caniçal (33) — boias Datawell
 * costeiras; uma fresca basta para a camada estar viva.
 */
const DATAWELL_WITH_LATEST = {
  '4': { idEst: 4, name: 'CSA92/D', family: 'datawell', area: 'Leixões', latest: { hm0: 1.01, tp: 7.7, date: '2026-09-02T10:32:15Z' } },
  '19': { idEst: 19, name: 'CSA83/1D', family: 'datawell', area: 'Sines', latest: { hm0: 0.95, tp: 6.7, date: '2026-09-02T10:26:43Z' } },
  '20': { idEst: 20, name: 'CSA82/D', family: 'datawell', area: 'Faro', latest: { hm0: 0.5, tp: 7.1, date: '2026-09-02T10:25:21Z' } },
  '33': { idEst: 33, name: 'CSA94', family: 'datawell', area: 'Caniçal', latest: { hm0: 0.92, tp: 7.1, date: '2026-09-02T10:29:57Z' } },
};

/** Ficheiro keyed típico: estação 2 catalogada SEM latest (realidade de hoje). */
const keyedFile = (station2 = FUGRO_2_NO_LATEST, stationOverrides = {}) => ({
  stations: {
    '1': { idEst: 1, family: 'datawell' },
    [FUGRO_2_KEY]: station2,
    ...DATAWELL_WITH_LATEST,
    ...stationOverrides,
  },
  spotMapping: {},
  apiKeyConfigured: true,
  hasWaveData: true,
});

const stripLatest = (entries) =>
  Object.fromEntries(
    Object.entries(entries).map(([k, v]) => [k, { ...v, latest: undefined }]),
  );

describe('verifyIhBuoyLayer', () => {
  it('PASS: cenário real de 2026-09-02 — Datawell frescas, Fugro 2 sem latest → aviso, exit ok', () => {
    const { ok, problems, warnings, freshDatawell } = verifyIhBuoyLayer(keyedFile());
    expect(ok).toBe(true);
    expect(problems).toEqual([]);
    // A Fugro não é servida por getDatawellData → aviso, não falha.
    expect(warnings.some((w) => w.includes('Fugro') && w.includes('sem leitura'))).toBe(true);
    expect(freshDatawell.map((d) => d.key)).toEqual(['4', '19', '20', '33']);
  });

  it('PASS: hm0 = 0 (mar chato) é uma leitura válida — só exige finito', () => {
    const { ok } = verifyIhBuoyLayer(
      keyedFile(FUGRO_2_NO_LATEST, {
        '20': { ...DATAWELL_WITH_LATEST['20'], latest: { ...DATAWELL_WITH_LATEST['20'].latest, hm0: 0 } },
      }),
    );
    expect(ok).toBe(true);
  });

  it('PASS com avisos: Faro (20) em baixo, as outras três frescas → exit ok', () => {
    const { ok, problems, warnings } = verifyIhBuoyLayer(
      keyedFile(FUGRO_2_NO_LATEST, stripLatest({ '20': DATAWELL_WITH_LATEST['20'] })),
    );
    expect(ok).toBe(true);
    expect(problems).toEqual([]);
    expect(warnings.some((w) => w.includes('Faro') && w.includes('estação 20'))).toBe(true);
    expect(warnings.filter((w) => w.includes('AVISO Datawell')).length).toBe(1);
  });

  it('PASS: só uma Datawell fresca basta (Leixões 4) — as outras são avisos', () => {
    const { ok, warnings } = verifyIhBuoyLayer(
      keyedFile(FUGRO_2_NO_LATEST, {
        '19': { ...DATAWELL_WITH_LATEST['19'], latest: undefined },
        '20': { ...DATAWELL_WITH_LATEST['20'], latest: undefined },
        '33': { ...DATAWELL_WITH_LATEST['33'], latest: undefined },
      }),
    );
    expect(ok).toBe(true);
    const datawellWarnings = warnings.filter((w) => w.includes('AVISO Datawell'));
    expect(datawellWarnings.length).toBe(3);
  });

  it('FAIL: hasWaveData false (key aceite mas sem séries de onda)', () => {
    const { ok, problems } = verifyIhBuoyLayer({ ...keyedFile(), hasWaveData: false });
    expect(ok).toBe(false);
    expect(problems.join('\n')).toContain('hasWaveData=false');
  });

  it('FAIL: nenhuma Datawell fresca com a key activa — a camada não está a funcionar', () => {
    const { ok, problems } = verifyIhBuoyLayer(
      keyedFile(FUGRO_2_NO_LATEST, stripLatest(DATAWELL_WITH_LATEST)),
    );
    expect(ok).toBe(false);
    expect(problems.join('\n')).toContain(
      'Nenhuma boia Datawell costeira (Leixões 4, Sines 19, Faro 20, Caniçal 33) tem leitura fresca',
    );
  });

  it('FAIL: payload sem stations com key activa (nenhuma boia fresca contável)', () => {
    const { ok, problems } = verifyIhBuoyLayer({ ...keyedFile(), stations: undefined });
    expect(ok).toBe(false);
    expect(problems.join('\n')).toContain('Nenhuma boia Datawell costeira');
  });

  it('AVISO (não falha): estação 2 ausente do catálogo', () => {
    const { ok, warnings } = verifyIhBuoyLayer(keyedFile(FUGRO_2_NO_LATEST, { '2': undefined }));
    // '2': undefined põe a estação fora do catálogo; as Datawell continuam frescas.
    expect(ok).toBe(true);
    expect(warnings.some((w) => w.includes('AVISO Fugro') && w.includes('2'))).toBe(true);
  });

  it('AVISO (não falha): estação 2 com family errada', () => {
    const { ok, warnings } = verifyIhBuoyLayer(
      keyedFile({ ...FUGRO_2_NO_LATEST, family: 'datawell' }),
    );
    expect(ok).toBe(true);
    expect(warnings.some((w) => w.includes("family 'datawell'"))).toBe(true);
  });

  it('AVISO (não falha): Datawell com family errada ou ausente do catálogo, se houver ≥1 fresca', () => {
    const { ok, warnings } = verifyIhBuoyLayer(
      keyedFile(FUGRO_2_NO_LATEST, {
        '19': { idEst: 19, name: 'CSA83/1D', family: 'fugro', area: 'Sines', latest: { hm0: 2.1 } },
        '33': undefined,
      }),
    );
    expect(ok).toBe(true);
    expect(warnings.some((w) => w.includes("station 19") || w.includes("estação 19"))).toBe(true);
    expect(warnings.some((w) => w.includes('Caniçal') && w.includes('estação 33'))).toBe(true);
  });

  it('keyless (hasWaveData false) NÃO adiciona avisos Datawell/Fugro — só o hasWaveData falha', () => {
    const data = keyedFile();
    delete data.stations['4'].latest;
    delete data.stations['19'].latest;
    delete data.stations['20'].latest;
    delete data.stations['33'].latest;
    const { ok, problems, warnings } = verifyIhBuoyLayer({ ...data, hasWaveData: false });
    expect(ok).toBe(false);
    expect(problems.join('\n')).toContain('hasWaveData=false');
    expect(problems.join('\n')).not.toContain('Nenhuma boia Datawell');
    expect(warnings).toEqual([]);
  });

  it('FAIL: payload null/ilegível (nunca rebenta — devolve problemas)', () => {
    expect(verifyIhBuoyLayer(null).ok).toBe(false);
    expect(verifyIhBuoyLayer(undefined).ok).toBe(false);
  });

  it('constantes do gate: Fugro 2 (fugro) + Leixões/Sines/Faro/Caniçal (datawell)', () => {
    expect(FUGRO_2_KEY).toBe('2');
    expect(FUGRO_2_FAMILY).toBe('fugro');
    expect(DATAWELL_FAMILY).toBe('datawell');
    expect(DATAWELL_COASTAL_BUOYS.map((b) => b.key)).toEqual(['4', '19', '20', '33']);
  });
});
// ── Regra 4: outage IH a montante (incidente 2026-10-23, HTTP 500) ──────────
describe('verifyIhBuoyLayer — outage a montante (waveFetchStatus upstream-outage)', () => {
  const { isUpstreamOutage } = require('../../verify-ih-buoy-layer.js');
  const NOW = Date.UTC(2026, 9, 23, 17, 0);
  const iso = (h) => new Date(NOW - h * 3_600_000).toISOString();
  const outageFile = (over = {}) => ({
    apiKeyConfigured: true,
    hasWaveData: true,
    waveFetchStatus: 'upstream-outage',
    stations: {
      4: { idEst: 4, name: 'CSA92/D', family: DATAWELL_FAMILY, status: 'active', latest: { date: iso(4.5), hm0: 4.51 } },
    },
    upstreamOutage: {
      scope: 'wave',
      since: iso(0.5),
      keptReadings: 1,
      newestKeptReadingAt: iso(4.5),
      failures: [4, 19, 20, 33, 86].map((idEst) => ({ idEst, status: 500, error: `HTTP 500 for buoy ${idEst}`, transient: true })),
    },
    ...over,
  });

  it('não falha: ok=true, outage=true, um aviso com HTTP 500 e a idade da leitura mantida', () => {
    const r = verifyIhBuoyLayer(outageFile(), NOW);
    expect(r.ok).toBe(true);
    expect(r.outage).toBe(true);
    expect(r.problems).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('HTTP 500');
    expect(r.warnings[0]).toContain('NÃO frescas');
    expect(r.warnings[0]).toContain('~4.5 h');
  });

  it('leituras mantidas NUNCA contam como Datawell frescas', () => {
    const r = verifyIhBuoyLayer(outageFile(), NOW);
    expect(r.freshDatawell).toEqual([]);
    expect(r.datawell.every((d) => d.ok === false && d.reason === 'upstream-outage')).toBe(true);
  });

  it('outage sem leituras (hasWaveData=false) continua a não falhar', () => {
    const r = verifyIhBuoyLayer(
      outageFile({ hasWaveData: false, stations: {}, upstreamOutage: { ...outageFile().upstreamOutage, keptReadings: 0, newestKeptReadingAt: null } }),
      NOW,
    );
    expect(r.ok).toBe(true);
    expect(r.warnings[0]).toContain('sem leituras anteriores');
  });

  it('a flag exige os dois marcadores — sem o bloco upstreamOutage volta às regras normais (falha)', () => {
    expect(isUpstreamOutage({ waveFetchStatus: 'upstream-outage' })).toBe(false);
    expect(isUpstreamOutage({ upstreamOutage: {} })).toBe(false);
    const r = verifyIhBuoyLayer({ apiKeyConfigured: true, hasWaveData: false, waveFetchStatus: 'upstream-outage', stations: {} }, NOW);
    expect(r.ok).toBe(false);
  });

  it("2xx sem séries ('empty') continua a FALHAR", () => {
    const r = verifyIhBuoyLayer({ apiKeyConfigured: true, hasWaveData: false, waveFetchStatus: 'empty', stations: {} }, NOW);
    expect(r.ok).toBe(false);
    expect(r.outage).toBe(false);
    expect(r.problems[0]).toContain('hasWaveData=false');
  });
});
describe('verifyIhBuoyLayer — key rejeitada (waveFetchStatus auth + apiKeyStatus unauthorized)', () => {
  const authFile = (over = {}) => ({
    apiKeyConfigured: true,
    hasWaveData: false,
    waveFetchStatus: 'auth',
    apiKeyStatus: 'unauthorized',
    authError: { status: 403, at: '2026-10-24T09:00:00Z' },
    stations: { 4: { idEst: 4, name: 'CSA92/D', family: 'datawell', status: 'active' } },
    ...over,
  });

  it('degrada graciosamente: ok=true, authRejected=true, sem problems, aviso com HTTP 403', () => {
    const data = authFile();
    expect(isIhAuthRejected(data)).toBe(true);
    const r = verifyIhBuoyLayer(data);
    expect(r.ok).toBe(true);
    expect(r.authRejected).toBe(true);
    expect(r.outage).toBe(false);
    expect(r.problems).toEqual([]);
    expect(r.warnings.some((w) => w.includes('403'))).toBe(true);
    expect(r.warnings[0]).toContain('modo degradado');
    expect(r.warnings[0]).toContain('2026-10-24T09:00:00Z');
    expect(r.datawell.every((dd) => dd.ok === false && dd.reason === 'auth-rejected')).toBe(true);
    expect(r.freshDatawell).toEqual([]);
  });

  it('payload incompleto (auth SEM apiKeyStatus unauthorized) → isIhAuthRejected false e falha normal', () => {
    const data = authFile({ apiKeyStatus: undefined, authError: undefined });
    expect(isIhAuthRejected(data)).toBe(false);
    const r = verifyIhBuoyLayer(data);
    expect(r.ok).toBe(false);
    expect(r.authRejected).toBe(false);
    expect(r.problems[0]).toContain('hasWaveData=false');
  });
});
