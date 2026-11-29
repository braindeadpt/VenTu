/**
 * Testes unitários do Smart Default (Opção B) e do sinal discreto da outra modalidade
 * na Home v6 (`src/lib/home/smartDefault.ts`).
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { criarModelo, COSTA_V6, type Modelo, type SpotHome } from '@/lib/home/homeV6';
import { estadoHome } from '@/lib/home/estadoHome';
import { escolherModalidadeInicial, outraModalidadeDisponivel } from '@/lib/home/smartDefault';
import { editorialDe, spotModalidadeDe } from '@/lib/spotEditorial';
import { spots as TODOS } from '@/lib/spots';
import { DA } from '@/lib/modalidades';
import { homeV6Copy } from '@/lib/translations/homeV6';
import { locales } from '@/lib/i18n';
import type { HoraSpot } from '@/lib/horaSpot';

const RAIZ = path.resolve(__dirname, '../../../..');
const html = fs.readFileSync(path.join(RAIZ, 'docs/design/maquetes/v6-atlantico/index.html'), 'utf8');
const D = JSON.parse(/<script id="dados" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]);

type MSpot = { id: string; h: Record<string, unknown[]> };
const NH = D.spots[0].h.w.length as number;
const T0 = D.meta.inicio as string;
const tDe = (i: number) => {
  const d = new Date(Date.UTC(+T0.slice(0, 4), +T0.slice(5, 7) - 1, +T0.slice(8, 10), i));
  return d.toISOString().slice(0, 16);
};
const horasDe = (sp: MSpot): HoraSpot[] =>
  Array.from({ length: NH }, (_, i) => {
    const o: Record<string, unknown> = { t: tDe(i) };
    for (const k of Object.keys(sp.h)) o[k] = sp.h[k][i];
    return o as unknown as HoraSpot;
  });

const SPOTS_BASE: SpotHome[] = COSTA_V6.spots.map((c) => {
  const m = (D.spots as MSpot[]).find((s) => s.id === c.maqueteId)!;
  const site = TODOS.find((s) => s.id === c.id)!;
  return { ...c, lat: site.lat, lon: site.lon, sp: spotModalidadeDe(editorialDe(site)), h: horasDe(m) };
});

const AGORA = Math.round((Date.parse(D.meta.agora + ':00Z') - Date.parse(T0 + ':00Z')) / 36e5);
const NOITE = AGORA + 8; // 22h — «Noite», dados = bloco seguinte (1-manha)

function modeloCom(transform: (h: HoraSpot, idx: number, sp: SpotHome) => HoraSpot): Modelo {
  return criarModelo(
    SPOTS_BASE.map((sp) => ({
      ...sp,
      h: sp.h.map((h, i) => transform(h, i, sp)),
    })),
  );
}

/** Vento calmo (~3 kt) e swell limpo: kite < 5, surf >= 5. */
const modeloSoSurf = () =>
  modeloCom((h) => ({
    ...h,
    w: 3,
    g: 4,
    hs: 1.5,
    tp: 13,
    sd: 300,
    rain: 0,
  }));

/** Vento calmo (~2 kt) e mar flat (0.1 m): kite < 5 e surf < 5. */
const modeloNenhum = () =>
  modeloCom((h) => ({
    ...h,
    w: 2,
    g: 3,
    hs: 0.1,
    tp: 5,
    rain: 0,
  }));

/** Vento bom da maquete + mar flat (0.1 m): kite >= 5 e surf < 5. */
const modeloSoKite = () =>
  modeloCom((h) => ({
    ...h,
    hs: 0.1,
    tp: 5,
  }));

describe('escolherModalidadeInicial — Smart Default (Opção B)', () => {
  it('kite < 5 e surf >= 5 → escolhe surf', () => {
    const M = modeloSoSurf();
    expect(estadoHome(M, 'kite', AGORA, null).top[0]?.n).toBeLessThan(DA);
    expect(estadoHome(M, 'surf', AGORA, null).top[0]?.n).toBeGreaterThanOrEqual(DA);
    expect(escolherModalidadeInicial(M, AGORA)).toBe('surf');
  });

  it('kite >= 5 e surf >= 5 (maquete normal) → mantém kite', () => {
    const M = criarModelo(SPOTS_BASE);
    expect(estadoHome(M, 'kite', AGORA, null).top[0]?.n).toBeGreaterThanOrEqual(DA);
    expect(estadoHome(M, 'surf', AGORA, null).top[0]?.n).toBeGreaterThanOrEqual(DA);
    expect(escolherModalidadeInicial(M, AGORA)).toBe('kite');
  });

  it('kite < 5 e surf < 5 → mantém kite', () => {
    const M = modeloNenhum();
    expect(estadoHome(M, 'kite', AGORA, null).top[0]?.n).toBeLessThan(DA);
    expect(estadoHome(M, 'surf', AGORA, null).top[0]?.n).toBeLessThan(DA);
    expect(escolherModalidadeInicial(M, AGORA)).toBe('kite');
  });

  it('kite >= 5 e surf < 5 → mantém kite', () => {
    const M = modeloSoKite();
    expect(estadoHome(M, 'kite', AGORA, null).top[0]?.n).toBeGreaterThanOrEqual(DA);
    expect(estadoHome(M, 'surf', AGORA, null).top[0]?.n).toBeLessThan(DA);
    expect(escolherModalidadeInicial(M, AGORA)).toBe('kite');
  });

  it('noite: avalia pelo próximo bloco (dados = 1-manha) — kite < 5 e surf >= 5 → escolhe surf', () => {
    const M = modeloSoSurf();
    const eKite = estadoHome(M, 'kite', NOITE, null);
    const eSurf = estadoHome(M, 'surf', NOITE, null);
    expect(eKite.noite).toBe(true);
    expect(eKite.dados?.id).toBe('1-manha');
    expect(eKite.top[0]?.n).toBeLessThan(DA);
    expect(eSurf.top[0]?.n).toBeGreaterThanOrEqual(DA);
    expect(escolherModalidadeInicial(M, NOITE)).toBe('surf');
  });

  it('noite na maquete normal: amanhã manhã kite = 9 (>= 5) → mantém kite', () => {
    const M = criarModelo(SPOTS_BASE);
    const eKite = estadoHome(M, 'kite', NOITE, null);
    expect(eKite.noite).toBe(true);
    expect(eKite.dados?.id).toBe('1-manha');
    expect(eKite.top[0]?.n).toBeGreaterThanOrEqual(DA);
    expect(escolherModalidadeInicial(M, NOITE)).toBe('kite');
  });

  it('noite com ambos < 5 amanhã manhã → mantém kite', () => {
    const M = modeloNenhum();
    expect(escolherModalidadeInicial(M, NOITE)).toBe('kite');
  });
});

