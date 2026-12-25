import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  relevantWarningsForSpot,
  warningTypeLabel,
  warningBadgeLabel,
  warningLevelLabel,
  ipmaRadarUrl,
  strongestSpotWarning,
  strongestSeaStateForSpots,
  seaStateWarningForSpot,
  warningsAreStale,
  MAP_WARNING_TYPES,
  RELEVANT_WARNING_TYPES,
  SEA_STATE_WARNING_TYPES,
  type IpmaWarningsData,
} from '@/lib/ipmaWarnings';

const data: IpmaWarningsData = {
  fetchedAt: '2026-08-14T12:00:00Z',
  warnings: [],
  spotWarnings: {
    peniche: [
      {
        areaCode: 'LRA',
        areaLabel: 'Leiria',
        type: 'Vento',
        level: 'yellow',
        text: 'Rajadas',
        relevant: true,
      },
      {
        areaCode: 'LRA',
        areaLabel: 'Leiria',
        type: 'Tempo Quente',
        level: 'yellow',
        text: 'Calor',
        relevant: false,
      },
    ],
  },
};

// As fixtures têm fetchedAt de 14 de agosto às 12:00 e avisos sem endTime.
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-08-14T13:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ipmaWarnings lib', () => {
  it('filtra só avisos relevantes para o spot', () => {
    const list = relevantWarningsForSpot(data, 'peniche');
    expect(list).toHaveLength(1);
    expect(list[0].type).toBe('Vento');
  });

  it('devolve [] para spot sem avisos ou dados null', () => {
    expect(relevantWarningsForSpot(data, 'faro')).toEqual([]);
    expect(relevantWarningsForSpot(null, 'peniche')).toEqual([]);
    expect(relevantWarningsForSpot(undefined, 'peniche')).toEqual([]);
  });

  it('traduz o tipo de aviso pt/en', () => {
    expect(warningTypeLabel('Vento', 'pt')).toBe('Vento');
    expect(warningTypeLabel('Agitação Marítima', 'en')).toBe('Sea state');
    expect(warningTypeLabel('Desconhecido', 'pt')).toBe('Desconhecido');
  });

  it('gera o URL de radar por locale', () => {
    expect(ipmaRadarUrl('pt')).toContain('/pt/otempo/obs.radar/');
    expect(ipmaRadarUrl('en')).toContain('/en/otempo/obs.radar/');
  });

  it('RELEVANT_WARNING_TYPES cobre os tipos de água', () => {
    expect([...RELEVANT_WARNING_TYPES]).toContain('Agitação Marítima');
    expect([...RELEVANT_WARNING_TYPES]).toContain('Trovoada');
    expect([...RELEVANT_WARNING_TYPES]).not.toContain('Tempo Quente');
  });

  it('MAP_WARNING_TYPES só inclui Agitação Marítima e Vento (badge do mapa)', () => {
    expect([...MAP_WARNING_TYPES]).toEqual(['Agitação Marítima', 'Vento']);
  });

  it('SEA_STATE_WARNING_TYPES só inclui Agitação Marítima (banner de segurança)', () => {
    expect([...SEA_STATE_WARNING_TYPES]).toEqual(['Agitação Marítima']);
  });
});

describe('seaStateWarningForSpot', () => {
  const base: IpmaWarningsData = {
    fetchedAt: '2026-08-14T12:00:00Z',
    warnings: [],
    spotWarnings: {
      peniche: [
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Vento', level: 'red', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Agitação Marítima', level: 'yellow', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Agitação Marítima', level: 'orange', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Tempo Quente', level: 'red', text: '', relevant: false },
      ],
      nazare: [
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Agitação Marítima', level: 'red', text: '', relevant: true },
      ],
      algarve: [
        { areaCode: 'ALG', areaLabel: 'Faro', type: 'Vento', level: 'red', text: '', relevant: true },
      ],
    },
  };

  it('devolve o aviso de Agitação Marítima mais forte (red > orange > yellow)', () => {
    const w = seaStateWarningForSpot(base, 'peniche');
    expect(w?.type).toBe('Agitação Marítima');
    expect(w?.level).toBe('orange');
  });

  it('red vence no mesmo spot', () => {
    const w = seaStateWarningForSpot(base, 'nazare');
    expect(w?.level).toBe('red');
  });

  it('ignora vento/trovoada mesmo a vermelho (só mar perigoso abre o banner)', () => {
    expect(seaStateWarningForSpot(base, 'algarve')).toBeNull();
  });

  it('devolve null sem dados, spot sem avisos ou dados null', () => {
    expect(seaStateWarningForSpot(null, 'peniche')).toBeNull();
    expect(seaStateWarningForSpot(undefined, 'peniche')).toBeNull();
    expect(seaStateWarningForSpot(base, 'faro')).toBeNull();
    expect(seaStateWarningForSpot({ ...base, spotWarnings: {} }, 'peniche')).toBeNull();
  });
});

