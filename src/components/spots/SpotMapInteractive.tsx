'use client';

import { isOceanFieldSpot } from '@/lib/mapHsField';
import { useEffect, useRef, useState, useCallback, useMemo, startTransition, type ComponentProps } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { getTranslation, validateLocale } from '@/lib/i18n';
import { unlockPageInteraction } from '@/lib/mapFullscreen';
import type { GridSportFilter } from '@/lib/sportRatings';
import type { MapFullscreenHudProps } from './mapHudTypes';
import type { MapSpotSheetData } from './MapSpotSheet';
import type { BasemapMode } from './MapLayerToggle';
import {
  SPOT_REGION_ZOOM,
  MAP_CLUSTER_LS_KEY,
  MAP_WIND_LS_KEY,
  MAP_ONLY_ON_LS_KEY,
} from '@/lib/map-constants';
import type { MapSpotData } from './mapSpotData';
import {
  readClusterPref,
  readWindPref,
  readOnlyOnPref,
  defaultDesktopSeaModeForSport,
  hasStoredSeaModePref,
  isMobileViewport,
} from './mapHudPrefs';
import type { MapSeaMode } from './map/components/MapSeaModeSwitch';
import { exploreViewBoundsFromSpots } from './mapMarkers';

// ─── Orquestrador + compartimentos (docs/design/MAP-ZONES.md) ───
import { useMapCore } from './map/hooks/useMapCore';
import { useMapOceanMask } from './map/hooks/useMapOceanMask';
import { MapUiProvider, type MapUiActions, type MapUiData } from './map/MapUiContext';
import {
  useMapLayersBase,
  useMapLayersFields,
} from './map/zones/MapLayersZone';
import { useMapChromeZone } from './map/zones/MapChromeZone';
import { useMapExploreZone } from './map/zones/MapExploreZone';
import { useMapMarkersZone } from './map/zones/MapMarkersZone';
import { useMapPressureIsobars } from './map/hooks/useMapPressureIsobars';

// #458: a pele v6 mora neste componente também fora do /mapa (mapa embebido
// das listagens) — sem o CSS os ganchos `data-ms`/`data-pele` ficavam por
// vestir (ficha sem barras de previsão, marcadores sem cromo v6). Fontes v6
// (Barlow) ficam de fora: a exceção tipográfica é só para superfícies /mapa
// (skill ventu-premium-frontend).
import '@/styles/mapa-pele-v6.css';
import '@/styles/mapa-pele-ponteiro.css';

// M7-F: as vistas das zonas vivem em chunks dinâmicos próprios. A
// avaliação do chunk principal dividia-se numa única tarefa de ~220 ms
// (trace Lighthouse) — com cada vista no seu ficheiro a avaliação parte-se
// em tarefas separadas (cada uma com a isenção de 50 ms do TBT) e a
// pré-visualização de spot nem chega a carregar até ao primeiro clique.
// Renderizadas só em `isReady`, carregam em paralelo com o primeiro tile.
const MapChromeZone = dynamic(() => import('./map/zones/MapChromeZoneView'));
const MapLayersZone = dynamic(() => import('./map/zones/MapLayersZoneView'));
const MapExploreZone = dynamic(() => import('./map/zones/MapExploreZoneView'));
const MapMarkersZone = dynamic(() => import('./map/zones/MapMarkersZoneView'));
import {
  scoreAtHour,
} from '@/lib/mapHours';
import { isLiveMapNight, mapNightAppliesTo } from '@/lib/mapNight';
import { MAP_ON_THRESHOLD, spotMatchesSportFilter, spotMeetsOnFilter } from '@/lib/gridSpotFilters';
import MapControls from './map/components/MapControls';

type SpotData = MapSpotData;

type MapHudProps = Omit<MapFullscreenHudProps, 'isPt' | 'visible'>;

interface SpotMapInteractiveProps {
  spotsData: SpotData[];
  /**
   * Spots que alimentam os campos ambientais (Hs, SST, correntes, vento) —
   * SEM os filtros de modalidade/região/nível/«Só a bombar». Por omissão
   * usa `spotsData`.
   */
  fieldSpotsData?: SpotData[];
  selectedSport: GridSportFilter;
  selectedRegion: string;
  locale: string;
  onSpotSelect?: (spotId: string) => void;
  /**
   * Fired once when the Leaflet map is initialized (container + controls)
   * — the signal hosts use to swap a loading poster for the interactive map
   * (homepage hero). Optional; hosts without a poster ignore it.
   */
  onReady?: () => void;
  mapHud?: MapHudProps;
  onFullscreenChange?: (isFullscreen: boolean) => void;
  embedMode?: 'default' | 'hero';
  initialFullscreen?: boolean;
  initialRadarEnabled?: boolean;
  initialNauticalChartEnabled?: boolean;
  initialHoursEnabled?: boolean;
  initialHourOfDay?: number | null;
  /** Deep link `?dia=` (#273, vindo da home): com `?t=`, a frame de hoje+dia. */
  initialDay?: number | null;
  initialBuoysEnabled?: boolean;
  initialHsEnabled?: boolean;
  initialSstEnabled?: boolean;
  initialCurrentsEnabled?: boolean;
  /** Deep link `?swell=1` — camada «Ondulação» (grelha de modelo). */
  initialSwellEnabled?: boolean;
  initialWindEnabled?: boolean;
  /** Deep link `?wind=0` — selector «Nenhum» partilhado: força o vento desligado. */
  initialWindDisabled?: boolean;
  initialGoesIrEnabled?: boolean;
  initialStormsEnabled?: boolean;
  initialWarnAreasEnabled?: boolean;
  initialCoastalWarningsEnabled?: boolean;
  initialIsobarsEnabled?: boolean;
  initialBasemap?: BasemapMode;
  focusSpotId?: string;
  /** `?spot=…&de=home` (#273): o deep link abre o detalhe do spot (pré-visualização / sheet). */
  openSpotDetail?: boolean;
  initialCenter?: [number, number] | undefined;
  initialZoom?: number;
  fullscreenBelowHeader?: boolean;
  onExitFullscreen?: () => void;
}