describe('outraModalidadeDisponivel — pill discreto no Hero', () => {
  it('ativa (kite) < 5 e outra (surf) >= 5 → devolve surf com nota e banda', () => {
    const M = modeloSoSurf();
    const E = estadoHome(M, 'kite', AGORA, null);
    const outra = outraModalidadeDisponivel(M, E);
    expect(outra).not.toBeNull();
    expect(outra!.d).toBe('surf');
    expect(outra!.n).toBeGreaterThanOrEqual(DA);
    expect(['da', 'bom', 'mb']).toContain(outra!.b);
  });

  it('ativa (surf) < 5 e outra (kite) >= 5 → devolve kite com nota e banda', () => {
    const M = modeloSoKite();
    const E = estadoHome(M, 'surf', AGORA, null);
    const outra = outraModalidadeDisponivel(M, E);
    expect(outra).not.toBeNull();
    expect(outra!.d).toBe('kite');
    expect(outra!.n).toBeGreaterThanOrEqual(DA);
    expect(['da', 'bom', 'mb']).toContain(outra!.b);
  });

  it('ativa >= 5 e outra >= 5 (maquete normal) → null', () => {
    const M = criarModelo(SPOTS_BASE);
    expect(outraModalidadeDisponivel(M, estadoHome(M, 'kite', AGORA, null))).toBeNull();
    expect(outraModalidadeDisponivel(M, estadoHome(M, 'surf', AGORA, null))).toBeNull();
  });

  it('ativa < 5 e outra < 5 → null', () => {
    const M = modeloNenhum();
    expect(outraModalidadeDisponivel(M, estadoHome(M, 'kite', AGORA, null))).toBeNull();
    expect(outraModalidadeDisponivel(M, estadoHome(M, 'surf', AGORA, null))).toBeNull();
  });

  it('ativa >= 5 e outra < 5 → null', () => {
    const M = modeloSoKite();
    expect(outraModalidadeDisponivel(M, estadoHome(M, 'kite', AGORA, null))).toBeNull();
  });

  it('à noite com kite amanhã manhã < 5 e surf >= 5 → devolve surf', () => {
    const M = modeloSoSurf();
    const E = estadoHome(M, 'kite', NOITE, null);
    const outra = outraModalidadeDisponivel(M, E);
    expect(outra).not.toBeNull();
    expect(outra!.d).toBe('surf');
    expect(outra!.n).toBeGreaterThanOrEqual(DA);
  });

  it('à noite na maquete normal (kite amanhã manhã = 9) → null', () => {
    const M = criarModelo(SPOTS_BASE);
    const E = estadoHome(M, 'kite', NOITE, null);
    expect(outraModalidadeDisponivel(M, E)).toBeNull();
  });
});

describe('homeV6Copy.outraMod nas 5 línguas', () => {
  it('devolve copy concisa com /10 e distingue bom vs dá nos 5 locales', () => {
    for (const loc of locales) {
      const c = homeV6Copy(loc);
      const sBom = c.outraMod('surf', 9, true);
      const sDa = c.outraMod('surf', 6, false);
      const kBom = c.outraMod('kite', 8, true);
      expect(sBom, `${loc} surf bom`).toContain('9/10');
      expect(sBom).toContain('Surf');
      expect(sDa, `${loc} surf da`).toContain('6/10');
      expect(sBom).not.toBe(sDa);
      expect(kBom, `${loc} kite bom`).toContain('8/10');
      expect(kBom).toContain('Kite');
      expect(sBom).not.toContain('/100');
    }
    expect(homeV6Copy('pt').outraMod('surf', 10, true)).toBe('Surf a bombar: 10/10 →');
    expect(homeV6Copy('pt').outraMod('surf', 6, false)).toBe('Surf dá: 6/10 →');
    expect(homeV6Copy('en').outraMod('surf', 10, true)).toBe('Surf is firing: 10/10 →');
    expect(homeV6Copy('en').outraMod('kite', 5, false)).toBe('Kite works: 5/10 →');
  });
});
