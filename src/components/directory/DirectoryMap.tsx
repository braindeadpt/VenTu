'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { DirectoryEntry } from '@/types/directory';
import { kindLabel } from '@/lib/directoryClient';
import {
  CLUSTER_CONFIG,
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  MAX_ZOOM,
  rasterTileLayerOptions,
  getEsriRasterBasemap,
  bindRasterTileFallback,
} from '@/lib/map-constants';
import { clearLeafletContainer } from '@/lib/mapFullscreen';
import { createClusterIconFunction, createClusterA11yLabel } from '@/components/spots/MapClusterIcon';
import { loadMarkerClusterGroupCtor, type MarkerClusterGroup } from '@/lib/markercluster';
import { getTranslation, pickLocale } from '@/lib/i18n';

type Props = {
  entries: DirectoryEntry[];
  locale: string;
  className?: string;
};

function isValidCoord(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 32 && lat <= 43 && lon >= -32 && lon <= -5;
}

function entryHref(entry: DirectoryEntry, locale: string): string {
  if (entry.source !== 'submitted') return `/${locale}/diretorio/${entry.slug}/`;
  return `#${entry.slug}`;
}

export default function DirectoryMap({ entries, locale, className }: Props) {
  const d = getTranslation(locale).directory;
  const viewProfileLabel = d.viewProfile;
  const onListLabel = d.inList;
  const mapAria = d.mapViewAria;
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import('leaflet').Map | null>(null);
  const clusterRef = useRef<MarkerClusterGroup | null>(null);
  const LRef = useRef<typeof import('leaflet') | null>(null);
  const basemapWatchRef = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;

    const teardown = () => {
      basemapWatchRef.current?.();
      basemapWatchRef.current = null;
      try {
        clusterRef.current?.clearLayers();
        mapRef.current?.remove();
      } catch {
        /* noop */
      }
      mapRef.current = null;
      clusterRef.current = null;
      LRef.current = null;
      clearLeafletContainer(container);
      if (!cancelled) setReady(false);
    };

    (async () => {
      const mobile =
        typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;

      // leaflet.markercluster 2.x: `dist/MarkerCluster.css` deixou de existir
      // (as animações já não dependem de CSS) e o plugin é ESM puro — a classe
      // vem do export nomeado, não do side-effect em `L`.
      const [, , Leaflet, MarkerClusterGroupCtor] = await Promise.all([
        import('leaflet/dist/leaflet.css'),
        import('leaflet.markercluster/dist/MarkerCluster.Default.css'),
        import('leaflet').then((m) => m.default),
        loadMarkerClusterGroupCtor(),
      ]);
      if (cancelled || !containerRef.current) return;

      clearLeafletContainer(container);
      LRef.current = Leaflet;

      const map = Leaflet.map(container, {
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        zoomControl: false,
        attributionControl: false,
        ...(mobile ? { renderer: Leaflet.canvas() } : {}),
      });

      if (cancelled) {
        map.remove();
        clearLeafletContainer(container);
        return;
      }

      // Ownership: o ref fica gravado antes de qualquer operação que possa
      // falhar (tiles, ctor do cluster, addLayer) — assim o teardown consegue
      // sempre remover o mapa, mesmo a meio da inicialização.
      mapRef.current = map;

      try {
        const dark = !document.documentElement.classList.contains('theme-ocean');
        const { url, ...opts } = rasterTileLayerOptions(dark);
        const rasterLayer = Leaflet.tileLayer(url, opts);
        basemapWatchRef.current = bindRasterTileFallback(rasterLayer, () => {
          // Tile errors podem chegar depois do teardown (init falhou ou
          // unmount a meio do carregamento) — sem mapa vivo é no-op.
          if (!mapRef.current) return;
          try { map.removeLayer(rasterLayer); } catch { /* noop */ }
          const esri = getEsriRasterBasemap(dark);
          Leaflet.tileLayer(esri.url, { ...esri, maxZoom: MAX_ZOOM }).addTo(map);
        });
        rasterLayer.addTo(map);

        Leaflet.control.zoom({ position: 'bottomright' }).addTo(map);
        Leaflet.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);

        const mcg = new MarkerClusterGroupCtor({
          ...CLUSTER_CONFIG,
          ...(mobile ? { chunkInterval: 200, chunkDelay: 80, maxClusterRadius: 72 } : {}),
          iconCreateFunction: createClusterIconFunction(Leaflet, { simple: true, locale, kind: 'places' }),
          // 2.x: sem ela o nome acessível do cluster era o default inglês do
          // plugin (o aria-label ganha ao conteúdo do ícone).
          clusterLabel: createClusterA11yLabel({ locale, kind: 'places' }),
        });
        map.addLayer(mcg);
        clusterRef.current = mcg;
        if (!cancelled) setReady(true);
      } catch {
        if (!cancelled) teardown();
      }
    })();

    return () => {
      cancelled = true;
      teardown();
    };
    // Init unico, de proposito: a `locale` so muda por navegacao (/en/diretorio/),
    // que remonta este componente. Inclui-la nas deps reconstruiria o mapa inteiro
    // para trocar o texto de uma etiqueta que ja vem correcta no mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Theme tile swap
  useEffect(() => {
    if (!ready || !mapRef.current || !LRef.current) return;
    const map = mapRef.current;
    const L = LRef.current;

    const applyTheme = () => {
      const dark = !document.documentElement.classList.contains('theme-ocean');
      // Cancela o watcher do layer anterior antes de o remover — sem isto o
      // timer de stall de 3.5s sobrevivia ao theme swap e adicionava um layer
      // Esri construído com o `dark` do tema anterior.
      basemapWatchRef.current?.();
      basemapWatchRef.current = null;
      map.eachLayer((layer) => {
        if (layer instanceof L.TileLayer) {
          map.removeLayer(layer);
        }
      });
      const { url, ...opts } = rasterTileLayerOptions(dark);
      const rasterLayer = L.tileLayer(url, opts);
      basemapWatchRef.current = bindRasterTileFallback(rasterLayer, () => {
        // Mesmo motivo do init: após teardown o mapa já não existe.
        if (!mapRef.current) return;
        try { map.removeLayer(rasterLayer); } catch { /* noop */ }
        const esri = getEsriRasterBasemap(dark);
        L.tileLayer(esri.url, { ...esri, maxZoom: MAX_ZOOM }).addTo(map);
      });
      rasterLayer.addTo(map);
    };

    const obs = new MutationObserver(applyTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, [ready]);

  // Markers from filtered entries
  useEffect(() => {
    if (!ready || !mapRef.current || !clusterRef.current || !LRef.current) return;
    const L = LRef.current;
    const map = mapRef.current;
    const mcg = clusterRef.current;

    mcg.clearLayers();
    const pins = entries.filter((e) => isValidCoord(e.lat, e.lon));
    if (pins.length === 0) {
      map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
      return;
    }

    const bounds: [number, number][] = [];
    const viewProfile = viewProfileLabel;
    const onList = onListLabel;

    for (const entry of pins) {
      const name = pickLocale(locale, { pt: entry.name, en: entry.nameEn || entry.name });
      const href = entryHref(entry, locale);
      const hasPage = entry.source !== 'submitted';
      const kind = kindLabel(entry.kind, locale);
      const featured = entry.tier === 'featured' || entry.tier === 'pro';

      const icon = L.divIcon({
        className: 'directory-map-marker',
        html: `<span class="directory-map-pin${featured ? ' directory-map-pin--featured' : ''}" aria-hidden="true"></span>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });

      const marker = L.marker([entry.lat, entry.lon], { icon, title: name });
      const linkLabel = hasPage ? viewProfile : onList;
      marker.bindPopup(
        `<div class="directory-map-popup">
          <p class="directory-map-popup__kind">${kind}</p>
          <p class="directory-map-popup__name">${escapeHtml(name)}</p>
          <a class="directory-map-popup__link" href="${escapeHtml(href)}">${linkLabel}</a>
        </div>`,
        { className: 'directory-popup', maxWidth: 240 },
      );

      marker.on('click', () => {
        if (hasPage) {
          router.push(href);
        } else {
          const el = document.getElementById(entry.slug);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });

      mcg.addLayer(marker);
      bounds.push([entry.lat, entry.lon]);
    }

    if (bounds.length === 1) {
      map.setView(bounds[0], 11);
    } else {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 10 });
    }
  }, [entries, locale, ready, router, viewProfileLabel, onListLabel]);

  return (
    <section
      className={
        className ??
        'relative w-full h-[clamp(220px,36vh,360px)] rounded-surface overflow-hidden border border-divider bg-bg-base'
      }
      aria-label={mapAria}
    >
      <div ref={containerRef} className="absolute inset-0 z-0" />
      {!ready && (
        <div
          className="absolute inset-0 z-[1] animate-pulse bg-surface-1/[0.04]"
          aria-hidden
        />
      )}
      <p className="pointer-events-none absolute left-3 top-3 z-[400] rounded-input border border-divider bg-bg-elevated/95 px-2.5 py-1 text-meta-sm text-fg-muted shadow-sm">
        {d.onMapCount.replace('{count}', String(entries.filter((e) => isValidCoord(e.lat, e.lon)).length))}
      </p>
    </section>
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