describe('strongestSpotWarning', () => {
  const base: IpmaWarningsData = {
    fetchedAt: '2026-08-14T12:00:00Z',
    warnings: [],
    spotWarnings: {
      peniche: [
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Vento', level: 'yellow', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Agitação Marítima', level: 'orange', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Trovoada', level: 'red', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Tempo Quente', level: 'red', text: '', relevant: false },
      ],
      nazare: [
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Vento', level: 'red', text: '', relevant: true },
        { areaCode: 'LRA', areaLabel: 'Leiria', type: 'Agitação Marítima', level: 'yellow', text: '', relevant: true },
      ],
      algarve: [
        { areaCode: 'ALG', areaLabel: 'Faro', type: 'Trovoada', level: 'red', text: '', relevant: true },
      ],
    },
  };

  it('devolve o aviso mais forte entre Agitação/Vento (nível manda)', () => {
    const w = strongestSpotWarning(base, 'peniche');
    expect(w).not.toBeNull();
    expect(w?.type).toBe('Agitação Marítima'); // orange > yellow
    expect(w?.level).toBe('orange');
  });

  it('red vence yellow no mesmo spot', () => {
    const w = strongestSpotWarning(base, 'nazare');
    expect(w?.type).toBe('Vento');
    expect(w?.level).toBe('red');
  });

  it('ignora tipos fora de Agitação/Vento mesmo a vermelho', () => {
    expect(strongestSpotWarning(base, 'algarve')).toBeNull(); // só Trovoada
  });

  it('devolve null sem dados, spot sem avisos ou dados null', () => {
    expect(strongestSpotWarning(null, 'peniche')).toBeNull();
    expect(strongestSpotWarning(undefined, 'peniche')).toBeNull();
    expect(strongestSpotWarning(base, 'faro')).toBeNull();
    expect(strongestSpotWarning({ ...base, spotWarnings: {} }, 'peniche')).toBeNull();
  });

  it('exclui avisos expirados mesmo quando mais graves do que outro ainda em vigor (#460)', () => {
    const comExpirado: IpmaWarningsData = {
      ...base,
      spotWarnings: {
        guincho: [
          {
            areaCode: 'LSB',
            areaLabel: 'Lisboa',
            type: 'Agitação Marítima',
            level: 'red',
            text: '',
            relevant: true,
            endTime: '2026-11-24T12:00:00',
          },
          {
            areaCode: 'LSB',
            areaLabel: 'Lisboa',
            type: 'Vento',
            level: 'yellow',
            text: '',
            relevant: true,
            endTime: '2026-11-24T15:00:00',
          },
        ],
      },
    };
    const as1230 = Date.parse('2026-11-24T12:30:00Z');
    const w = strongestSpotWarning(comExpirado, 'guincho', as1230);
    expect(w?.level).toBe('yellow');
    expect(w?.type).toBe('Vento');
    const as1600 = Date.parse('2026-11-24T16:00:00Z');
    expect(strongestSpotWarning(comExpirado, 'guincho', as1600)).toBeNull();
  });

  it('interpreta endTime IPMA sem fuso como UTC mesmo no horário de verão (agosto)', () => {
    const verao: IpmaWarningsData = {
      ...base,
      spotWarnings: {
        guincho: [
          {
            areaCode: 'LSB',
            areaLabel: 'Lisboa',
            type: 'Agitação Marítima',
            level: 'orange',
            text: '',
            relevant: true,
            endTime: '2026-08-14T18:00:00',
          },
        ],
      },
    };
    // 17:30 UTC (18:30 WEST): ainda activo até às 18:00 UTC
    expect(strongestSpotWarning(verao, 'guincho', Date.parse('2026-08-14T17:30:00Z'))?.level).toBe('orange');
    // 18:01 UTC: expirado
    expect(strongestSpotWarning(verao, 'guincho', Date.parse('2026-08-14T18:01:00Z'))).toBeNull();
  });
});

describe('warningLevelLabel (nível localizado — fonte única)', () => {
  it('pt/en por nível, fallback para a key crua', () => {
    expect(warningLevelLabel('yellow', 'pt')).toBe('Amarelo');
    expect(warningLevelLabel('yellow', 'en')).toBe('Yellow');
    expect(warningLevelLabel('orange', 'pt')).toBe('Laranja');
    expect(warningLevelLabel('orange', 'en')).toBe('Orange');
    expect(warningLevelLabel('red', 'pt')).toBe('Vermelho');
    expect(warningLevelLabel('red', 'en')).toBe('Red');
    // Locales fora de pt usam o rótulo EN; nível desconhecido → key crua.
    expect(warningLevelLabel('orange', 'de')).toBe('Orange');
    expect(warningLevelLabel('storm', 'pt')).toBe('storm');
  });
});

