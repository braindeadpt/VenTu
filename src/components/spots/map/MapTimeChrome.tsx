'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { ChevronDown, Moon, Pause, Play, Sunrise } from 'lucide-react';
import type L from 'leaflet';
import type { MapHoursFile } from '@/lib/mapHours';
import { findNextDaylightFrame, scoreAtHour } from '@/lib/mapHours';
import { MAP_NIGHT_FILL, MAP_NIGHT_INK } from '@/lib/mapNight';
import { formatDayShort, formatHourLabel, formatHourLong, formatWeekday } from '@/lib/verdict/formatHourLabel';
import { pickRailAxisLabelsPx, railAxisCandidates } from '@/lib/verdict/railAxisLabels';
import { getScoreCssVar, getScoreTier } from '@/lib/scoreThresholds';
import type { MapPele } from '@/lib/mapPele';
import { scoreToNota } from '@/lib/nota';
import { wallHourOf } from '@/lib/openMeteoTime';
import type { getTranslation } from '@/lib/i18n';
import { useMapUiData } from './MapUiContext';
import { includeSpotInViewportBounds } from '../mapViewportBounds';

/** Avanço do Geist Mono (600/1000 em) a 10 px — os ticks do eixo. */
const AXIS_CHAR_PX = 6;
/** Espaço mínimo entre etiquetas do eixo — o mesmo da régua do spot. */
const AXIS_GAP_PX = 8;

type MapTranslation = ReturnType<typeof getTranslation>;

interface MapTimeChromeProps {
  t: MapTranslation;
  locale: string;
  isMobile: boolean;
  /** Camada «48 h» ligada (interruptor «48 h» no menu Camadas). */
  hoursOn: boolean;
  /** `hoursFrame === 0` — marcadores/scrubber no «agora». */
  hoursLive: boolean;
  hoursTimes: readonly string[];
  hoursFrame: number;
  /** `undefined` a carregar · `null` indisponível · ficheiro carregado. */
  hoursFile: MapHoursFile | null | undefined;
  /** `true` quando o pedido de `map-hours.json` falhou. */
  hoursUnavailable?: boolean;
  hoursHudPaused: boolean;
  hoursUserPaused: boolean;
  mapInstanceRef: RefObject<L.Map | null>;
  onIndexChange: (index: number) => void;
  onUserPausedChange: (paused: boolean) => void;
  onScrubbingChange: (scrubbing: boolean) => void;
  /** Atalho à noite: liga 48 h e salta para a primeira frame futura com luz. */
  onJumpNextMorning?: (spotIds: readonly string[]) => void;
  /** Scrubber visível (sincronizado pela zona com `hoursOn`). */
  scrubOpen: boolean;
  /** Clique na pill — a zona liga a camada se necessário e alterna. */
  onToggleScrub: () => void;
  /** Altura medida do scrubber — a zona usa-a para levantar a legenda. */
  onSizeChange?: (height: number) => void;
  /** Chips de maré/térmica junto ao cabeçalho (mesmo papel do HUD antigo). */
  timeTrackChips?: ReactNode;
  /** Pele v6 da fase B (`?pele=v6`, PR B3): células /10, «–» de noite e pill
   *  «Noite · …». `null`/ausente = a régua de hoje, sem um atributo a mais. */
  pele?: MapPele | null;
  /** Em mobile, o selector do mar partilha a mesma barra horizontal de topo
   *  com a pill temporal para não empilhar 3 filas sobre o mapa. */
  leadingSlot?: ReactNode;
}

/** Nota /10 de uma célula da régua: o `map-hours` vem ×10 (60 = 6/10). Passa pela
 *  escala única (`scoreToNota`), por isso o número e a banda nunca discordam. */
export function notaReguaV6(v: number | null): string {
  return v == null ? '–' : String(scoreToNota(v));
}

