import { sstAtHour, type MapHoursFile } from '@/lib/mapHours';
import { pointOnLand } from '@/lib/landMask';
import { MAP_SST_LS_KEY } from '@/lib/map-constants';
import {
  fieldMaxDistKm,
  isOceanFieldSpot,
  landAwareFalloff,
  distKm,
  fastDistKm,
  MAP_HS_BOUNDS,
  MAP_HS_PIXEL_SCALE,
  MAP_HS_STEP_DEG,
  MAP_HS_STEP_DEG_MOBILE,
  type FieldSpot,
  type HsBounds,
} from '@/lib/mapHsField';

export { MAP_SST_LS_KEY, distKm, MAP_HS_BOUNDS as MAP_SST_BOUNDS };
export type { FieldSpot, HsBounds };

export const MAP_SST_PANE = 'sst';
/** Below Hs (350) so the two never stack; current ticks stay on top (360). */
export const MAP_SST_PANE_Z = '348';

export const MAP_SST_OPACITY = 0.88;
export const MAP_SST_OPACITY_MOBILE = 0.84;
/** Portugal SST scale: 13 °C winter north → 25 °C peak summer Algarve/islands. */
export const MAP_SST_MIN = 13;
export const MAP_SST_MAX = 25;
/** Skip lake/error zeros; real Atlantic SST is never this cold. */
export const MAP_SST_SANE_MIN = 8;
export const MAP_SST_SANE_MAX = 32;

export interface SstColorStop {
  c: number;
  r: number;
  g: number;
  b: number;
}

/** Multi-stop oceanographic ramp shared 1:1 between canvas tiles and legend. */
export const SST_COLOR_STOPS: readonly SstColorStop[] = [
  { c: 13, r: 29, g: 78, b: 216 },
  { c: 15, r: 2, g: 132, b: 199 },
  { c: 17, r: 34, g: 211, b: 238 },
  { c: 19, r: 52, g: 211, b: 153 },
  { c: 21, r: 250, g: 204, b: 21 },
  { c: 23, r: 249, g: 115, b: 22 },
  { c: 25, r: 239, g: 68, b: 68 },
];

export function sstLegendGradient(): string {
  const span = MAP_SST_MAX - MAP_SST_MIN;
  const parts = SST_COLOR_STOPS.map((s) => {
    const pct = Math.round(((s.c - MAP_SST_MIN) / span) * 100);
    return `rgb(${s.r} ${s.g} ${s.b}) ${pct}%`;
  });
  return `linear-gradient(to right, ${parts.join(', ')})`;
}

export interface SstSample {
  lat: number;
  lon: number;
  sst: number;
}

export interface SstFieldTile {
  id: string;
  url: string;
  bounds: [[number, number], [number, number]];
}

export function sstNorm(sst: number): number {
  return Math.min(1, Math.max(0, (sst - MAP_SST_MIN) / (MAP_SST_MAX - MAP_SST_MIN)));
}

export function sstFill(
  sst: number,
  opacityScale = 1,
): { r: number; g: number; b: number; a: number } {
  const first = SST_COLOR_STOPS[0];
  if (!(sst >= MAP_SST_SANE_MIN) || sst > MAP_SST_SANE_MAX) {
    return { r: first.r, g: first.g, b: first.b, a: 0 };
  }
  const last = SST_COLOR_STOPS[SST_COLOR_STOPS.length - 1];
  const t = sstNorm(sst);
  const a = (0.68 + t * 0.16) * opacityScale;
  if (sst <= first.c) return { r: first.r, g: first.g, b: first.b, a };
  if (sst >= last.c) return { r: last.r, g: last.g, b: last.b, a };
  for (let i = 0; i < SST_COLOR_STOPS.length - 1; i++) {
    const lo = SST_COLOR_STOPS[i];
    const hi = SST_COLOR_STOPS[i + 1];
    if (sst <= hi.c) {
      const f = (sst - lo.c) / (hi.c - lo.c);
      return {
        r: Math.round(lo.r + (hi.r - lo.r) * f),
        g: Math.round(lo.g + (hi.g - lo.g) * f),
        b: Math.round(lo.b + (hi.b - lo.b) * f),
        a,
      };
    }
  }
  return { r: last.r, g: last.g, b: last.b, a };
}

export function idwSstAt(
  samples: SstSample[],
  lat: number,
  lon: number,
  maxDistKm: number,
): { sst: number; nearestKm: number; nearest: { lat: number; lon: number } } | null {
  if (!samples.length) return null;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const latPad = maxDistKm / 111.32;
  const lonPad = latPad / Math.max(0.2, cosLat);
  let num = 0;
  let den = 0;
  let nearest = Infinity;
  let nearestPt = samples[0];
  for (const s of samples) {
    if (Math.abs(s.lat - lat) > latPad || Math.abs(s.lon - lon) > lonPad) continue;
    const d = fastDistKm(lat, lon, s, cosLat);
    if (d < nearest) {
      nearest = d;
      nearestPt = s;
    }
    if (d > maxDistKm) continue;
    if (d < 0.05) return { sst: s.sst, nearestKm: d, nearest: { lat: s.lat, lon: s.lon } };
    const w = 1 / (d * d);
    num += s.sst * w;
    den += w;
  }
  if (den === 0 || nearest > maxDistKm) return null;
  return { sst: num / den, nearestKm: nearest, nearest: { lat: nearestPt.lat, lon: nearestPt.lon } };
}

export function idwSst(
  samples: SstSample[],
  lat: number,
  lon: number,
  maxDistKm: number,
): number | null {
  return idwSstAt(samples, lat, lon, maxDistKm)?.sst ?? null;
}

