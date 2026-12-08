'use client';

/**
 * MapChromeZoneView — vista do compartimento «cromo» (dono M2): pilha de
 * controlos, pill/scrubber temporal, legenda flutuante e modal de vento.
 *
 * Separado de MapChromeZone.tsx (M7-F): a árvore de cromo
 * (MapControlStack/MapControls, MapTimeChrome, MapLegend, WindRingLegend)
 * avalia-se num chunk próprio, carregado quando o mapa fica pronto —
 * fora da tarefa única de avaliação do chunk principal.
 */

import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type { MapPele } from '@/lib/mapPele';
import { usePathname } from 'next/navigation';
import MapControls from '../components/MapControls';
import MapControlStack from '../components/MapControlStack';
import MapLegend from '../../MapLegend';
import { MobileScaleBar } from '../../SeaFieldLegend';
import { mapNightAppliesTo } from '@/lib/mapNight';
import { getSportLabel } from '@/lib/homepageSport';
import { useMapUiData } from '../MapUiContext';
import WindRingLegend from '../../WindRingLegend';
import MapTimeChrome from '../MapTimeChrome';
import MapSeaModeSwitch, { type MapSeaMode } from '../components/MapSeaModeSwitch';
import type { IsobathContoursFile } from '@/lib/isobaths';
import type { MapChromeState } from './MapChromeZone';
import type { MapLayersFields } from './MapLayersZone';
import type { getTranslation } from '@/lib/i18n';

type MapTranslation = ReturnType<typeof getTranslation>;

interface MapChromeZoneProps {
  t: MapTranslation;
  locale: string;
  isFullscreen: boolean;
  isMobile: boolean;
  isHeroEmbed: boolean;
  controls: ComponentProps<typeof MapControls>;
  // «Perto de mim» / «Partilhar vista»
  locateLabel: string;
  shareLabel: string;
  // Legenda de camadas (props montadas pela zona de camadas)
  nauticalChartEnabled: boolean;
  isobathsData: IsobathContoursFile | null | undefined;
  radarLift: number;
  legendLayerProps: MapLayersFields['legendLayerProps'];
  // Legenda de vento
  state: Pick<
    MapChromeState,
    'locate' | 'locating' | 'handleShareView' | 'windLegendOpen' |
    'openWindLegend' | 'closeWindLegend' | 'windLegendHintVisible' |
    'mapInstanceRef' | 'zoomIn' | 'zoomOut' | 'legendPref' | 'setLegendPref' |
    'scrubOpen' | 'setScrubOpen' | 'scrubH' | 'setScrubH' |
    'hoursOn' | 'hoursLive' | 'hoursTimes' | 'hoursFrame' | 'hoursFile' | 'hoursUnavailable' |
    'hoursHudPaused' | 'hoursUserPaused' | 'hoursScrubbing' |
    'setHoursScrubbing' | 'hoursSetFrame' | 'hoursSetUserPaused' | 'jumpToNextDaylight' |
    'timeTrackChips'
  >;
  windButtonRef: React.RefObject<HTMLButtonElement | null>;
  /** Selector «Vento | Ondulação | Nenhum» (só /mapa fullscreen). */
  seaMode?: MapSeaMode;
  onSeaModeChange?: (mode: MapSeaMode) => void;
  /** Pele v6 da fase B (`?pele=v6`) — só a régua de 48 h a lê (B3). */
  pele?: MapPele | null;
  /** Em mobile, `true` quando o bottom sheet está em `half`/`open` (scrubber oculto). */
  mobileSheetExpanded?: boolean;
  /** Recolhe o bottom sheet para `peek` ao abrir o scrubber a partir da pill temporal. */
  onCollapseSheetToPeek?: () => void;
}

