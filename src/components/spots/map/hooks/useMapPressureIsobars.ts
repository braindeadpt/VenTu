'use client';

/**
 * Overlay vectorial de isóbaras de pressão atmosférica (hPa, 4 em 4) + centros
 * H (Alta) e L (Baixa) no /mapa. Independente das camadas do mar (Vento,
 * Ondulação, Água) — sobrepõe-se sem as desligar e acompanha a régua 48 h.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type L from 'leaflet';
import {
  loadPressureIsobars,
  pressureFrameIndex,
  smoothIsobarPolyline,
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
    const lineColor = lightBasemap ? 'rgba(12, 42, 66, 0.45)' : 'rgba(255, 255, 255, 0.44)';
    const majorColor = lightBasemap ? 'rgba(7, 27, 44, 0.72)' : 'rgba(255, 255, 255, 0.74)';

    const placedLabels: Array<[number, number]> = [];
    for (const line of frame.lines) {
      const latlngs = smoothIsobarPolyline(line.c, 2);
      const major = line.p % 4 === 0;
      LL.polyline(latlngs, {
        pane: PANE_NAME,
        interactive: false,
        color: major ? majorColor : lineColor,
        weight: major ? 1.35 : 0.95,
        opacity: 1,
        smoothFactor: 0.8,
      }).addTo(group);

      // Rótulos hPa ancorados directamente na curva já suavizada (`latlngs`),
      // com guarda anti-colisão (≥ 2,8°) para nunca sobrepor números em depressões apertadas.
      const anchor: [number, number] | null =
        latlngs.length === 0
          ? null
          : latlngs.length === 2
            ? [(latlngs[0][0] + latlngs[1][0]) / 2, (latlngs[0][1] + latlngs[1][1]) / 2]
            : latlngs[Math.floor(latlngs.length / 2)];
      if (anchor && line.c.length >= 2 && (major || line.c.length >= 10)) {
        const tooClose = placedLabels.some(
          ([la, lo]) => Math.hypot(anchor[0] - la, (anchor[1] - lo) * 0.7) < 2.8,
        );
        if (!tooClose) {
          placedLabels.push(anchor);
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
