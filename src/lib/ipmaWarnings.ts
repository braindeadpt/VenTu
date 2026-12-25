/**
 * IPMA weather warnings + radar link (baked data from scripts/fetch-ipma-warnings.js).
 * Types and labels shared by the spot warnings section and the Dawn Patrol banner.
 */

export type IpmaWarningLevel = 'yellow' | 'orange' | 'red';

export interface IpmaWarning {
  areaCode: string;
  areaLabel: string;
  type: string;
  level: IpmaWarningLevel;
  text: string;
  startTime?: string;
  endTime?: string;
  relevant: boolean;
}

export interface IpmaWarningsData {
  /** 'ipma' | 'meteoalarm' — which service produced warnings.json. */
  source?: 'ipma' | 'meteoalarm';
  fetchedAt: string;
  warnings: IpmaWarning[];
  spotWarnings: Record<string, IpmaWarning[]>;
}

/** Sem leitura há mais do que isto, a ausência de avisos já não quer dizer nada. */
export const WARNINGS_STALE_HOURS = 6;

/** Os avisos existem mas são velhos (ou sem data): não afirmar que o mar está livre. */
export function warningsAreStale(
  data: IpmaWarningsData | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!data) return false;
  const fetched = Date.parse(data.fetchedAt);
  return !Number.isFinite(fetched) || nowMs - fetched > WARNINGS_STALE_HOURS * 3_600_000;
}

/** Human label for the warnings source (spot section + Dawn Patrol). */
export function warningsSourceLabel(
  data: IpmaWarningsData | null | undefined,
  locale: string,
): string {
  void locale;
  const source = data?.source ?? 'ipma';
  if (source === 'meteoalarm') {
    return 'MeteoAlarm (EUMETNET)';
  }
  return 'IPMA';
}

/** IPMA PT type name → { pt, en } label. */
export const WARNING_TYPE_LABELS: Record<string, { pt: string; en: string }> = {
  'Agitação Marítima': { pt: 'Agitação marítima', en: 'Sea state' },
  Vento: { pt: 'Vento', en: 'Wind' },
  Trovoada: { pt: 'Trovoada', en: 'Thunderstorms' },
  Precipitação: { pt: 'Precipitação', en: 'Precipitation' },
  Nevoeiro: { pt: 'Nevoeiro', en: 'Fog' },
  'Tempo Quente': { pt: 'Tempo quente', en: 'Hot weather' },
  'Tempo Frio': { pt: 'Tempo frio', en: 'Cold weather' },
  Neve: { pt: 'Neve', en: 'Snow' },
};

export const WARNING_LEVEL_META: Record<IpmaWarningLevel, { chipClass: string }> = {
  yellow: { chipClass: 'bg-alert-warn/15 text-alert-warn-text border-alert-warn/40' },
  orange: { chipClass: 'bg-alert-warn/15 text-alert-orange-text border-alert-warn/40' },
  red: { chipClass: 'bg-alert-danger/15 text-alert-danger border-alert-danger/40' },
};

/**
 * Localized IPMA warning level — «Laranja» / «Orange». The single source for
 * every tooltip/badge/section that shows the level (marker, popup, cards,
 * Dawn Patrol, safety banner, spot warnings section). Fallback: the raw key.
 */
export function warningLevelLabel(
  level: IpmaWarningLevel | string,
  locale: string,
): string {
  const t = getTranslation(locale).warningLevels;
  if (level === 'yellow') return t.yellow;
  if (level === 'orange') return t.orange;
  if (level === 'red') return t.red;
  return level;
}

/** Water-sports relevant warning types (the spot section shows only these). */
export const RELEVANT_WARNING_TYPES = new Set([
  'Agitação Marítima',
  'Vento',
  'Trovoada',
  'Precipitação',
  'Nevoeiro',
]);

/** Sea-state warnings (dangerous sea) — drive the safety banner in the hero. */
export const SEA_STATE_WARNING_TYPES = new Set(['Agitação Marítima']);

/**
 * Warning types that get a badge on map markers / home cards — sea state and
 * wind are the two that directly threaten a water-sports session.
 */
export const MAP_WARNING_TYPES = new Set(['Agitação Marítima', 'Vento']);

const WARNING_LEVEL_RANK: Record<IpmaWarningLevel, number> = {
  red: 3,
  orange: 2,
  yellow: 1,
};

/**
 * Strongest sea-state warning (Agitação Marítima) for a spot — the one that
 * justifies a "dangerous sea — do not surf" safety banner in the hero.
 * Red > orange > yellow; null when none active.
 */
export function seaStateWarningForSpot(
  data: IpmaWarningsData | null | undefined,
  spotId: string,
  nowMs = Date.now(),
): IpmaWarning | null {
  const list = data?.spotWarnings?.[spotId];
  if (!Array.isArray(list)) return null;
  const candidates = list.filter(
    (w) => SEA_STATE_WARNING_TYPES.has(w.type) && warningInForce(w, data!.fetchedAt, nowMs),
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, w) => {
    const rankDiff = WARNING_LEVEL_RANK[w.level] - WARNING_LEVEL_RANK[best.level];
    if (rankDiff > 0) return w;
    if (rankDiff < 0) return best;
    return w.type.localeCompare(best.type) <= 0 ? w : best;
  });
}