export default function MapChromeZone({
  t,
  locale,
  isFullscreen,
  isMobile,
  isHeroEmbed,
  controls,
  locateLabel,
  shareLabel,
  nauticalChartEnabled,
  isobathsData,
  radarLift,
  legendLayerProps,
  state,
  windButtonRef,
  seaMode,
  onSeaModeChange,
  pele = null,
  mobileSheetExpanded = false,
  onCollapseSheetToPeek,
}: MapChromeZoneProps) {
  const { sport } = useMapUiData();
  const {
    locate, locating, handleShareView,
    windLegendOpen, openWindLegend, closeWindLegend,
    windLegendHintVisible,
  } = state;

  // UX v3 §1/§2 — na rota /mapa a saída é o logo/Esc (a maquete não tem
  // botão de saída); no overlay fullscreen (/spots/ grid) a pilha precisa
  // de um «Sair» explícito — também é o alvo de foco ao entrar.
  const pathname = usePathname() || '';
  const isMapRoute =
    pathname === `/${locale}/mapa` || pathname === `/${locale}/mapa/`;

  // UX v3 §4 — legenda: preferência persistida; por omissão aberta no
  // desktop, fechada no mobile (a pilha tem o toggle em ambos).
  const legendOpen = state.legendPref ?? !isMobile;
  // A legenda sobe por cima do scrubber aberto (40 px base + altura + 12 px).
  const legendBottom = state.scrubOpen && state.hoursOn ? state.scrubH + 52 : 34;

  // §12 — no mobile a legenda ancora no topo (top-28, por baixo do selector
  // «Vento | Ondulação | Nenhum» e da pill);
  // a altura é limitada ao espaço livre acima do scrubber aberto ou do
  // topo do sheet, com scroll interno — nunca colide a 390 px.
  const [legendCap, setLegendCap] = useState<number | undefined>(undefined);
  useEffect(() => {
    // Em mobile fullscreen a legenda flutuante foi substituída pela MobileScaleBar.
    if (!isMobile || isFullscreen || !legendOpen) {
      setLegendCap(undefined);
      return;
    }
    // rAF enquanto a legenda está aberta: o sheet pode estar a animar e o
    // scrubber segue-o — uma medida única ficava obsoleta a meio do drag.
    let raf = 0;
    const measure = () => {
      const scrubTop = document
        .querySelector<HTMLElement>('[data-map-hours-scrubber]')
        ?.getBoundingClientRect().top;
      const sheetTop = document
        .querySelector<HTMLElement>('[data-explore-sheet]')
        ?.getBoundingClientRect().top;
      const bound =
        Math.min(scrubTop ?? Number.POSITIVE_INFINITY, sheetTop ?? Number.POSITIVE_INFINITY, window.innerHeight) - 8;
      // A legenda ancora a top-28 dentro do shell (que começa sob o header
      // de 48 px; por baixo do selector e da pill) → topo absoluto = 48 + 112 = 160.
      const next = Math.round(bound - 160);
      setLegendCap((prev) => (prev === next ? prev : next));
      raf = requestAnimationFrame(measure);
    };
    raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [isMobile, isFullscreen, legendOpen]);

  // Se a faixa livre não chega a 120 px (sheet a meio/aberto + scrubber),
  // o cartão flutuante é suprimido — a preferência mantém-se e a legenda
  // canónica continua no sheet (MapLegend embedded, zona M3).
  const legendVisible =
    legendOpen && (!isMobile || legendCap == null || legendCap >= 120);

  // Auditoria Android 19/11: no telemóvel o cartão (220 px a top-28) tapa
  // uma faixa do mapa. Ao começar a arrastar o mapa ele recolhe sozinho —
  // fechado é o default no mobile e o toggle da pilha volta a abri-lo.
  // pointer-events:none não serve: o cartão tem scroll próprio.
  const { mapInstanceRef, setLegendPref } = state;
  const prevSstVisibleRef = useRef(Boolean(legendLayerProps.sstVisible));
  useEffect(() => {
    const sstOn = Boolean(legendLayerProps.sstVisible);
    if (sstOn && !prevSstVisibleRef.current && !isMobile) setLegendPref(true);
    prevSstVisibleRef.current = sstOn;
  }, [legendLayerProps.sstVisible, isMobile, setLegendPref]);

  useEffect(() => {
    if (!isMobile || isFullscreen || !legendVisible) return;
    const map = mapInstanceRef.current;
    if (!map) return;
    const collapse = () => setLegendPref(false);
    map.once('dragstart', collapse);
    return () => {
      map.off('dragstart', collapse);
    };
  }, [isMobile, isFullscreen, legendVisible, mapInstanceRef, setLegendPref]);

  // Pill temporal: liga a camada «48 h» se ainda estiver desligada e
  // abre/fecha o scrubber (maquete: o toggle da camada é o interruptor
  // principal, a pill é a vista). Em mobile com o sheet em «half», recolhe
  // o sheet para «peek» para revelar o scrubber em vez de o manter oculto.
  const toggleScrub = () => {
    if (!state.hoursOn) controls.toggleHours();
    if (mobileSheetExpanded) {
      onCollapseSheetToPeek?.();
      state.setScrubOpen(true);
      return;
    }
    state.setScrubOpen(!state.scrubOpen);
  };

  return (
    <>
      {/* Auditoria 2026-09-16 (C4): o banner toast sobre o mapa saiu —
          chrome+toast cobriam ~55% do viewport mobile. O mesmo aviso vive
          agora só no chip compacto do HUD (BuoyLayerChip), ligado ao
          mesmo useBuoyLayerNotice. */}
      {isFullscreen && !isHeroEmbed ? (
        /* UX v3 §4/maquete — pilha vertical à direita: zoom (pointer fino),
           localizar, camadas, vento, legenda, partilhar. Substitui o pill
           centrado (MapControls) + os quick actions (MapQuickActions). */
        <MapControlStack
          controls={controls}
          locateLabel={locateLabel}
          shareLabel={shareLabel}
          locating={locating}
          onLocate={locate}
          onShare={handleShareView}
          onZoomIn={state.zoomIn}
          onZoomOut={state.zoomOut}
          legendOpen={legendVisible}
          onToggleLegend={() => state.setLegendPref(!legendOpen)}
          legendLabel={t.spotsMap.mapLegend}
          showLegendButton={!isMobile}
          controlsLabel={t.mapUiChrome.controlsLabel}
          zoomInLabel={t.mapUiChrome.zoomIn}
          zoomOutLabel={t.mapUiChrome.zoomOut}
          exitLabel={isMapRoute ? undefined : t.map.exitFullscreen}
          onExit={isMapRoute ? undefined : controls.exitFullscreen}
        />
      ) : (
        <MapControls {...controls} />
      )}

      {/* Selector «Vento | Ondulação | Água | Nenhum» — no desktop fica no topo-centro;
          no mobile entra no `leadingSlot` do MapTimeChrome para partilhar uma única
          linha de topo com a pill temporal (liberta ~60 px de mapa). */}
      {isFullscreen && !isHeroEmbed && !isMobile && seaMode && onSeaModeChange && (
        <div data-map-sea-mode-switch className="absolute top-3 left-1/2 z-[1160] -translate-x-1/2">
          <MapSeaModeSwitch
            value={seaMode}
            onChange={onSeaModeChange}
            compact={false}
            labels={{
              group: t.mapUiLayers.seaModeGroup,
              wind: t.mapUiLayers.seaModeWind,
              swell: t.mapUiLayers.layerSwell,
              sst: t.mapUiLayers.seaModeWater,
              none: t.mapUiLayers.seaModeNone,
            }}
          />
        </div>
      )}

      {/* Pill «Agora · HH:MM» + scrubber 48 h — topo e fundo centrados. */}
      {isFullscreen && !isHeroEmbed && (
        <MapTimeChrome
          t={t}
          locale={locale}
          isMobile={isMobile}
          hoursOn={state.hoursOn}
          hoursLive={state.hoursLive}
          hoursTimes={state.hoursTimes}
          hoursFrame={state.hoursFrame}
          hoursFile={state.hoursFile}
          hoursUnavailable={state.hoursUnavailable}
          hoursHudPaused={state.hoursHudPaused}
          hoursUserPaused={state.hoursUserPaused}
          mapInstanceRef={state.mapInstanceRef}
          onIndexChange={state.hoursSetFrame}
          onUserPausedChange={state.hoursSetUserPaused}
          onScrubbingChange={state.setHoursScrubbing}
          onJumpNextMorning={(spotIds) => {
            state.jumpToNextDaylight(sport, spotIds);
            state.setScrubOpen(true);
          }}
          scrubOpen={state.scrubOpen && !mobileSheetExpanded}
          onToggleScrub={toggleScrub}
          onSizeChange={state.setScrubH}
          timeTrackChips={state.timeTrackChips}
          pele={pele}
          leadingSlot={
            isMobile && seaMode && onSeaModeChange ? (
              <div data-map-sea-mode-switch className="pointer-events-auto shrink-0">
                <MapSeaModeSwitch
                  value={seaMode}
                  onChange={onSeaModeChange}
                  compact
                  labels={{
                    group: t.mapUiLayers.seaModeGroup,
                    wind: t.mapUiLayers.seaModeWind,
                    swell: t.mapUiLayers.layerSwell,
                    sst: t.mapUiLayers.seaModeWater,
                    none: t.mapUiLayers.seaModeNone,
                  }}
                />
              </div>
            ) : undefined
          }
        />
      )}

      {windLegendHintVisible && (
        <div
          role="note"
          aria-label={t.map.windRingLegend.help}
          className="absolute z-[1150] bottom-32 left-3 right-3 sm:right-auto sm:w-[320px] rounded-card border border-divider bg-bg-elevated shadow-card px-4 py-3 motion-reduce:animate-none animate-fade-up"
        >
          <p className="text-body-sm font-semibold text-fg mb-1">{t.map.windRingLegend.title}</p>
          <p className="text-meta-sm text-fg-muted leading-snug">{t.map.windRingLegend.rule}</p>
          <button
            type="button"
            onClick={openWindLegend}
            className="mt-2 text-meta-sm font-semibold text-accent hover:underline underline-offset-2"
          >
            {t.map.windRingLegend.help}
          </button>
        </div>
      )}

      {/* UX v3 §4 — legenda: cartão flutuante no desktop; barra compacta horizontal
          da camada activa no mobile (cede lugar quando o scrubber 48 h está aberto
          para não empilhar dois blocos grandes sobre o mapa). */}
      {isFullscreen ? (
        isMobile ? (
          !(state.scrubOpen && state.hoursOn) && (
            <div
              data-map-mobile-scale-wrap
              className="pointer-events-auto absolute left-1/2 z-[1130] w-max max-w-[calc(100%-24px)] -translate-x-1/2"
              style={{
                bottom: 'var(--sheet-lift, 148px)',
                transition: 'bottom var(--sheet-snap-ms, 0ms) cubic-bezier(0.32,0.72,0,1)',
              }}
            >
              <MobileScaleBar
                locale={locale}
                v6={pele === 'v6'}
                sstVisible={legendLayerProps.sstVisible}
                sstTitle={legendLayerProps.sstTitle}
                sstRange={legendLayerProps.sstRange}
                swellVisible={legendLayerProps.swellVisible}
                swellRange={legendLayerProps.swellRange}
                windVisible={legendLayerProps.windVisible}
                windTitle={legendLayerProps.windTitle}
                windRange={legendLayerProps.windRange}
                radarVisible={legendLayerProps.radarVisible}
                radarTitle={legendLayerProps.radarTitle}
                seaLegendCopy={legendLayerProps.seaLegendCopy}
              />
            </div>
          )
        ) : (
          <MapLegend
            locale={locale}
            chrome={{
              open: legendVisible,
              mobile: false,
              bottomOffset: legendBottom,
              v6: pele === 'v6'
                ? { noite: mapNightAppliesTo(sport), sportLabel: getSportLabel(sport, locale) }
                : null,
            }}
            {...legendLayerProps}
          />
        )
      ) : (
        (!isHeroEmbed || (nauticalChartEnabled && isobathsData != null)) && (
          <MapLegend
            locale={locale}
            reserveHudSpace={isFullscreen && isMobile}
            hudLift={isFullscreen ? radarLift : 0}
            placement={isHeroEmbed ? 'hero' : 'map'}
            {...legendLayerProps}
          />
        )
      )}

      {!isFullscreen && !isHeroEmbed && (
        <p className="absolute z-[1000] max-w-[min(100%,280px)] px-2.5 py-1 rounded-md text-meta-sm text-fg-muted bg-bg-elevated/90 border border-divider shadow-sm pointer-events-none max-md:hidden bottom-14 left-1/2 -translate-x-1/2">
          {t.map.mapDataHint}
        </p>
      )}

      <WindRingLegend open={windLegendOpen} onClose={closeWindLegend} anchorRef={windButtonRef} locale={locale} />
    </>
  );
}
