import { getAssetPath } from './paths';

export interface PressureIsobarLine {
  /** Pressão em hPa (múltiplo de `stepHpa`, ex. 1016). */
  p: number;
  /** Coordenadas simplificadas `[lon, lat][]`. */
  c: ReadonlyArray<readonly [number, number]>;
}

export interface PressureCenter {
  /** `'H'` = alta pressão (anticiclone), `'L'` = baixa pressão (depressão). */
  t: 'H' | 'L';
  /** Pressão central inteira em hPa. */
  p: number;
  lat: number;
  lon: number;
}

export interface PressureIsobarFrame {
  lines: readonly PressureIsobarLine[];
  centers: readonly PressureCenter[];
}

export interface PressureIsobarsFile {
  v: number;
  generatedAt: string;
  source: string;
  stepHpa: number;
  t0: number;
  stepHours: number;
  nt: number;
  bounds: { south: number; north: number; west: number; east: number };
  frames: readonly PressureIsobarFrame[];
}

let cachedPromise: Promise<PressureIsobarsFile | null> | null = null;

/** Carrega `public/data/pressure-isobars.json` em lazy-load com cache em sessão. */
export function loadPressureIsobars(): Promise<PressureIsobarsFile | null> {
  if (cachedPromise) return cachedPromise;
  cachedPromise = fetch(getAssetPath('/data/pressure-isobars.json'))
    .then((res) => (res.ok ? (res.json() as Promise<PressureIsobarsFile>) : null))
    .then((file) => {
      if (!file || file.v !== 1 || !Array.isArray(file.frames) || !file.frames.length) return null;
      return file;
    })
    .catch(() => null);
  return cachedPromise;
}

/** Devolve o índice de frame (`0..nt-1`) mais próximo do instante alvo (ms UTC). */
export function pressureFrameIndex(
  file: Pick<PressureIsobarsFile, 't0' | 'stepHours' | 'frames'>,
  targetMs: number | null,
): number {
  const n = file.frames.length;
  if (n <= 1) return 0;
  if (targetMs == null || !Number.isFinite(targetMs)) return 0;
  const stepSec = Math.max(1, file.stepHours || 3) * 3600;
  const raw = Math.round((targetMs / 1000 - file.t0) / stepSec);
  return Math.max(0, Math.min(n - 1, raw));
}

/**
 * Escolhe o ponto médio de uma polilinha `[lon, lat][]` para colocar a etiqueta
 * `1016` / `1020`, devolvendo `[lat, lon]` para Leaflet.
 */
export function isobarLabelAnchor(coords: ReadonlyArray<readonly [number, number]>): [number, number] | null {
  if (!coords.length) return null;
  if (coords.length === 2) {
    return [(coords[0][1] + coords[1][1]) / 2, (coords[0][0] + coords[1][0]) / 2];
  }
  const mid = coords[Math.floor(coords.length / 2)];
  return [mid[1], mid[0]];
}

/**
 * Suavização Chaikin (corner-cutting) de uma polilinha `[lon, lat][]` em
 * `[lat, lon][]` prontos para Leaflet — transforma segmentos poligonais em
 * curvas fluidas estilo Windy sem inflar o JSON. Fecha suavemente anéis
 * quando o início e o fim coincidem (`< 0,35°`).
 */
export function smoothIsobarPolyline(
  coords: ReadonlyArray<readonly [number, number]>,
  iterations = 2,
): [number, number][] {
  if (coords.length < 3 || iterations <= 0) {
    return coords.map(([lon, lat]) => [lat, lon]);
  }
  const first = coords[0];
  const last = coords[coords.length - 1];
  const closed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.35;
  let pts: [number, number][] = (closed ? coords.slice(0, -1) : coords).map(([lon, lat]) => [lat, lon]);
  if (pts.length < 3) return coords.map(([lon, lat]) => [lat, lon]);

  for (let it = 0; it < iterations; it++) {
    const next: [number, number][] = [];
    if (closed) {
      const m = pts.length;
      for (let i = 0; i < m; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % m];
        next.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        next.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
    } else {
      next.push(pts[0]);
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        next.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        next.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      next.push(pts[pts.length - 1]);
    }
    pts = next;
  }
  if (closed && pts.length) pts.push(pts[0]);
  return pts;
}
