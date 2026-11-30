import type L from 'leaflet';
import type {
  MarkerCluster as MarkerClusterBase,
  MarkerClusterGroup as MarkerClusterGroupBase,
  MarkerClusterGroupOptions,
} from 'leaflet.markercluster';

/**
 * leaflet.markercluster 2.x — ESM puro com exports nomeados: a factory global
 * `L.markerClusterGroup` do build de side-effects da 1.x deixou de existir
 * (`import 'leaflet.markercluster'` já não regista nada em `L`).
 *
 * Nota de tipos (só compile-time — o runtime é irrelevante para isto): os
 * tipos bundled do plugin foram escritos contra o sistema de tipos do
 * leaflet v2 (FeatureGroup/Marker com 3 parâmetros de tipo, nomes
 * LeafletMap/LeafletPointerEvent…). Com leaflet 1.9 + @types/leaflet a
 * cadeia de herança da classe não resolve até `L.Layer` — os métodos
 * PRÓPRIOS da classe (addLayer(s), clearLayers, hasLayer, zoomToShowLayer…)
 * resolvem bem, mas os herdados (on/off/addTo) e a atribuição a `L.Layer`
 * (map.addLayer(mcg)) falham. Em runtime nada disto existe: o plugin
 * estende a MESMA instância de leaflet que a app usa (peer dependency,
 * dedupe confirmado pelo npm) e tem interop explícita para v1
 * (`L.version` 1.x → initialize/callInitHooks do L.Class).
 *
 * A intersecção com a base v1 real devolve a superfície de Layer/Evented
 * sem mentir sobre os métodos do plugin, que já resolvem correctamente.
 */
export type MarkerClusterGroup = MarkerClusterGroupBase & L.FeatureGroup;

/** Cluster individual — só se usam métodos próprios (getAllChildMarkers…). */
export type MarkerCluster = MarkerClusterBase;

export type { MarkerClusterGroupOptions };

export type MarkerClusterGroupCtor = new (
  options?: MarkerClusterGroupOptions,
) => MarkerClusterGroup;

/**
 * Import dinâmico do build ESM do plugin — mantém o código de clustering
 * fora do chunk inicial (só hero/embeds o usam; no modo Explorar nunca
 * entra). O cast centraliza aqui a única costura de tipos da migração
 * (ver nota acima) em vez de a espalhar pelos consumidores.
 */
export async function loadMarkerClusterGroupCtor(): Promise<MarkerClusterGroupCtor> {
  const mod = await import('leaflet.markercluster');
  return mod.MarkerClusterGroup as unknown as MarkerClusterGroupCtor;
}