export function collectSstSamples(
  file: MapHoursFile | null | undefined,
  spots: FieldSpot[],
  index: number,
): SstSample[] {
  const out: SstSample[] = [];
  for (const spot of spots) {
    if (!isOceanFieldSpot(spot)) continue;
    const sst = sstAtHour(file, spot.id, index);
    if (sst == null || sst < MAP_SST_SANE_MIN || sst > MAP_SST_SANE_MAX) continue;
    out.push({ lat: spot.lat, lon: spot.lon, sst });
  }
  return out;
}

export function maxSst(samples: SstSample[]): number {
  let m = 0;
  for (const s of samples) if (s.sst > m) m = s.sst;
  return m;
}

export function sstRange(samples: SstSample[]): { min: number; max: number } | null {
  if (!samples.length) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const s of samples) {
    if (s.sst < min) min = s.sst;
    if (s.sst > max) max = s.sst;
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

function softenFieldCanvas(canvas: HTMLCanvasElement, radiusPx: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || radiusPx <= 0) return;
  const tmp = document.createElement('canvas');
  tmp.width = canvas.width;
  tmp.height = canvas.height;
  const tctx = tmp.getContext('2d');
  if (!tctx) return;
  tctx.filter = `blur(${radiusPx}px)`;
  tctx.drawImage(canvas, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(tmp, 0, 0);
}

function stampCell(
  img: ImageData,
  colsScale: number,
  x: number,
  y: number,
  scale: number,
  fill: { r: number; g: number; b: number; a: number },
): void {
  const a = Math.round(Math.min(1, Math.max(0, fill.a)) * 255);
  if (a <= 0) return;
  const w = colsScale;
  for (let sy = 0; sy < scale; sy++) {
    for (let sx = 0; sx < scale; sx++) {
      const i = ((y * scale + sy) * w + (x * scale + sx)) * 4;
      img.data[i] = fill.r;
      img.data[i + 1] = fill.g;
      img.data[i + 2] = fill.b;
      img.data[i + 3] = a;
    }
  }
}

export function renderSstFieldTiles(
  samples: SstSample[],
  opts: {
    mobile?: boolean;
    opacityScale?: number;
    /** Limites da view actual — ver renderHsFieldTiles (resolução ∝ zoom). */
    view?: { south: number; west: number; north: number; east: number };
  },
): SstFieldTile[] {
  if (typeof document === 'undefined' || !samples.length) return [];
  const baseStep = opts.mobile ? MAP_HS_STEP_DEG_MOBILE : MAP_HS_STEP_DEG;
  const opacityScale = opts.opacityScale ?? 1;
  const tiles: SstFieldTile[] = [];

  for (const box of MAP_HS_BOUNDS) {
    const rbox = opts.view
      ? {
          south: Math.max(box.south, opts.view.south),
          west: Math.max(box.west, opts.view.west),
          north: Math.min(box.north, opts.view.north),
          east: Math.min(box.east, opts.view.east),
        }
      : box;
    if (rbox.east - rbox.west <= 0 || rbox.north - rbox.south <= 0) continue;
    const step = Math.min(baseStep, Math.max(0.004, (rbox.east - rbox.west) / (opts.mobile ? 150 : 260)));
    const viewKm = (rbox.east - rbox.west) * 85;
    const maxDist = Math.min(
      Math.max(fieldMaxDistKm(box.id, opts.mobile), 68),
      Math.max(14, viewKm * 0.25 + 10),
    );
    const pad = maxDist / 111;
    const nearby = samples.filter(
      (s) =>
        s.lat >= rbox.south - pad &&
        s.lat <= rbox.north + pad &&
        s.lon >= rbox.west - pad &&
        s.lon <= rbox.east + pad,
    );
    if (!nearby.length) continue;

    const cols = Math.max(2, Math.ceil((rbox.east - rbox.west) / step));
    const rows = Math.max(2, Math.ceil((rbox.north - rbox.south) / step));
    const scale = MAP_HS_PIXEL_SCALE;
    const canvas = document.createElement('canvas');
    canvas.width = cols * scale;
    canvas.height = rows * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    const img = ctx.createImageData(cols * scale, rows * scale);
    const w = cols * scale;

    const rw = rbox.east - rbox.west;
    const rh = rbox.north - rbox.south;
    for (let y = 0; y < rows; y++) {
      const lat = rbox.north - ((y + 0.5) / rows) * rh;
      for (let x = 0; x < cols; x++) {
        const lon = rbox.west + ((x + 0.5) / cols) * rw;
        if (pointOnLand(lat, lon)) continue;
        const at = idwSstAt(nearby, lat, lon, maxDist);
        if (!at) continue;
        const edge = Math.min((lon - rbox.west) / rw, (rbox.east - lon) / rw, (lat - rbox.south) / rh, (rbox.north - lat) / rh);
        const edgeFade = Math.min(1, edge / 0.05);
        const falloff = edgeFade * landAwareFalloff(lat, lon, at.nearest, at.nearestKm, maxDist, box.id);
        if (falloff <= 0.02) continue;
        stampCell(img, w, x, y, scale, sstFill(at.sst, opacityScale * falloff));
      }
    }
    ctx.putImageData(img, 0, 0);
    softenFieldCanvas(canvas, Math.max(1.2, scale * 0.42));
    tiles.push({
      id: box.id,
      url: canvas.toDataURL('image/png'),
      bounds: [
        [rbox.south, rbox.west],
        [rbox.north, rbox.east],
      ],
    });
  }
  return tiles;
}
