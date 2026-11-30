'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { GridSportFilter } from '@/lib/sportRatings';
import type { MapSpotData } from '../mapSpotData';
import type { MapSpotSheetData } from '../MapSpotSheet';
import type { MapPele } from '@/lib/mapPele';

/**
 * Estado partilhado do mapa (docs/design/MAP-ZONES.md): os filtros do
 * anfitrião, o eixo das 48 h e a selecção são lidos por várias zonas.
 *
 * Dois contextos separados — dados e acções (padrão do
 * SpotTimelineProvider) — para que quem só precisa das acções não
 * re-renderize com os dados.
 */
export interface MapUiData {
  /** Modalidade seleccionada no anfitrião (/mapa?spot=…, homepage). */
  sport: GridSportFilter;
  /** Região seleccionada no anfitrião («all»/slug) — filtra marcadores e a maré. */
  region: string;
  locale: string;
  isPt: boolean;
  /** Leaflet inicializado — os overlays só renderizam depois disto. */
  isReady: boolean;
  /** Clusters (markercluster) carregados. */
  clusterReady: boolean;
  isMobile: boolean;
  isFullscreen: boolean;
  isHeroEmbed: boolean;
  /** Eixo das 48 h — activo e a hora escolhida (vazio quando desligado). */
  hoursLive: boolean;
  hoursTimes: readonly string[];
  hoursFrame: number;
  /** Score por spot à hora escolhida; null fora do modo 48 h. */
  /** Score da hora activa por spot; `null` = noite (#218 D3, sem número). */
  hourScores: Map<string, number | null> | null;
  /** Spots visíveis após os filtros — fonte única dos marcadores e da lista. */
  visibleSpots: readonly MapSpotData[];
  /** Spots após filtros de modalidade/região/nível, sem «Só a bombar» — usado
      pelo chrome temporal para detectar noite e saltar para a próxima manhã mesmo
      quando «Só a bombar» esconde todos os marcadores nocturnos. */
  timeSpots?: readonly MapSpotData[];
  /** Deep link ?spot= — linha focada da lista. */
  focusSpotId?: string;
  /** Spot aberto na pré-visualização mobile (sheet de detalhe). */
  sheetSpot: MapSpotSheetData | null;
  /** Pele v6 da fase B (`?pele=v6`): o cartão e a folha do spot a lêem (B4). */
  pele?: MapPele | null;
}

export interface MapUiActions {
  /** Navega para a página do spot (callback do anfitrião). */
  selectSpot: (spotId: string) => void;
  /** Voa até ao spot e abre a pré-visualização (popup desktop / sheet mobile). */
  focusSpot: (spotId: string, openDetail?: boolean) => void;
  /** Abre o spot na pré-visualização mobile. */
  openSpotSheet: (data: MapSpotSheetData) => void;
  closeSpotSheet: () => void;
  /** Abre o sheet de exploração no estado «lista» (mobile). O «←» do sheet
      de spot usa-a para voltar à lista — M6: substitui o evento
      `ventu:open-explore-sheet` que existia porque o estado do sheet não
      estava no contexto. */
  openExploreSheet: () => void;
  /** Índice da hora das 48 h (trilho temporal partilhado). */
  setHoursFrame: (index: number) => void;
  /** Toggles de vista — localizados na UI dentro da zona dona. */
  toggleCluster: () => void;
  toggleWind: () => void;
  toggleOnlyOn: () => void;
}

const MapUiDataContext = createContext<MapUiData | null>(null);
const MapUiActionsContext = createContext<MapUiActions | null>(null);

interface MapUiProviderProps {
  data: MapUiData;
  actions: MapUiActions;
  children: ReactNode;
}

export function MapUiProvider({ data, actions, children }: MapUiProviderProps) {
  return (
    <MapUiDataContext.Provider value={data}>
      <MapUiActionsContext.Provider value={actions}>
        {children}
      </MapUiActionsContext.Provider>
    </MapUiDataContext.Provider>
  );
}

/** Dados partilhados do mapa — re-renderiza quando os dados mudam. */
export function useMapUiData(): MapUiData {
  const ctx = useContext(MapUiDataContext);
  if (!ctx) throw new Error('useMapUiData requer MapUiProvider');
  return ctx;
}

/** Acções partilhadas — estáveis (callbacks memoizados no orquestrador). */
export function useMapUiActions(): MapUiActions {
  const ctx = useContext(MapUiActionsContext);
  if (!ctx) throw new Error('useMapUiActions requer MapUiProvider');
  return ctx;
}