describe('warningBadgeLabel (badge «Mar perigoso»)', () => {
  it('Agitação Marítima → «Mar perigoso» / «Dangerous sea» (mesma redacção do hero)', () => {
    expect(warningBadgeLabel({ type: 'Agitação Marítima' }, 'pt')).toBe('Mar perigoso');
    expect(warningBadgeLabel({ type: 'Agitação Marítima' }, 'en')).toBe('Dangerous sea');
  });

  it('Vento e outros tipos mantêm o rótulo do tipo', () => {
    expect(warningBadgeLabel({ type: 'Vento' }, 'pt')).toBe('Vento');
    expect(warningBadgeLabel({ type: 'Vento' }, 'en')).toBe('Wind');
    expect(warningBadgeLabel({ type: 'Trovoada' }, 'pt')).toBe('Trovoada');
  });

  it('null/undefined → string vazia (nunca quebra)', () => {
    expect(warningBadgeLabel(null, 'pt')).toBe('');
    expect(warningBadgeLabel(undefined, 'en')).toBe('');
  });
});

describe('strongestSeaStateForSpots (Dawn Patrol)', () => {
  const empty: IpmaWarningsData = { fetchedAt: '2026-08-14T12:00:00Z', warnings: [], spotWarnings: {} };
  const w = (type: string, level: 'yellow' | 'orange' | 'red') => ({
    areaCode: 'LRA',
    areaLabel: 'Leiria',
    type,
    level,
    text: '',
    relevant: true,
  });
  const dp = (over: Record<string, ReturnType<typeof w>[]> = {}) => ({
    ...empty,
    spotWarnings: {
      ...empty.spotWarnings,
      ...over,
    },
  });

  it('devolve o aviso de Agitação Marítima mais forte entre vários spots', () => {
    const d = dp({
      'supertubos': [w('Agitação Marítima', 'yellow')],
      'nazare': [w('Agitação Marítima', 'red')],
    });
    const out = strongestSeaStateForSpots(d, ['supertubos', 'nazare']);
    expect(out?.level).toBe('red');
    expect(out?.type).toBe('Agitação Marítima');
  });

  it('ignora Vento (não abre o aviso de mar perigoso)', () => {
    const d = dp({ 'guincho': [w('Vento', 'red')] });
    expect(strongestSeaStateForSpots(d, ['guincho'])).toBeNull();
  });

  it('null sem avisos de Agitação em nenhum spot', () => {
    expect(strongestSeaStateForSpots(empty, ['peniche'])).toBeNull();
    expect(strongestSeaStateForSpots(null, ['peniche'])).toBeNull();
    expect(strongestSeaStateForSpots(dp({}), [])).toBeNull();
  });
});

describe('avisos velhos ou expirados', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const data = (fetchedAt: string, endTime?: string): IpmaWarningsData => {
    const w = {
      areaCode: 'LSB', areaLabel: 'Lisboa', type: 'Agitação Marítima', level: 'orange' as const,
      text: '', relevant: true, endTime,
    };
    return { fetchedAt, warnings: [w], spotWarnings: { x: [w] } };
  };

  it('mais de 6 h ou sem data válida → desactualizados', () => {
    expect(warningsAreStale(data('2026-12-25T06:30:00Z'), now)).toBe(false);
    expect(warningsAreStale(data('2026-12-25T05:30:00Z'), now)).toBe(true);
    expect(warningsAreStale(data('nada'), now)).toBe(true);
    expect(warningsAreStale(null, now)).toBe(false);
  });

  it('um aviso já terminado não aparece como «Mar perigoso»', () => {
    const over = data('2026-12-25T11:00:00Z', '2026-12-25T11:59:00');
    const active = data('2026-12-25T11:00:00Z', '2026-12-25T12:01:00');
    expect(seaStateWarningForSpot(over, 'x', now)).toBeNull();
    expect(relevantWarningsForSpot(over, 'x', now)).toEqual([]);
    expect(seaStateWarningForSpot(active, 'x', now)?.level).toBe('orange');
    expect(relevantWarningsForSpot(active, 'x', now)).toHaveLength(1);
  });

  it('sem endTime conta só enquanto a leitura tiver menos de um dia', () => {
    expect(seaStateWarningForSpot(data('2026-12-24T13:00:00Z'), 'x', now)?.level).toBe('orange');
    expect(seaStateWarningForSpot(data('2026-12-24T11:00:00Z'), 'x', now)).toBeNull();
    expect(strongestSpotWarning(data('2026-12-24T11:00:00Z'), 'x', now)).toBeNull();
  });
});