/**
 * Compact badge label for map cards / home cards / Dawn Patrol. Sea state
 * reads as the stronger «Mar perigoso» (the hero safety banner wording);
 * wind and the other types keep the type label.
 */
export function warningBadgeLabel(
  warning: { type: string } | null | undefined,
  locale: string,
): string {
  if (!warning) return '';
  if (SEA_STATE_WARNING_TYPES.has(warning.type)) {
    return getTranslation(locale).ipmaWarnings.dangerousSea;
  }
  return warningTypeLabel(warning.type, locale);
}

/**
 * Strongest sea-state warning across a list of spot ids (Dawn Patrol briefing
 * covers several spots) — red > orange > yellow. Null when none active.
 */
export function strongestSeaStateForSpots(
  data: IpmaWarningsData | null | undefined,
  spotIds: string[],
): IpmaWarning | null {
  let best: IpmaWarning | null = null;
  for (const id of spotIds) {
    const w = seaStateWarningForSpot(data, id);
    if (!w) continue;
    if (!best || WARNING_LEVEL_RANK[w.level] > WARNING_LEVEL_RANK[best.level]) {
      best = w;
    }
  }
  return best;
}

/**
 * Strongest sea-state/wind warning for a spot (red > orange > yellow,
 * tie → alphabetical type). Returns null when none active — the badge is
 * never shown for irrelevant or missing warnings.
 */
const WARNING_END_TZ_RE = /[zZ]$|[+-]\d{2}:?\d{2}$/;

/**
 * Converte `endTime` de um aviso IPMA/MeteoAlarm para ms UTC:
 * - se já traz fuso (`Z` ou `±HH:MM`), respeita-o;
 * - se vem sem fuso (formato da API IPMA, sempre em UTC), acrescenta `Z`.
 * Evita subtrair 1 h em horário de verão (WEST) como aconteceria se fosse
 * lido como hora local de Lisboa.
 */
export function parseWarningEndMs(endTime: string): number {
  const s = endTime.trim();
  return Date.parse(WARNING_END_TZ_RE.test(s) ? s : `${s}Z`);
}

/** Mesmo limite do MAX_OFFICIAL_AGE_H dos alertas (scripts/lib/alertDataGuard.js). */
const OPEN_ENDED_WARNING_MAX_HOURS = 24;

/**
 * Sem `endTime` (ou ilegível) o aviso conta enquanto a leitura tiver menos de
 * um dia: na dúvida mostra-se, mas não fica «Mar perigoso» para sempre.
 */
function warningInForce(w: IpmaWarning, fetchedAt: string, nowMs: number): boolean {
  const endMs = w.endTime ? parseWarningEndMs(w.endTime) : NaN;
  if (Number.isFinite(endMs)) return endMs > nowMs;
  return nowMs - Date.parse(fetchedAt) <= OPEN_ENDED_WARNING_MAX_HOURS * 3_600_000;
}

export function strongestSpotWarning(
  data: IpmaWarningsData | null | undefined,
  spotId: string,
  nowMs = Date.now(),
): IpmaWarning | null {
  const list = data?.spotWarnings?.[spotId];
  if (!Array.isArray(list)) return null;
  const candidates = list.filter((w) => MAP_WARNING_TYPES.has(w.type) && warningInForce(w, data!.fetchedAt, nowMs));
  if (candidates.length === 0) return null;
  return candidates.reduce((best, w) => {
    const rankDiff = WARNING_LEVEL_RANK[w.level] - WARNING_LEVEL_RANK[best.level];
    if (rankDiff > 0) return w;
    if (rankDiff < 0) return best;
    return w.type.localeCompare(best.type) <= 0 ? w : best;
  });
}

export function ipmaRadarUrl(locale: string): string {
  return pickLocale(locale, libIpmaRadarUrl);
}

export function warningTypeLabel(type: string, locale: string): string {
  const t = getTranslation(locale).ipmaWarnings;
  switch (type) {
    case 'Agitação Marítima':
      return t.wtSeaState;
    case 'Vento':
      return t.wtWind;
    case 'Trovoada':
      return t.wtThunderstorms;
    case 'Precipitação':
      return t.wtPrecipitation;
    case 'Nevoeiro':
      return t.wtFog;
    case 'Tempo Quente':
      return t.wtHotWeather;
    case 'Tempo Frio':
      return t.wtColdWeather;
    case 'Neve':
      return t.wtSnow;
    default:
      return type;
  }
}

export function relevantWarningsForSpot(
  data: IpmaWarningsData | null | undefined,
  spotId: string,
  nowMs = Date.now(),
): IpmaWarning[] {
  const list = data?.spotWarnings?.[spotId];
  if (!Array.isArray(list)) return [];
  return list.filter((w) => RELEVANT_WARNING_TYPES.has(w.type) && warningInForce(w, data!.fetchedAt, nowMs));
}

import { getTranslation, pickLocale } from '@/lib/i18n';
import { libIpmaRadarUrl } from '@/lib/translations/lib';

