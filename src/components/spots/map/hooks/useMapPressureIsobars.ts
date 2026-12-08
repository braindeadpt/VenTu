'use client';

/**
 * Overlay vectorial de isóbaras de pressão atmosférica (hPa, 4 em 4) + centros
 * H (Alta) e L (Baixa) no /mapa. Independente das camadas do mar (Vento,
 * Ondulação, Água) — sobrepõe-se sem as desligar e acompanha a régua 48 h.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type L from 'leaflet';
import {
  isobarLabelAnchor,
  loadPressureIsobars,
  pressureFrameIndex,
  type PressureIsobarsFile,
} from '@/lib/pressureIsobars';
import { setMapLayerUrlParam } from '@/lib/mapShareUrl';
import { instanteLisboa } from '@/lib/sol';

const STORAGE_KEY = 'ventu.map.isobars';
const PANE_NAME = 'pressureIsobarsPane';

export interface UseMapPressureIsobarsParams {
  mapInstanceRef: MutableRefObject<L.Map | null>;
  LRef: MutableRefObject<typeof L | null>;
  isReady: boolean;
  isFullscreen: boolean;
  isHeroEmbed: boolean;
  initialEnabled: boolean;
  /** Timestamp ISO da frame activa da régua 48 h (ou `null` em modo «Agora»). */
  activeTimeIso: string | null;
  /** Basemap actual (recalcula contraste se mudar entre mapa claro e satélite). */
  basemapMode?: 'map' | 'satellite';
}

export function useMapPressureIsobars({
  mapInstanceRef,
  LRef,
  isReady,
  isFullscreen,
  isHeroEmbed,
  initialEnabled,
  activeTimeIso,
  basemapMode = 'map',
}: UseMapPressureIsobarsParams) {
  const [enabled, setEnabled] = useState<boolean>(() => {
    if (initialEnabled) return true;
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [data, setData] = useState<PressureIsobarsFile | null | undefined>(undefined);
  const groupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (initialEnabled) setEnabled(true);
  }, [initialEnabled]);

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* ignore storage quota */
      }
      if (isFullscreen && !isHeroEmbed) setMapLayerUrlParam('isobars', next);
      return next;
    });
  }, [isFullscreen, isHeroEmbed]);

  useEffect(() => {
    if (!enabled || data !== undefined) return;
    let cancelled = false;
    void loadPressureIsobars().then((file) => {
      if (!cancelled) setData(file);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, data]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    const LL = LRef.current;
    const clear = () => {
      if (groupRef.current && map) {
        map.removeLayer(groupRef.current);
      }
      groupRef.current = null;
    };

    if (!enabled || !isReady || !map || !LL || !data) {
      clear();
      return;
    }

    if (!map.getPane(PANE_NAME)) {
      const pane = map.createPane(PANE_NAME);
      pane.style.zIndex = '435';
      pane.style.pointerEvents = 'none';
    }

    // `hoursTimes` usa horas de parede em Europe/Lisbon (sem offset); em modo
    // «Agora» (`activeTimeIso === null`) usa o relógio actual para não ficar
    // preso à frame 0 de geração quando o ficheiro já tem várias horas.
    const parsedMs = activeTimeIso ? instanteLisboa(activeTimeIso) : Date.now();
    const idx = pressureFrameIndex(data, Number.isFinite(parsedMs) ? parsedMs : Date.now());
    const frame = data.frames[idx] ?? data.frames[0];
    if (!frame) {
      clear();
      return;
    }

    clear();
    const group = LL.layerGroup();
    const lightBasemap = basemapMode === 'map' && map.getContainer().dataset.mapTheme === 'light';
    const lineColor = lightBasemap ? 'rgba(12, 42, 66, 0.72)' : 'rgba(243, 248, 251, 0.72)';
    const majorColor = lightBasemap ? 'rgba(7, 27, 44, 0.88)' : 'rgba(243, 248, 251, 0.92)';

    for (const line of frame.lines) {
      const latlngs = line.c.map(([lon, lat]) => [lat, lon] as [number, number]);
      const major = line.p % 8 === 0;
      LL.polyline(latlngs, {
        pane: PANE_NAME,
        interactive: false,
        color: major ? majorColor : lineColor,
        weight: major ? 1.8 : 1.15,
        opacity: 1,
        smoothFactor: 1.5,
      }).addTo(group);

      const anchor = isobarLabelAnchor(line.c);
      if (anchor && line.c.length >= 2) {
        LL.marker(anchor, {
          pane: PANE_NAME,
          interactive: false,
          keyboard: false,
          icon: LL.divIcon({
            className: 'ventu-isobar-lbl-wrap',
            html: `<span class="ventu-isobar-lbl">${line.p}</span>`,
            iconSize: [0, 0],
            iconAnchor: [0, 0],
          }),
        }).addTo(group);
      }
    }

    for (const c of frame.centers) {
      const cls = c.t === 'H' ? 'ventu-isobar-center is-h' : 'ventu-isobar-center is-l';
      LL.marker([c.lat, c.lon], {
        pane: PANE_NAME,
        interactive: false,
        keyboard: false,
        icon: LL.divIcon({
          className: 'ventu-isobar-center-wrap',
          html: `<span class="${cls}"><b>${c.t}</b><i>${c.p}</i></span>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
      }).addTo(group);
    }

    group.addTo(map);
    groupRef.current = group;

    return clear;
  }, [enabled, isReady, data, activeTimeIso, basemapMode, mapInstanceRef, LRef]);

  return {
    isobarsEnabled: enabled,
    isobarsUnavailable: data === null,
    toggleIsobars: toggle,
  };
}