/**
 * UX v3 §4 / maquete — chrome temporal do /mapa fullscreen:
 *
 *  • **Pill** centrada no topo («Agora · 16:00» ao vivo / «qui 17:00» no
 *    futuro, tingida pelo melhor escalão desse passo) — abre/fecha o
 *    scrubber, `aria-expanded`.
 *  • **Scrubber** — barras de 16 passos de 3 h coloridas pelo melhor score
 *    visível no viewport, horas nocturnas sombreadas, marcador «agora»,
 *    ticks canónicos anti-colisão (`pickRailAxisLabelsPx`), play/pause e
 *    «Agora». O `<input type="range">` cobre as barras (invisível): pointer
 *    drag + setas/Home/End de borla e o selector E2E
 *    `[data-map-hours-scrubber] input[type=range]` mantém-se.
 *
 * No mobile acompanha a altura do bottom sheet (`bottom = vh − sheet.top +
 * 12`) lendo `--sheet-lift`/`--sheet-snap-ms` — variáveis publicadas pelo
 * MapExploreSheet a cada mudança de translateY (M7: era um rAF permanente
 * com getBoundingClientRect em todos os frames, mesmo parado).
 */
export default function MapTimeChrome({
  t,
  locale,
  isMobile,
  hoursOn,
  hoursLive,
  hoursTimes,
  hoursFrame,
  hoursFile,
  hoursUnavailable = false,
  hoursHudPaused,
  hoursUserPaused,
  mapInstanceRef,
  onIndexChange,
  onUserPausedChange,
  onScrubbingChange,
  onJumpNextMorning,
  scrubOpen,
  onToggleScrub,
  onSizeChange,
  timeTrackChips,
  pele = null,
  leadingSlot,
}: MapTimeChromeProps) {
  const v6 = pele === 'v6';
  const { visibleSpots, timeSpots, sport, region, hourScores } = useMapUiData();
  const baseTimeSpots = timeSpots ?? visibleSpots;
  const scrubRef = useRef<HTMLElement | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const rangeRef = useRef<HTMLInputElement>(null);
  const pendingJumpFocusRef = useRef(false);
  const pendingJumpSportRef = useRef<typeof sport | null>(null);
  const cancelPendingJumpFocus = useCallback(() => {
    pendingJumpFocusRef.current = false;
    pendingJumpSportRef.current = null;
  }, []);
  const [jumpAnnouncement, setJumpAnnouncement] = useState('');

  const times = hoursTimes;
  const n = times.length;

  /* Melhor score por passo entre os spots da vista — a métrica da maquete
     («melhor score na vista»), para a modalidade seleccionada.
     Contrato `timeSpots`: `visibleSpots` é filtrado pelo `onlyOn` («Só a
     bombar») da frame actual, pelo que usá-lo nas 16 frames futuras cegaria
     a régua 48 h sempre que a frame actual tivesse poucos ou zero spots ON
     (escondendo picos futuros de outros spots na vista); por isso o chrome
     temporal usa `baseTimeSpots` (`timeSpots`: filtrado por modalidade,
     região e nível, sem `onlyOn`), mantendo também a detecção de noite e o
     atalho «Próxima manhã» activos quando «Só a bombar» esconde marcadores
     nocturnos. */
  /* Os bounds vivem no ref do Leaflet — leitura adiada para um callback
     (mesmo padrão do buildRows do MapExploreZone: react-hooks/refs proíbe
     `.current` em corpo de render/memo). */
  /* `null` = nenhum spot na vista com score nesse passo → «—». Mesma regra
     de enquadramento da lista e dos marcadores (includeSpotInViewportBounds):
     antes, com as ilhas no ecrã mas fora do filtro, a lista dizia «0 spots»
     e o valuetext ainda anunciava «melhor score na vista 55». */
  const computeView = useCallback((): {
    best: (number | null)[];
    inView: number;
    inViewIds: string[];
    liveNight: boolean;
  } => {
    const bounds = mapInstanceRef.current?.getBounds();
    const inViewSpots = baseTimeSpots.filter(
      (s) =>
        includeSpotInViewportBounds(s.spot, region) &&
        (!bounds || bounds.contains([s.spot.lat, s.spot.lon])),
    );
    const inViewIds = inViewSpots.map((s) => s.spot.id);
    const liveNight =
      inViewSpots.length > 0 &&
      hourScores != null &&
      inViewSpots.every((s) => hourScores.get(s.spot.id) === null);
    if (!hoursFile || !n) {
      return { best: [], inView: inViewSpots.length, inViewIds, liveNight };
    }
    const best = Array.from({ length: n }, (_, i) => {
      let b: number | null = null;
      for (const s of inViewSpots) {
        const v = scoreAtHour(hoursFile, s.spot.id, sport, i);
        if (v != null && (b == null || v > b)) b = v;
      }
      return b;
    });
    return { best, inView: inViewSpots.length, inViewIds, liveNight };
  }, [hoursFile, n, baseTimeSpots, sport, region, hourScores, mapInstanceRef]);

  /* `best` em estado: a leitura dos bounds do Leaflet é um ref — não pode
     correr no render (react-hooks/refs). Recalcula quando os dados mudam
     E no moveend — as barras seguem o «melhor score na vista» da maquete. */
  const [best, setBest] = useState<(number | null)[]>([]);
  /* B3: há spots na vista? Com spots e sem nota nenhuma nesse passo é noite
     (o motor devolve `null` de noite); sem spots é só «–», nunca «Noite». */
  const [inViewN, setInViewN] = useState(0);
  const [inViewIds, setInViewIds] = useState<string[]>([]);
  const [liveNightInView, setLiveNightInView] = useState(false);
  useEffect(() => {
    const update = () => {
      const r = computeView();
      setBest(r.best);
      setInViewN(r.inView);
      setInViewIds(r.inViewIds);
      setLiveNightInView(r.liveNight);
    };
    update();
    const map = mapInstanceRef.current;
    map?.on('moveend', update);
    return () => { map?.off('moveend', update); };
  }, [computeView, mapInstanceRef]);

  /* Noite = 20h–07h locais (horas do ficheiro já estão em Europe/Lisbon): a hora
   * de parede é a etiqueta (`…T21:00+01:00`), não `getHours()` do dispositivo. */
  const night = useMemo(
    () => times.map((iso) => {
      const h = wallHourOf(iso);
      return h < 7 || h >= 20;
    }),
    [times],
  );

  /* Ticks do eixo — o mesmo algoritmo da régua do spot: colisão medida em
     píxeis (a versão por distância em horas sobrepunha «qua 23» e «12h» no
     mobile, auditoria S8). Largura real da fila por ResizeObserver; o texto
     é Geist Mono 10 px, de avanço fixo, por isso a largura mede-se por
     contagem de caracteres (sem sonda no DOM). */
  const axisRef = useRef<HTMLDivElement | null>(null);
  const [axisW, setAxisW] = useState(0);
  const axisMounted = scrubOpen && hoursOn && n > 1;
  useEffect(() => {
    const el = axisRef.current;
    if (!axisMounted || !el) return;
    const ro = new ResizeObserver(() => setAxisW(el.getBoundingClientRect().width));
    ro.observe(el);
    setAxisW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, [axisMounted]);
  const axisCandidates = useMemo(() => railAxisCandidates(times, locale), [times, locale]);
  const ticks = useMemo(() => {
    if (n <= 1) return [];
    const w = axisW || (isMobile ? 340 : 480); // estimativa pré-medida
    return pickRailAxisLabelsPx(
      axisCandidates,
      n,
      (i) => ((i + 0.5) / n) * w,
      (s) => s.length * AXIS_CHAR_PX,
      AXIS_GAP_PX,
    );
  }, [axisCandidates, n, axisW, isMobile]);

  /* B3.5 (pele v6): a régua agrupa os passos por dia, como a maquete («HOJE · AMANHÃ · SÁB»).
     O dia vem da própria etiqueta (`formatDayShort`), nunca do relógio: o 1.º grupo é o do
     passo 0 («agora»), o 2.º o seguinte. Só existe com a pele. */
  const diasV6 = useMemo(() => {
    if (!v6 || n <= 1) return [];
    const grupos: { chave: string; ini: number; len: number; rotulo: string }[] = [];
    times.forEach((iso, i) => {
      const chave = formatDayShort(iso, locale);
      const ult = grupos[grupos.length - 1];
      if (ult && ult.chave === chave) ult.len += 1;
      else {
        const k = grupos.length;
        const rotulo = k === 0 ? t.common.today : k === 1 ? t.common.tomorrow : formatWeekday(iso, locale);
        grupos.push({ chave, ini: i, len: 1, rotulo });
      }
    });
    return grupos;
  }, [v6, n, times, locale, t.common.today, t.common.tomorrow]);
  const inicioDia = useMemo(() => new Set(diasV6.slice(1).map((g) => g.ini)), [diasV6]);

  /* Mede o scrubber → a zona levanta a legenda por cima dele. */
  useEffect(() => {
    const el = scrubRef.current;
    if (!el || !onSizeChange) return;
    const ro = new ResizeObserver(() => onSizeChange(el.offsetHeight));
    ro.observe(el);
    onSizeChange(el.offsetHeight);
    return () => ro.disconnect();
  }, [onSizeChange, scrubOpen, n]);

  /* Mobile: flutua 12 px acima da borda superior do sheet (maquete:
     `bottom: var(--peek)+12`). O MapExploreSheet publica --sheet-lift
     (px acima do fundo do contentor) e --sheet-snap-ms (duração do snap)
     em cada mudança de translateY — o wrap lê-as directamente do CSS,
     sem rAF nem medições. A transição de `bottom` corre com a MESMA
     duração/easing do transform do sheet → deslizam colados. */
  const sheetLift = isMobile && scrubOpen ? 'var(--sheet-lift, 148px)' : undefined;

  const frame = Math.min(Math.max(hoursFrame, 0), Math.max(n - 1, 0));
  const nextDaylightFrame = useMemo(() => {
    if (!hoursFile) return undefined;
    return findNextDaylightFrame(hoursFile, sport, hoursLive ? frame : 0, inViewIds);
  }, [hoursFile, sport, hoursLive, frame, inViewIds]);

  const frameTime = times[frame] ?? '';
  const live = hoursLive && frame === 0;

  // Copy: «Agora»/hint/valuetext são novos (mapUiChrome); scrub/play/pause
  // reutilizam as chaves canónicas do trilho temporal em t.map.
  const { timeNow, nextMorning, nextMorningShowing, scrubBestHint, scrubBestHintShort, scrubValueText } = t.mapUiChrome;
  const timeScrubLabel = t.map.hoursScrub;
  const timePlay = t.map.hoursPlay;
  const timePause = t.map.hoursPause;

  /* Pill: ao vivo → «Agora · 16:00»; futuro → «qui 17:00» tingido pelo
     escalão do melhor score desse passo; camada off → «Agora». O cabeçalho
     do scrubber mostra «agora»/«qui 17:00» (mesmo formato da maquete). */
  const frameBest = best[frame] ?? null;
  /* B3: pill «Noite · qui 23h» com a lua quando o passo é de noite na vista. */
  const frameNight = v6 && hoursOn && n > 0 && inViewN > 0 && frameBest == null;
  const liveNight = (!hoursOn || n === 0) && liveNightInView;
  const viewNight = !hoursOn || n === 0 ? liveNightInView : inViewN > 0 && frameBest == null;
  const scrubVisible = scrubOpen && hoursOn && n > 1;
  const showNextMorning = Boolean(
    onJumpNextMorning && viewNight && !scrubVisible && !hoursUnavailable && nextDaylightFrame !== null,
  );
  const nightWord = t.mapUiMarkers.night.charAt(0).toUpperCase() + t.mapUiMarkers.night.slice(1);
  const pillStyle: CSSProperties | undefined =
    hoursOn && !live && frameBest != null
      ? ({ '--verdict': getScoreCssVar(frameBest) } as CSSProperties)
      : undefined;

  const stepLabel =
    n === 0 || live
      ? timeNow
      : `${formatWeekday(frameTime, locale)} ${formatHourLabel(frameTime, locale)}`;

  // A11y: ao activar «Próxima manhã», esse botão desmonta-se quando a frame
  // muda para diurna — transfere foco para o scrubber (ou pill) e anuncia
  // a nova hora numa região aria-live. Se entretanto mudou a modalidade ou o
  // utilizador interagiu manualmente, cancela o foco pendente.
  useEffect(() => {
    if (!pendingJumpFocusRef.current) return;
    if (pendingJumpSportRef.current !== null && pendingJumpSportRef.current !== sport) {
      cancelPendingJumpFocus();
      return;
    }
    if (hoursLive && !viewNight) {
      cancelPendingJumpFocus();
      (rangeRef.current ?? pillRef.current)?.focus({ preventScroll: true });
      setJumpAnnouncement(nextMorningShowing.replace('{time}', stepLabel));
      return;
    }
    if (hoursUnavailable || (hoursFile != null && nextDaylightFrame === null)) {
      cancelPendingJumpFocus();
      pillRef.current?.focus({ preventScroll: true });
    }
  }, [
    sport,
    hoursLive,
    frame,
    scrubVisible,
    viewNight,
    hoursUnavailable,
    hoursFile,
    nextDaylightFrame,
    stepLabel,
    nextMorningShowing,
    cancelPendingJumpFocus,
  ]);

  // A pill está sempre presente (maquete) — com a camada desligada o
  // ficheiro ainda não foi pedido (useMapHours coalesce undefined→null) e a
  // pill mostra «Agora»; o clique liga a camada e abre o scrubber. Só se
  // esconde quando a camada está LIGADA e o ficheiro falhou (null).
  const timeHidden = hoursOn && hoursFile === null;
  if (timeHidden && !leadingSlot) return null;

  const timePill = !timeHidden ? (
    <button
      ref={pillRef}
      type="button"
      data-map-time-pill
      aria-expanded={scrubVisible}
      aria-controls="map-hours-scrubber-card"
      onClick={() => {
        cancelPendingJumpFocus();
        onToggleScrub();
      }}
      style={pillStyle}
      data-mr={v6 ? 'hora-p' : undefined}
      className={
        isMobile
          ? 'pointer-events-auto inline-flex h-11 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-pill border border-divider bg-bg-elevated px-2.5 text-[13px] text-fg shadow-card transition-colors hover:border-divider-strong'
          : 'absolute top-[60px] left-1/2 z-[1150] inline-flex h-11 -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-pill border border-divider bg-bg-elevated px-3.5 text-[13px] text-fg shadow-card transition-colors hover:border-divider-strong'
      }
    >
      {!hoursOn || n === 0 ? (
        liveNight ? (
          <>
            <span
              data-mr={v6 ? 'pl-noite' : undefined}
              data-map-pill-night="true"
              className={
                v6
                  ? 'shrink-0'
                  : 'inline-flex shrink-0 items-center gap-1.5 rounded-pill px-2 py-0.5 text-[12px] font-semibold'
              }
              style={v6 ? undefined : { background: MAP_NIGHT_FILL, color: MAP_NIGHT_INK }}
            >
              <Moon aria-hidden className="h-4 w-4 fill-current" />
              {nightWord}
            </span>
            <span className="shrink-0 text-fg-muted"> · </span>
            <span className="truncate font-medium">{timeNow}</span>
          </>
        ) : (
          <span className="font-medium">{timeNow}</span>
        )
      ) : frameNight ? (
        <>
          <span data-mr="pl-noite" data-map-pill-night="true" className="shrink-0">
            <Moon aria-hidden className="h-4 w-4 fill-current" />
            {nightWord}
          </span>
          <span className="shrink-0 text-fg-muted"> · </span>
          <span className="truncate font-mono font-semibold tabular-nums">
            {live ? formatHourLabel(frameTime, locale) : stepLabel}
          </span>
        </>
      ) : live ? (
        <>
          <span className="shrink-0 text-fg-muted">{timeNow} · </span>
          <span className="truncate font-mono font-semibold tabular-nums">{formatHourLabel(frameTime, locale)}</span>
        </>
      ) : (
        <span
          className="truncate font-mono font-semibold tabular-nums"
          // Na pele v6 o texto fica em espuma (`--fg`): «Não dá» (#A8464A) dava 3,2:1 a 15 px (#458).
          style={{ color: v6 ? 'rgb(var(--fg))' : 'rgb(var(--verdict))' }}
        >
          {stepLabel}
        </span>
      )}
      <ChevronDown
        aria-hidden
        className={`h-3.5 w-3.5 shrink-0 text-fg-muted transition-transform duration-150 ${scrubVisible ? 'rotate-180' : ''}`}
      />
    </button>
  ) : null;

  return (
    <>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-map-time-live
      >
        {jumpAnnouncement}
      </span>

      {isMobile ? (
        <div
          data-map-mobile-topbar
          className="pointer-events-none absolute top-3 left-3 right-16 z-[1160] flex items-center gap-1.5"
        >
          {leadingSlot}
          {timePill}
        </div>
      ) : (
        timePill
      )}

      {!timeHidden && showNextMorning && (
        <button
          type="button"
          data-map-next-morning
          onClick={() => {
            pendingJumpFocusRef.current = true;
            pendingJumpSportRef.current = sport;
            setJumpAnnouncement('');
            onJumpNextMorning?.(inViewIds);
          }}
          className={
            isMobile
              ? 'absolute top-[62px] left-3 z-[1150] inline-flex h-11 items-center gap-1.5 whitespace-nowrap rounded-pill border border-divider bg-bg-elevated px-3.5 text-[13px] font-semibold text-fg shadow-card transition-colors hover:border-divider-strong'
              : 'absolute top-[110px] left-1/2 z-[1150] inline-flex h-11 -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-pill border border-divider bg-bg-elevated px-3.5 text-[13px] font-semibold text-fg shadow-card transition-colors hover:border-divider-strong'
          }
        >
          <Sunrise aria-hidden className="h-4 w-4 text-accent" />
          <span>{nextMorning}</span>
        </button>
      )}

      {!timeHidden && scrubVisible && (
        <div
          className="map-scrub-wrap pointer-events-none absolute left-0 right-3 z-[1140] flex justify-center"
          style={{
            bottom: sheetLift ?? 40,
            transition: 'bottom var(--sheet-snap-ms, 0ms) cubic-bezier(0.32,0.72,0,1)',
          }}
        >
          <section
            id="map-hours-scrubber-card"
            ref={scrubRef}
            data-map-hours-scrubber
            data-map-time-track-mode="hours"
            data-mr={v6 ? 'regua' : undefined}
            data-compacto={v6 && isMobile ? '' : undefined}
            aria-label={timeScrubLabel}
            className="pointer-events-auto w-[min(560px,100%)] rounded-surface border border-divider bg-bg-elevated px-3.5 pb-2 pt-2.5 shadow-card"
          >
            {/* Cabeçalho NUMA linha (CORRECCOES-24SET M6#1): label + hint
                com truncate (o hint é muto, não é um nome) e «Agora» fixo;
                os chips de maré/térmica só entram no desktop — no mobile
                rebentavam a linha e esmagavam o texto. Botão play com o
                estilo .ib da maquete (transparente, ícone 18 px tinta fg —
                nunca uma caixa branca vazia). */}
            <div className="mb-2 flex items-center gap-2">
              <button
                type="button"
                data-map-hours-play
                aria-pressed={!hoursHudPaused}
                aria-label={hoursHudPaused ? timePlay : timePause}
                onClick={() => onUserPausedChange(!hoursUserPaused)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-input text-fg transition-colors hover:bg-surface-2/[0.08]"
              >
                {hoursHudPaused ? (
                  <Play aria-hidden className="h-[18px] w-[18px] fill-current" />
                ) : (
                  <Pause aria-hidden className="h-[18px] w-[18px] fill-current" />
                )}
              </button>
              {/* M7-C: no mobile a dica usa a versão curta (mapUiChrome
                  .scrubBestHintShort) e PODE quebrar para segunda linha —
                  nunca reticências. No desktop mantém o truncate de uma
                  linha (o texto lá cabe). */}
              <span
                data-mr={v6 ? 'r-tit' : undefined}
                className={`min-w-0 text-meta text-fg-muted ${isMobile ? 'leading-snug' : 'truncate'}`}
              >
                <b className="font-semibold text-fg">{stepLabel}</b>
                <span className="text-[11px] text-fg-subtle">
                  {' · '}{isMobile ? scrubBestHintShort : scrubBestHint}
                </span>
              </span>
              <span className="flex-1" />
              {!isMobile && timeTrackChips}
              <button
                type="button"
                data-map-hours-now
                onClick={() => {
                  cancelPendingJumpFocus();
                  onIndexChange(0);
                }}
                className="min-h-8 shrink-0 whitespace-nowrap rounded-input px-2.5 text-[12px] font-medium text-fg-muted transition-colors hover:bg-surface-2/[0.08] hover:text-fg"
              >
                {timeNow}
              </button>
            </div>

            {/* Barras + range invisível por cima (pointer/keyboard/E2E). */}
            {diasV6.length > 0 && (
              <div
                data-mr={v6 ? 'r-dias' : undefined}
                className="grid"
                style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }}
                aria-hidden
              >
                {diasV6.map((g) => (
                  <span
                    key={g.chave}
                    data-mr={v6 ? 'r-dn' : undefined}
                    style={{ gridColumn: `${g.ini + 1} / span ${g.len}` }}
                  >
                    {g.rotulo}
                  </span>
                ))}
              </div>
            )}
            <div className="map-scrub-bars relative">
              <div
                data-mr={v6 ? 'r-cels' : undefined}
                className="grid h-14 items-end gap-[3px]"
                style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }}
                aria-hidden
              >
                {times.map((iso, i) => {
                  const v = best[i] ?? 0;
                  const on = i === frame;
                  // B3: a pele lê o `null` do motor («–» de noite), não a janela fixa 20–07.
                  const raw = best[i] ?? null;
                  return (
                    <div
                      key={iso}
                      data-mr={v6 ? 'r-c' : undefined}
                      data-on={v6 && on ? '' : undefined}
                      data-dia-ini={v6 && inicioDia.has(i) ? '' : undefined}
                      className={`relative h-full rounded-[3px] ${!v6 && night[i] ? 'bg-[rgb(var(--fg)/0.05)]' : ''}`}
                    >
                      {i === 0 && (
                        <i className="absolute -top-1 bottom-0 left-1/2 border-l border-dashed border-fg-subtle/70" />
                      )}
                      <div
                        data-mr={v6 ? 'r-bar' : undefined}
                        data-tier={v6 && raw != null ? getScoreTier(raw) : undefined}
                        data-noite={v6 && raw == null ? '' : undefined}
                        className="absolute bottom-0 left-0 right-0 rounded-[3px_3px_1px_1px]"
                        style={{
                          height: `${Math.max(8, v)}%`,
                          background: `rgb(var(${getScoreCssVar(v)}))`,
                          opacity: on ? 1 : 0.32,
                        }}
                      >
                        {v6 ? notaReguaV6(raw) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
              <input
                ref={rangeRef}
                type="range"
                min={0}
                max={n - 1}
                step={1}
                value={frame}
                aria-label={timeScrubLabel}
                aria-valuetext={scrubValueText
                  .replace('{time}', formatHourLong(frameTime, locale))
                  .replace(
                    '{score}',
                    !v6
                      ? frameBest == null ? '—' : String(frameBest)
                      : frameNight ? t.mapUiMarkers.nightAria : notaReguaV6(frameBest),
                  )}
                onChange={(e) => {
                  cancelPendingJumpFocus();
                  // Maquete: qualquer interacção pára o autoplay.
                  onUserPausedChange(true);
                  onIndexChange(Number(e.target.value));
                }}
                onPointerDown={() => {
                  cancelPendingJumpFocus();
                  onUserPausedChange(true);
                  onScrubbingChange(true);
                }}
                onKeyDown={() => {
                  cancelPendingJumpFocus();
                }}
                onPointerUp={() => onScrubbingChange(false)}
                onPointerCancel={() => onScrubbingChange(false)}
                onBlur={() => onScrubbingChange(false)}
                className="absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
              />
            </div>

            {/* Ticks canónicos anti-colisão — prioridade à mudança de dia. */}
            <div
              ref={axisRef}
              data-mr={v6 ? 'r-eixo' : undefined}
              className="relative mt-1 h-4 font-mono text-[10px] tabular-nums text-fg-subtle"
              aria-hidden
            >
              {/* `left` já vem clampado às bordas pelo algoritmo — é a
                  caixa que foi testada contra colisões. */}
              {ticks.map((tick) => (
                <span
                  key={tick.index}
                  className="absolute top-0 whitespace-nowrap"
                  style={{ left: tick.left }}
                >
                  {tick.label}
                </span>
              ))}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