export default function SpotMapInteractive({
  spotsData,
  fieldSpotsData,
  selectedSport,
  selectedRegion,
  locale,
  onSpotSelect,
  onReady,
  mapHud,
  onFullscreenChange,
  embedMode = 'default',
  initialFullscreen = false,
  initialRadarEnabled = false,
  initialNauticalChartEnabled = false,
  initialHoursEnabled = false,
  initialHourOfDay = null,
  initialDay = null,
  initialBuoysEnabled = false,
  initialHsEnabled = false,
  initialSstEnabled = false,
  initialCurrentsEnabled = false,
  initialSwellEnabled = false,
  initialWindEnabled = false,
  initialWindDisabled = false,
  initialGoesIrEnabled = false,
  initialStormsEnabled = false,
  initialWarnAreasEnabled = false,
  initialCoastalWarningsEnabled = false,
  initialIsobarsEnabled = false,
  initialBasemap,
  focusSpotId,
  openSpotDetail = false,
  initialCenter,
  initialZoom,
  fullscreenBelowHeader = false,
  onExitFullscreen: onExitFullscreenOverride,
}: SpotMapInteractiveProps) {
  const isHeroEmbed = embedMode === 'hero';
  const mapRef = useRef<HTMLDivElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);
  const windButtonRef = useRef<HTMLButtonElement>(null);
  const onSpotSelectRef = useRef(onSpotSelect);
  const mountedRef = useRef(true);
  const prevFocusRef = useRef<Element | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    onSpotSelectRef.current = onSpotSelect;
  }, [onSpotSelect]);

  const isPt = locale === 'pt';
  const t = getTranslation(validateLocale(locale));

  // ── Core map ──
  // Ref lida pelo iconCreateFunction dos clusters (criado uma vez no init) —
  // espelha o estado do toggle de vento; o efeito abaixo mantém-na em sync.
  const core = useMapCore({
    containerRef: mapRef,
    isHeroEmbed,
    locale,
    // Bounds da vista «Explorar» conhecidos logo ao montar (spots estáticos +
    // prefs lidas do localStorage) — o mapa nasce enquadrado, sem pedir tiles
    // do zoom default. Deep links com initialCenter enquadram o seu próprio
    // setView, por isso ficam sem bounds aqui.
    // Deep link ?basemap=sat — entra no modo satélite sem gravar a pref.
    initialBasemap,
    initialViewBounds: isHeroEmbed || initialCenter
      ? null
      : exploreViewBoundsFromSpots(
          readOnlyOnPref()
            ? spotsData.filter((d) => spotMeetsOnFilter(d, selectedSport))
            : spotsData,
          selectedRegion,
        ),
    // O painel nasce aberto (panelCollapsed=false) — o fit inicial reserva-o.
    exploreChrome: { enabled: Boolean(mapHud) && initialFullscreen, panelCollapsed: false },
    // B6: recolor v6 da base «Mapa» (só com a pele e a flag própria).
    recolorV6: mapHud?.pele === 'v6' && mapHud.peleBase === true,
    // #458: a pele é toda escura — com .theme-ocean o basemap não pode ir a
    // claro (traços de vento brancos sobre fundo branco = invisíveis).
    peleV6: mapHud?.pele === 'v6',
  });
  const {
    mapInstanceRef, LRef, isReady, clusterReady, basemapMode, isMobile,
    tileState, retryBasemap,
    handleBasemapChange, clusterGroupRef, markersGroupRef,
    radarOverlayRef, isobathsLayerRef, coastalLayerRef, buoyLayerRef, markersCacheRef,
  } = core;

  // ── Máscara vectorial do oceano (só satélite; chunk + dados em idle) ──
  useMapOceanMask({ mapInstanceRef, LRef, isReady, basemapMode, credit: t.map.waterCredit });

  // ── Ready signal (loading-poster swap) ──
  const onReadyRef = useRef(onReady);
  const readyFiredRef = useRef(false);
  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);
  useEffect(() => {
    if (isReady && !readyFiredRef.current) {
      readyFiredRef.current = true;
      onReadyRef.current?.();
    }
  }, [isReady]);

  // M7-F — montagem das vistas numa transição: o render concorrente do
  // React fatia o trabalho em tarefas <50 ms (isenção do TBT) em vez de um
  // commit síncrono de ~200 ms com painel+pilha+legenda. Só a fase de
  // commit (mutação DOM) continua atómica — e só acontece uma vez.
  const [zonesOn, setZonesOn] = useState(false);
  useEffect(() => {
    if (isReady && !zonesOn) startTransition(() => setZonesOn(true));
  }, [isReady, zonesOn]);

  // ── Estado partilhado (vive no orquestrador; exposto às zonas via
  //    MapUiContext — docs/design/MAP-ZONES.md) ──
  const [clusterEnabled, setClusterEnabled] = useState(readClusterPref);
  // Deep link ?wind=1 — mesma semântica do ?radar=1: força ON sem gravar a pref.
  const [windEnabled, setWindEnabled] = useState<boolean>(
    () => !initialWindDisabled && !initialSstEnabled && (initialWindEnabled || readWindPref(selectedSport)),
  );
  const [onlyOnEnabled, setOnlyOnEnabled] = useState(readOnlyOnPref);
  const [isFullscreen, setIsFullscreen] = useState(initialFullscreen);
  const [sheetSpot, setSheetSpot] = useState<MapSpotSheetData | null>(null);

  // ── Zona de camadas: estado base (radar, 48 h, boias, isóbatas, …) ──
  const layersBase = useMapLayersBase({
    mapInstanceRef,
    LRef,
    radarOverlayRef,
    isobathsLayerRef,
    coastalLayerRef,
    buoyLayerRef,
    isReady,
    locale,
    isFullscreen,
    isHeroEmbed,
    focusSpotId,
    initialRadarEnabled,
    initialNauticalChartEnabled,
    initialHoursEnabled,
    initialHourOfDay,
    initialDay,
    initialBuoysEnabled,
    initialGoesIrEnabled,
    initialStormsEnabled,
    initialWarnAreasEnabled,
    initialCoastalWarningsEnabled,
    t,
  });
  const {
    radarData, radarEnabled, radarFrameIndex, radarUserPaused, radarPrefSet,
    radarBusySources, radarLift,
    toggleRadar, handleRadarFrameChange, handleRadarUserPausedChange,
    handleResetRadar, handleRadarImmersionOpen,
    radarFrameList, radarLabel, radarHint, radarUnavailable, radarAttributionLabel,
    nauticalChartEnabled, isobathsData, toggleNauticalChart,
    goesIrEnabled, toggleGoesIr,
    goesIrFrameList, goesIrFrameIndex, goesIrUserPaused, goesIrSource,
    handleGoesIrFrameChange, handleGoesIrUserPausedChange,
    stormsEnabled, stormsUnavailable, toggleStorms,
    warnAreasEnabled, warnAreasUnavailable, toggleWarnAreas,
    coastalWarningsEnabled, toggleCoastalWarnings, coastalWarningsLabel,
    hoursFile, hoursOn, hoursLive, hoursFrame, hoursUserPaused, hoursPrefSet,
    hoursUnavailable, hoursTimes, toggleHours, handleHoursFrameChange,
    handleHoursUserPausedChange, jumpToNextDaylight, handleResetHours,
    buoysEnabled, toggleBuoys,
    attributionHtml,
  } = layersBase;

  // Arcos por pin sempre que o marcador individual está visível — mesmo com
  // cluster ligado (os pins dentro de clusters nem chegam ao mapa; ao
  // desagrupar já nascem com o anel — o vento nunca «desaparece» a meio do zoom).
  const showWindOnMarkers = windEnabled && !isHeroEmbed;
  const activeCluster = isHeroEmbed ? true : clusterEnabled;

  // Deep links ?radar=1 / ?nauticalChart=1 (e legado ?isobaths=1) handled
  // by useMapLayers initial state —
  // sem efeitos de mount nem toque na preferência persistida (que só se grava
  // ao desligar ou ao toggle manual). Um efeito aqui seria uma corrida com o
  // mount do mapa (chunk dinâmico) e poderia nunca correr ou togglar duas vezes.

  // ── Fullscreen ──
  const router = useRouter();
  const enterFullscreen = useCallback(() => {
    if (!mapHud) {
      const search = typeof window !== 'undefined' ? window.location.search : '';
      router.push(`/${locale}/mapa/${search}`);
      return;
    }
    prevFocusRef.current = document.activeElement;
    setIsFullscreen(true);
  }, [mapHud, locale, router]);
  const exitFullscreen = useCallback(() => {
    setSheetSpot(null);
    if (onExitFullscreenOverride) onExitFullscreenOverride();
    else setIsFullscreen(false);
    unlockPageInteraction();
  }, [onExitFullscreenOverride]);
  useEffect(() => { onFullscreenChange?.(isFullscreen); }, [isFullscreen, onFullscreenChange]);
  useEffect(() => {
    if (isFullscreen) {
      requestAnimationFrame(() => {
        const exitBtn = document.querySelector<HTMLElement>('[data-map-exit-fullscreen]');
        exitBtn?.focus();
      });
    } else if (prevFocusRef.current instanceof HTMLElement) {
      prevFocusRef.current.focus();
      prevFocusRef.current = null;
    }
  }, [isFullscreen]);
  useEffect(() => {
    if (!isFullscreen) { unlockPageInteraction(); return; }
    document.body.classList.add('ventu-map-fullscreen-open');
    document.body.style.overflow = 'hidden';
    return () => { unlockPageInteraction(); };
  }, [isFullscreen]);
  // ── Toggle handlers ──
  const toggleCluster = useCallback(() => {
    setClusterEnabled((prev) => {
      const next = !prev;
      try { localStorage.setItem(MAP_CLUSTER_LS_KEY, next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  }, []);
  const toggleWind = useCallback(() => {
    // Independente do cluster: ligado nos pins (desagrupado) ou como seta
    // média da zona na orla dos clusters — nunca explode a vista.
    setWindEnabled((prev) => {
      const next = !prev;
      try { localStorage.setItem(MAP_WIND_LS_KEY, next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  }, []);
  // Estado explícito (selector «Vento | Ondulação | Água | Nenhum» do /mapa).
  const setWindOn = useCallback((on: boolean, persist = true) => {
    setWindEnabled(on);
    if (persist) {
      try { localStorage.setItem(MAP_WIND_LS_KEY, on ? '1' : '0'); } catch { /* noop */ }
    }
  }, []);
  const toggleOnlyOn = useCallback(() => {
    setOnlyOnEnabled((prev) => {
      const next = !prev;
      try { localStorage.setItem(MAP_ONLY_ON_LS_KEY, next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  }, []);

  // ── Escape key ──
  useEffect(() => {
    if (!isFullscreen && !sheetSpot) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Um overlay por cima (pesquisa, legenda do vento, menu de camadas,
      // diálogo) já tratou este Escape — fecha só a camada de cima e NUNCA
      // sai do /mapa para a homepage.
      if (e.defaultPrevented) return;
      // Escape a escrever num campo de texto (ex. pesquisa) nunca sai do mapa.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLInputElement &&
            !['range', 'checkbox', 'radio', 'button', 'submit'].includes(target.type)))
      ) {
        return;
      }
      if (sheetSpot) { e.preventDefault(); setSheetSpot(null); return; }
      if (isFullscreen) exitFullscreen();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, sheetSpot, exitFullscreen]);

  // ── Initial center deep link ──
  const initialCenterDoneRef = useRef(false);
  useEffect(() => {
    if (!initialCenter || initialCenterDoneRef.current || !isReady) return;
    if (!mapInstanceRef.current) return;
    initialCenterDoneRef.current = true;
    mapInstanceRef.current.setView(initialCenter, initialZoom ?? SPOT_REGION_ZOOM, { animate: false });
    // Mark centering complete so tests can wait for it instead of racing
    // the map init (which exposes __RADAR_MAP__ before setView runs).
    if (typeof window !== 'undefined' && (window as any).__RADAR_TEST__) {
      (window as any).__RADAR_CENTERED__ = true;
    }
  }, [initialCenter, initialZoom, isReady, mapInstanceRef]);

  // ── Visible spots (derivação partilhada: marcadores, lista, campos) ──
  /* `scoreAtHour`: número = score da hora; `null` = o v6 não dá nota nessa
     hora (noite / sem dados, #218 D3); `undefined` = sem série (fica o score
     ao vivo). Nas modalidades v6 (surf, kitesurf, windsurf, bodyboard,
     foil, big-wave) e em «Todas» (`best`, quando as v6 estão todas de
     noite) o `null` entra no mapa como `null` → marcador, lista, cluster e
     pré-visualização mostram «noite» sem número (opção 1 do D3, alargada no
     PR 6). SUP e wakeboard (motor antigo) nunca mostram noite. Os spots de
     noite ficam também num conjunto à parte para o «Só ON». */
  const { hourScores, hourNight } = useMemo(() => {
    if (!hoursLive || !hoursFile) {
      if (!mapNightAppliesTo(selectedSport)) return { hourScores: null, hourNight: null };
      const map = new Map<string, number | null>();
      const night = new Set<string>();
      for (const d of spotsData) {
        if (isLiveMapNight(d, selectedSport)) {
          night.add(d.spot.id);
          map.set(d.spot.id, null);
        }
      }
      if (night.size === 0) return { hourScores: null, hourNight: null };
      return { hourScores: map, hourNight: night };
    }
    const map = new Map<string, number | null>();
    const night = new Set<string>();
    const nightShown = mapNightAppliesTo(selectedSport);
    for (const d of spotsData) {
      const n = scoreAtHour(hoursFile, d.spot.id, selectedSport, hoursFrame);
      if (n === null) {
        night.add(d.spot.id);
        if (nightShown) map.set(d.spot.id, null);
      } else if (n !== undefined) map.set(d.spot.id, n);
    }
    return { hourScores: map, hourNight: night };
  }, [hoursLive, hoursFile, selectedSport, hoursFrame, spotsData]);

  const timeBaseSpots = useMemo(
    () =>
      spotsData.filter((d) => {
        if (!spotMatchesSportFilter(d, selectedSport)) return false;
        if (selectedSport === 'big-wave' && d.spot.type !== 'big-wave') return false;
        return true;
      }),
    [spotsData, selectedSport],
  );

  const visibleSpots = useMemo(() => {
    if (!onlyOnEnabled) return spotsData;
    if (hourScores) {
      return timeBaseSpots.filter((d) => {
        // noite (v6 sem nota nessa hora): não está «ON»
        if (hourNight?.has(d.spot.id)) return false;
        const hour = hourScores.get(d.spot.id);
        if (hour == null) return spotMeetsOnFilter(d, selectedSport);
        return hour >= MAP_ON_THRESHOLD;
      });
    }
    return spotsData.filter((d) => spotMeetsOnFilter(d, selectedSport));
  }, [spotsData, timeBaseSpots, onlyOnEnabled, selectedSport, hourScores, hourNight]);

  // Campos ambientais (Hs/SST/correntes/vento) interpolam a partir de TODOS
  // os spots vivos — o mar não muda com o filtro de modalidade/região/nível
  // nem com «Só a bombar».
  const fieldSource = fieldSpotsData ?? spotsData;
  const hsSpots = useMemo(
    () =>
      fieldSource.map((d) => ({
        id: d.spot.id,
        lat: d.spot.lat,
        lon: d.spot.lon,
        type: d.spot.type,
        bestSwell: d.spot.bestSwell,
      })),
    [fieldSource],
  );

  // Símbolos de ondulação (seta + chevrons) só nos spots VISÍVEIS — o campo
  // em si vem da grelha de modelo e não depende de filtros.
  const swellSpots = useMemo(
    () =>
      visibleSpots
        .filter((d) => isOceanFieldSpot({ type: d.spot.type, bestSwell: d.spot.bestSwell }))
        .map((d) => ({ id: d.spot.id, lat: d.spot.lat, lon: d.spot.lon })),
    [visibleSpots],
  );

  const [initialSportDefaultSwell] = useState<boolean>(
    () =>
      !initialWindEnabled &&
      !initialWindDisabled &&
      !initialSstEnabled &&
      !isMobileViewport() &&
      !hasStoredSeaModePref() &&
      defaultDesktopSeaModeForSport(selectedSport) === 'swell',
  );
  const userPinnedSeaModeRef = useRef<boolean>(
    initialWindEnabled ||
      initialWindDisabled ||
      initialSwellEnabled ||
      initialSstEnabled ||
      hasStoredSeaModePref(),
  );
  const pinManualSeaMode = useCallback(() => {
    userPinnedSeaModeRef.current = true;
  }, []);

  // ── Zona de camadas: campos interpolados + itens do menu + legenda ──
  const fields = useMapLayersFields({
    mapInstanceRef,
    LRef,
    isReady,
    isFullscreen,
    isHeroEmbed,
    isMobile,
    initialHsEnabled,
    initialSstEnabled,
    initialSstDisabled: initialWindEnabled || initialWindDisabled || initialSwellEnabled,
    initialCurrentsEnabled,
    initialSwellEnabled: initialSwellEnabled || initialSportDefaultSwell,
    // ?wind=1 / ?wind=0 explícitos vencem a pref gravada da «Ondulação»
    // (o ?swell=1 continua a ganhar — initialSwellEnabled vem primeiro).
    initialSwellDisabled: initialWindEnabled || initialWindDisabled || initialSstEnabled,
    swellSpots,
    locale,
    base: layersBase,
    hsSpots,
    windEnabled,
    setWindOn,
    onManualSeaMode: pinManualSeaMode,
    pele: mapHud?.pele ?? null,
    t,
  });
  const {
    hsEnabled, hsUnavailable, toggleHs,
    sstEnabled, sstUnavailable, toggleSst,
    currentsEnabled, currentsUnavailable, toggleCurrents,
    swellEnabled, swellUnavailable, toggleSwell,
    seaMode, setSeaMode,
    layerCopy, sheetLayers, legendLayerProps,
  } = fields;

  // Desktop sem escolha manual prévia: a camada do mar acompanha a modalidade
  // (Surf/Bodyboard → Ondulação; restantes → Vento) até o utilizador escolher.
  const handleSeaModeChange = useCallback(
    (mode: MapSeaMode) => {
      userPinnedSeaModeRef.current = true;
      setSeaMode(mode);
    },
    [setSeaMode],
  );
  const prevSportForSeaRef = useRef<GridSportFilter | undefined>(selectedSport);
  useEffect(() => {
    if (prevSportForSeaRef.current === selectedSport) return;
    prevSportForSeaRef.current = selectedSport;
    if (!isFullscreen || isHeroEmbed || isMobile || userPinnedSeaModeRef.current) return;
    setSeaMode(defaultDesktopSeaModeForSport(selectedSport), false);
  }, [selectedSport, isFullscreen, isHeroEmbed, isMobile, setSeaMode]);

  // ── Overlay de pressão atmosférica (isóbaras 4 em 4 hPa + centros H/L) ──
  const {
    isobarsEnabled,
    isobarsUnavailable,
    toggleIsobars,
  } = useMapPressureIsobars({
    mapInstanceRef,
    LRef,
    isReady,
    isFullscreen,
    isHeroEmbed,
    initialEnabled: initialIsobarsEnabled,
    activeTimeIso: hoursLive ? (hoursTimes[hoursFrame] ?? null) : null,
    basemapMode,
  });

  // ── Zona de cromo: localizar/partilhar, legenda de vento, trilho temporal ──
  const chrome = useMapChromeZone({
    mapInstanceRef,
    observeRef: mapRef,
    isReady,
    locale,
    selectedSport,
    selectedRegion,
    selectedDifficulty: mapHud?.selectedDifficulty,
    windEnabled,
    radarEnabled,
    radarFrameList,
    radarFrameIndex,
    radarBusySources,
    radarUserPaused,
    hoursOn,
    hoursLive,
    hoursTimes,
    hoursFrame,
    hoursUserPaused,
    hoursFile,
    hoursUnavailable,
    nauticalChartEnabled,
    buoysEnabled,
    hsEnabled,
    sstEnabled,
    currentsEnabled,
    swellEnabled,
    basemapMode,
    goesIrEnabled,
    isobarsEnabled,
    stormsEnabled,
    warnAreasEnabled,
    coastalWarningsEnabled,
    handleHoursFrameChange,
    handleHoursUserPausedChange,
    jumpToNextDaylight,
    handleRadarFrameChange,
    handleRadarUserPausedChange,
    t,
  });
  const {
    locate, locating, handleShareView,
    windLegendOpen, openWindLegend, closeWindLegend,
    windLegendHintVisible, onMarkerInteract,
    radarScrubbing, timeTrackNode,
    exitFullscreenLabel, windLabel, windHint, windLegendHelpLabel,
  } = chrome;

  // ── Zona explorar: sheet/painel, lista do viewport, extras ──
  const explore = useMapExploreZone({
    mapInstanceRef,
    isReady,
    isFullscreen,
    mapHud,
    visibleSpots,
    hourScores,
    selectedSport,
    selectedRegion,
    locale,
    focusSpotId,
    onlyOnEnabled,
    clusterEnabled,
    toggleCluster,
    windEnabled,
    toggleWind,
    openWindLegend,
    t,
  });
  const {
    exploreSheetState, setExploreSheetState,
    panelCollapsed, setPanelCollapsed,
    openHeight, viewRows, sheetExtras,
    clusterLabel, onlyOnLabel, onlyOnHint, hudSpotCount,
  } = explore;

  // ── Zona de marcadores: pins, clusters, foco, sheet de detalhe ──
  const markers = useMapMarkersZone({
    mapInstanceRef,
    LRef,
    mapRef,
    clusterGroupRef,
    markersGroupRef,
    markersCacheRef,
    onSpotSelectRef,
    visibleSpots,
    onlyOnEnabled,
    selectedSport,
    selectedRegion,
    isReady,
    clusterReady,
    isMobile,
    isHeroEmbed,
    isFullscreen,
    activeCluster,
    showWindOnMarkers,
    locale,
    hourScores,
    onSpotSelect,
    onMarkerInteract,
    setSheetSpot,
    mapHud,
    panelCollapsed,
    // Deep link com vista própria — a primeira passagem dos marcadores não
    // re-enquadra o país por cima dela.
    skipInitialFit: Boolean(initialCenter || focusSpotId),
  });
  const { focusMapSpot } = markers;

  // Deep link ?spot= — a lista (sheet aberto no mobile / painel no desktop)
  // ganha a linha focada e o mapa enquadra o spot. Com `&de=home` (#273,
  // rótulo do mapa da home) pede-se o detalhe do spot (pré-visualização no
  // desktop, sheet no telemóvel); sem `de`, a chamada é a de sempre.
  const deepLinkFocusRef = useRef(false);
  useEffect(() => {
    if (!focusSpotId || deepLinkFocusRef.current || !isReady || !isFullscreen || !mapHud) return;
    const d = visibleSpots.find((x) => x.spot.id === focusSpotId);
    const map = mapInstanceRef.current;
    if (!d || !map) return;
    deepLinkFocusRef.current = true;
    if (isMobile) setExploreSheetState('open');
    focusMapSpot(focusSpotId, openSpotDetail);
  }, [focusSpotId, openSpotDetail, isReady, isFullscreen, mapHud, isMobile, visibleSpots, mapInstanceRef, focusMapSpot, setExploreSheetState]);

  // ── Invalidate size on fullscreen/resize ──
  useEffect(() => {
    if (!isReady || !mapInstanceRef.current) return;
    const map = mapInstanceRef.current;
    const sync = () => map.invalidateSize({ animate: false });
    sync();
    const t = window.setTimeout(sync, isMobile ? 100 : 150);
    return () => { window.clearTimeout(t); };
  }, [isFullscreen, isReady, isMobile, mapInstanceRef]);

  // ── Basemap toggle (also used by MapLayerToggle) ──
  const handleBasemapChangeLocal = useCallback((mode: BasemapMode) => {
    handleBasemapChange(mode);
  }, [handleBasemapChange]);

  // Ligar a camada «Satélite» sobre o basemap vectorial deixa a foto/MTG
  // por cima de linhas de mapa — sobre o basemap de imagem funde-se.
  // Rising edge: só na transição off→on (o utilizador pode voltar atrás
  // manualmente sem a lógica lhe competir); deep link ?goesIr=1 também
  // sugere uma vez (o ref nasce a false).
  const goesIrWasOnRef = useRef(false);
  useEffect(() => {
    const was = goesIrWasOnRef.current;
    goesIrWasOnRef.current = goesIrEnabled;
    if (goesIrEnabled && !was && basemapMode === 'map') {
      handleBasemapChange('satellite');
    }
  }, [goesIrEnabled, basemapMode, handleBasemapChange]);

  // ── Contexto partilhado (zonas consomem dados/acções via useMapUi*) ──
  const selectSpot = useCallback((spotId: string) => {
    onSpotSelectRef.current?.(spotId);
  }, []);
  const closeSpotSheet = useCallback(() => setSheetSpot(null), []);
  const uiData = useMemo<MapUiData>(() => ({
    sport: selectedSport,
    region: selectedRegion,
    locale,
    isPt,
    isReady,
    clusterReady,
    isMobile,
    isFullscreen,
    isHeroEmbed,
    hoursLive,
    hoursTimes,
    hoursFrame,
    hourScores,
    visibleSpots,
    timeSpots: timeBaseSpots,
    focusSpotId,
    sheetSpot,
    pele: mapHud?.pele ?? null,
  }), [
    selectedSport, selectedRegion, locale, isPt,
    isReady, clusterReady, isMobile, isFullscreen, isHeroEmbed,
    hoursLive, hoursTimes, hoursFrame, hourScores, visibleSpots, timeBaseSpots,
    focusSpotId, sheetSpot, mapHud?.pele,
  ]);
  // M6: «voltar à lista» do sheet de spot — acção do contexto (antes o
  // evento partilhado `ventu:open-explore-sheet`).
  const openExploreSheet = useCallback(
    () => setExploreSheetState('open'),
    [setExploreSheetState],
  );
  const uiActions = useMemo<MapUiActions>(() => ({
    selectSpot,
    focusSpot: focusMapSpot,
    openSpotSheet: setSheetSpot,
    closeSpotSheet,
    openExploreSheet,
    setHoursFrame: handleHoursFrameChange,
    toggleCluster,
    toggleWind,
    toggleOnlyOn,
  }), [
    selectSpot, focusMapSpot, closeSpotSheet, openExploreSheet,
    handleHoursFrameChange,
    toggleCluster, toggleWind, toggleOnlyOn,
  ]);

  const controls: ComponentProps<typeof MapControls> = {
    isFullscreen,
    isMobile,
    isHeroEmbed,
    clusterEnabled,
    windEnabled,
    radarEnabled,
    radarPrefSet,
    radarUnavailable,
    nauticalChartEnabled,
    onlyOnEnabled,
    coastalWarningsEnabled,
    fullscreenLabel: t.hero.exploreMap,
    clusterLabel,
    windLabel,
    windHint,
    radarLabel,
    radarHint,
    radarResetLabel: layerCopy.radarResetLabel,
    hoursEnabled: hoursOn,
    hoursUnavailable,
    hoursPrefSet,
    hoursLabel: layerCopy.hoursLabel,
    hoursHint: layerCopy.hoursHint,
    hoursResetLabel: layerCopy.hoursResetLabel,
    buoysEnabled,
    buoysLabel: layerCopy.buoysLabel,
    buoysHint: layerCopy.buoysHint,
    hsEnabled,
    hsUnavailable,
    hsLabel: layerCopy.hsLabel,
    hsHint: layerCopy.hsHint,
    sstEnabled,
    sstUnavailable,
    sstLabel: layerCopy.sstLabel,
    sstHint: layerCopy.sstHint,
    currentsEnabled,
    currentsUnavailable,
    currentsLabel: layerCopy.currentsLabel,
    currentsHint: layerCopy.currentsHint,
    swellEnabled,
    swellUnavailable,
    swellLabel: layerCopy.swellLabel,
    swellHint: layerCopy.swellHint,
    toggleSwell,
    nauticalChartLabel: layerCopy.nauticalChartLabel,
    nauticalChartHint: layerCopy.nauticalChartHint,
    goesIrEnabled,
    goesIrLabel: layerCopy.satIrLabel,
    goesIrHint: layerCopy.satIrHint,
    isobarsEnabled,
    isobarsUnavailable,
    isobarsLabel: t.mapUiLayers.layerIsobars,
    isobarsHint: isobarsUnavailable
      ? `${t.mapUiLayers.isobarsHint} — ${t.mapUiLayers.unavailable}`
      : t.mapUiLayers.isobarsHint,
    toggleIsobars,
    stormsEnabled,
    stormsLabel: layerCopy.stormsLabel,
    // Sem tempestades na região ou ficheiro stale → hint «indisponível»
    // localizado + toggle off (pintar nada parecia avaria).
    stormsHint: stormsUnavailable
      ? `${layerCopy.stormsHint} — ${t.mapUiLayers.unavailable}`
      : layerCopy.stormsHint,
    stormsUnavailable,
    warnAreasEnabled,
    warnAreasLabel: layerCopy.warnAreasLabel,
    warnAreasHint: warnAreasUnavailable
      ? `${layerCopy.warnAreasHint} — ${t.mapUiLayers.unavailable}`
      : layerCopy.warnAreasHint,
    warnAreasUnavailable,
    onlyOnLabel,
    onlyOnHint,
    windLegendHelpLabel,
    coastalWarningsLabel,
    layersLabel: layerCopy.layersMenuLabel,
    enterFullscreen,
    exitFullscreen,
    exitLabel: exitFullscreenLabel,
    toggleCluster,
    toggleWind,
    openWindLegend,
    toggleRadar,
    handleResetRadar,
    toggleHours,
    handleResetHours,
    toggleBuoys,
    toggleHs,
    toggleSst,
    toggleCurrents,
    toggleNauticalChart,
    toggleGoesIr,
    toggleStorms,
    toggleWarnAreas,
    toggleOnlyOn,
    toggleCoastalWarnings,
    windButtonRef,
    fullscreenBtnRef,
  };

  return (
    <MapUiProvider data={uiData} actions={uiActions}>
      <div
        className={
          isFullscreen
            ? fullscreenBelowHeader
              ? 'fixed left-0 right-0 bottom-0 z-[1050] w-full overflow-visible bg-surface-1/[0.04] top-16'
              : 'fixed inset-0 z-[1100] w-full overflow-visible bg-surface-1/[0.04] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
            : isHeroEmbed
              ? 'absolute inset-0 overflow-hidden bg-bg-base'
              : 'relative w-full rounded-surface border border-divider overflow-hidden bg-surface-1/[0.04]'
        }
        style={
          isFullscreen
            ? fullscreenBelowHeader
              ? { height: 'calc(100dvh - 4rem)' }
              : { height: '100dvh' }
            : isHeroEmbed
              ? undefined
              : { height: 'clamp(480px, 68vh, 720px)' }
        }
        data-map-fullscreen={isFullscreen ? 'true' : 'false'}
        data-map-hud={isFullscreen && mapHud ? 'visible' : 'hidden'}
        data-map-cluster={clusterEnabled ? 'true' : 'false'}
        data-map-wind={windEnabled ? 'true' : 'false'}
        data-map-only-on={onlyOnEnabled ? 'true' : 'false'}
        data-map-hours={hoursLive ? 'true' : 'false'}
        data-map-buoys={buoysEnabled ? 'true' : 'false'}
        data-map-hs={hsEnabled ? 'true' : 'false'}
        data-map-sst={sstEnabled ? 'true' : 'false'}
        data-map-currents={currentsEnabled ? 'true' : 'false'}
        data-map-nautical-chart={nauticalChartEnabled ? 'true' : 'false'}
        data-map-isobars={isobarsEnabled ? 'true' : 'false'}
        data-map-bathymetry={nauticalChartEnabled && !isHeroEmbed ? 'true' : 'false'}
        data-map-seamarks={nauticalChartEnabled && !isHeroEmbed ? 'true' : 'false'}
        data-map-hero-teaser={isHeroEmbed ? 'true' : undefined}
      >
        {!isReady && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-1/[0.04] z-10">
            <div className="flex flex-col items-center gap-3">
              <div className="w-8 h-8 rounded-full border-2 border-data-waves/30 border-t-data-waves animate-spin" />
              <span className="text-sm text-fg-muted">{t.map.loading}</span>
            </div>
          </div>
        )}
        {/* Trap Leaflet panes (z 200–700) so HUD / MapControls paint above tiles. */}
        <div className="absolute inset-0 z-0">
          <div
            ref={mapRef}
            role="region"
            className="w-full h-full"
            aria-label={t.spotsUi.spotsMapAria}
          />
        </div>

        {zonesOn && (
          <>
            <MapChromeZone
              t={t}
              locale={locale}
              isFullscreen={isFullscreen}
              isMobile={isMobile}
              isHeroEmbed={isHeroEmbed}
              controls={controls}
              locateLabel={t.map.locateMe}
              shareLabel={t.map.shareView}
              nauticalChartEnabled={nauticalChartEnabled}
              isobathsData={isobathsData}
              radarLift={radarLift}
              legendLayerProps={legendLayerProps}
              state={chrome}
              windButtonRef={windButtonRef}
              seaMode={seaMode}
              onSeaModeChange={handleSeaModeChange}
              pele={mapHud?.pele ?? null}
              mobileSheetExpanded={isMobile && exploreSheetState !== 'peek'}
              onCollapseSheetToPeek={() => setExploreSheetState('peek')}
            />

            <MapLayersZone
              t={t}
              locale={locale}
              isFullscreen={isFullscreen}
              isHeroEmbed={isHeroEmbed}
              isMobile={isMobile}
              tileState={tileState}
              retryBasemap={retryBasemap}
              refreshLabel={t.common.refresh}
              basemapMode={basemapMode}
              onBasemapChange={handleBasemapChangeLocal}
              radarLabel={radarLabel}
              radarEnabled={radarEnabled}
              radarPrefSet={radarPrefSet}
              radarResetLabel={layerCopy.radarResetLabel}
              toggleRadar={toggleRadar}
              handleResetRadar={handleResetRadar}
              nauticalChartEnabled={nauticalChartEnabled}
              nauticalChartLabel={layerCopy.nauticalChartLabel}
              nauticalChartHint={layerCopy.nauticalChartHint}
              toggleNauticalChart={toggleNauticalChart}
              radarData={radarData}
              radarFrameList={radarFrameList}
              radarFrameIndex={radarFrameIndex}
              radarBusyCount={radarBusySources.size}
              radarUserPaused={radarUserPaused}
              radarAttributionLabel={radarAttributionLabel}
              radarScrubbing={radarScrubbing}
              hoursOn={hoursOn}
              panelCollapsed={panelCollapsed}
              handleRadarFrameChange={handleRadarFrameChange}
              handleRadarUserPausedChange={handleRadarUserPausedChange}
              handleRadarImmersionOpen={handleRadarImmersionOpen}
              goesIrEnabled={goesIrEnabled}
              goesIrFrameList={goesIrFrameList}
              goesIrFrameIndex={goesIrFrameIndex}
              goesIrUserPaused={goesIrUserPaused}
              goesIrSource={goesIrSource}
              handleGoesIrFrameChange={handleGoesIrFrameChange}
              handleGoesIrUserPausedChange={handleGoesIrUserPausedChange}
            />

            <MapExploreZone
              mapHud={mapHud}
              isFullscreen={isFullscreen}
              isMobile={isMobile}
              state={explore}
              sheetLayers={sheetLayers}
              legendLayerProps={legendLayerProps}
              basemapMode={basemapMode}
              onBasemapChange={handleBasemapChangeLocal}
              exitFullscreenLabel={exitFullscreenLabel}
              onExitFullscreen={exitFullscreen}
              onlyOnEnabled={onlyOnEnabled}
              onToggleOnlyOn={toggleOnlyOn}
              timeTrack={timeTrackNode}
              attributionHtml={attributionHtml}
            />

            <MapMarkersZone />
          </>
        )}
      </div>
    </MapUiProvider>
  );
}
