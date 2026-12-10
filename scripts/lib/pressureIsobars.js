'use strict';

/**
 * pressureIsobars.js — extracção de isóbaras de pressão atmosférica (MSLP,
 * 4 em 4 hPa) e centros de altas (H) / baixas (L) pressões a partir da grelha
 * NOAA GFS (`ncep_global`, variável `prmslmsl` em Pa) servida pelo PacIOOS ERDDAP.
 *
 * Tudo corre em Node (GitHub Actions / build-sea-grid.js), produzindo
 * `public/data/pressure-isobars.json` pronto a desenhar no Leaflet com custo
 * mínimo de CPU e rede no telemóvel.
 */

const ISOBAR_FORMAT_VERSION = 1;
const ISOBAR_STEP_HPA = 2;
const ISOBAR_MIN_AGE_HOURS = 5.5;

/** Domínio sinóptico Atlântico Norte + Europa Ocidental em 1° (53 × 85 = 4 505 nós). */
const ISOBAR_TIER = Object.freeze({
  id: 'isobars',
  step: 1,
  south: 14,
  north: 66,
  west: -64,
  east: 20,
});

const ERDDAP_PRESSURE = Object.freeze({
  dataset: 'ncep_global',
  vars: ['prmslmsl'],
  depth: false,
  stride: 1,
});

const r1 = (x) => Math.round(x * 10) / 10;

function dimsOf(tier) {
  const nx = Math.round((tier.east - tier.west) / tier.step) + 1;
  const ny = Math.round((tier.north - tier.south) / tier.step) + 1;
  return { nx, ny };
}

/**
 * 1 passo de suavização binomial 3×3 (pesos 1-2-1) para remover micro-ruído
 * orográfico nas isóbaras sem deslocar centros sinópticos.
 */
function smoothGrid(vals, nx, ny) {
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let sum = 0;
      let wsum = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= ny) continue;
        const wy = dj === 0 ? 2 : 1;
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= nx) continue;
          const v = vals[jj * nx + ii];
          if (!Number.isFinite(v)) continue;
          const w = wy * (di === 0 ? 2 : 1);
          sum += v * w;
          wsum += w;
        }
      }
      out[j * nx + i] = wsum > 0 ? sum / wsum : NaN;
    }
  }
  return out;
}

/** Simplificação Douglas-Peucker em graus. */
function simplifyLine(pts, tol = 0.22) {
  if (pts.length <= 2) return pts;
  const tolSq = tol * tol;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let maxD = 0;
    let idx = -1;
    for (let k = a + 1; k < b; k++) {
      const [px, py] = pts[k];
      let dSq;
      if (lenSq === 0) {
        dSq = (px - ax) * (px - ax) + (py - ay) * (py - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const qx = ax + t * dx;
        const qy = ay + t * dy;
        dSq = (px - qx) * (px - qx) + (py - qy) * (py - qy);
      }
      if (dSq > maxD) {
        maxD = dSq;
        idx = k;
      }
    }
    if (maxD > tolSq && idx > a && idx < b) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const res = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) res.push(pts[i]);
  return res;
}

/** Encadeia segmentos [p1, p2] em polilinhas contínuas. */
function chainSegments(segments) {
  const keyOf = (p) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const adj = new Map();
  const addEdge = (k, segIdx, end) => {
    let arr = adj.get(k);
    if (!arr) {
      arr = [];
      adj.set(k, arr);
    }
    arr.push([segIdx, end]);
  };
  for (let i = 0; i < segments.length; i++) {
    addEdge(keyOf(segments[i][0]), i, 0);
    addEdge(keyOf(segments[i][1]), i, 1);
  }
  const used = new Uint8Array(segments.length);
  const chains = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const poly = [segments[i][0], segments[i][1]];

    const extend = (atEnd) => {
      for (;;) {
        const tip = atEnd ? poly[poly.length - 1] : poly[0];
        const list = adj.get(keyOf(tip));
        if (!list) break;
        let found = -1;
        let nextPt = null;
        for (const [si, end] of list) {
          if (used[si]) continue;
          found = si;
          nextPt = segments[si][end === 0 ? 1 : 0];
          break;
        }
        if (found < 0) break;
        used[found] = 1;
        if (atEnd) poly.push(nextPt);
        else poly.unshift(nextPt);
      }
    };
    extend(true);
    extend(false);
    chains.push(poly);
  }
  return chains;
}

/**
 * Marching Squares sobre uma grelha regular de pressão (em hPa).
 * Devolve `{ p, c: [[lon, lat], ...] }[]`.
 */
function extractIsobars(hpaVals, tier, stepHpa = ISOBAR_STEP_HPA) {
  const { nx, ny } = dimsOf(tier);
  let minP = Infinity;
  let maxP = -Infinity;
  for (let k = 0; k < hpaVals.length; k++) {
    const v = hpaVals[k];
    if (!Number.isFinite(v)) continue;
    if (v < minP) minP = v;
    if (v > maxP) maxP = v;
  }
  if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return [];

  const first = Math.ceil(minP / stepHpa) * stepHpa;
  const last = Math.floor(maxP / stepHpa) * stepHpa;
  const out = [];

  const interp = (a, b, va, vb, level) => {
    const d = vb - va;
    if (Math.abs(d) < 1e-9) return 0.5 * (a + b);
    return a + ((level - va) / d) * (b - a);
  };

  for (let level = first; level <= last; level += stepHpa) {
    const segs = [];
    for (let j = 0; j < ny - 1; j++) {
      const lat0 = tier.south + j * tier.step;
      const lat1 = lat0 + tier.step;
      const row0 = j * nx;
      const row1 = (j + 1) * nx;
      for (let i = 0; i < nx - 1; i++) {
        const v0 = hpaVals[row0 + i]; // SW
        const v1 = hpaVals[row0 + i + 1]; // SE
        const v2 = hpaVals[row1 + i + 1]; // NE
        const v3 = hpaVals[row1 + i]; // NW
        if (!Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(v2) || !Number.isFinite(v3)) continue;

        const mask =
          (v0 >= level ? 1 : 0) |
          (v1 >= level ? 2 : 0) |
          (v2 >= level ? 4 : 0) |
          (v3 >= level ? 8 : 0);
        if (mask === 0 || mask === 15) continue;

        const lon0 = tier.west + i * tier.step;
        const lon1 = lon0 + tier.step;
        // 0: S (v0-v1), 1: E (v1-v2), 2: N (v3-v2), 3: W (v0-v3)
        const pt = (edge) => {
          if (edge === 0) return [interp(lon0, lon1, v0, v1, level), lat0];
          if (edge === 1) return [lon1, interp(lat0, lat1, v1, v2, level)];
          if (edge === 2) return [interp(lon0, lon1, v3, v2, level), lat1];
          return [lon0, interp(lat0, lat1, v0, v3, level)];
        };

        // Casos de sela (5 e 10) resolvidos pela média da célula
        if (mask === 5) {
          const avg = 0.25 * (v0 + v1 + v2 + v3);
          if (avg >= level) {
            segs.push([pt(0), pt(1)], [pt(2), pt(3)]);
          } else {
            segs.push([pt(0), pt(3)], [pt(1), pt(2)]);
          }
          continue;
        }
        if (mask === 10) {
          const avg = 0.25 * (v0 + v1 + v2 + v3);
          if (avg >= level) {
            segs.push([pt(0), pt(3)], [pt(1), pt(2)]);
          } else {
            segs.push([pt(0), pt(1)], [pt(2), pt(3)]);
          }
          continue;
        }

        const edges = [];
        if ((mask & 1) !== ((mask >> 1) & 1)) edges.push(0);
        if (((mask >> 1) & 1) !== ((mask >> 2) & 1)) edges.push(1);
        if (((mask >> 2) & 1) !== ((mask >> 3) & 1)) edges.push(2);
        if (((mask >> 3) & 1) !== (mask & 1)) edges.push(3);
        if (edges.length === 2) segs.push([pt(edges[0]), pt(edges[1])]);
      }
    }

    for (const chain of chainSegments(segs)) {
      const simp = simplifyLine(chain, 0.2).map(([lon, lat]) => [r1(lon), r1(lat)]);
      if (simp.length < 2) continue;
      // Descarta micro-artefactos (< 2° de extensão)
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const [x, y] of simp) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (maxX - minX + (maxY - minY) < 2.2) continue;
      out.push({ p: level, c: simp });
    }
  }
  return out;
}

/**
 * Detecta centros de altas (H) e baixas (L) pressões: extremos locais numa
 * janela de ±4 células com proeminência mínima ≥ 2,5 hPa e afastamento ≥ 10°.
 */
function findPressureCenters(hpaVals, tier) {
  const { nx, ny } = dimsOf(tier);
  const R = 4;
  const raw = [];
  for (let j = R; j < ny - R; j++) {
    for (let i = R; i < nx - R; i++) {
      const v = hpaVals[j * nx + i];
      if (!Number.isFinite(v)) continue;
      let isMax = true;
      let isMin = true;
      let ringSum = 0;
      let ringN = 0;
      for (let dj = -R; dj <= R; dj++) {
        for (let di = -R; di <= R; di++) {
          if (di === 0 && dj === 0) continue;
          const nv = hpaVals[(j + dj) * nx + (i + di)];
          if (!Number.isFinite(nv)) {
            isMax = false;
            isMin = false;
            break;
          }
          if (nv >= v) isMax = false;
          if (nv <= v) isMin = false;
          if (Math.abs(di) === R || Math.abs(dj) === R) {
            ringSum += nv;
            ringN++;
          }
        }
        if (!isMax && !isMin) break;
      }
      if (!isMax && !isMin) continue;
      const prom = ringN > 0 ? Math.abs(v - ringSum / ringN) : 0;
      if (prom < 1.2) continue;
      if (isMax && v < 1016) continue;
      if (isMin && v > 1010) continue;
      raw.push({
        t: isMax ? 'H' : 'L',
        p: Math.round(v),
        lat: r1(tier.south + j * tier.step),
        lon: r1(tier.west + i * tier.step),
        prom,
      });
    }
  }
  raw.sort((a, b) => b.prom - a.prom);
  const kept = [];
  const counts = { H: 0, L: 0 };
  for (const c of raw) {
    if (counts[c.t] >= 4) continue;
    const tooClose = kept.some((k) => k.t === c.t && Math.hypot(k.lat - c.lat, k.lon - c.lon) < 10);
    if (tooClose) continue;
    counts[c.t]++;
    kept.push({ t: c.t, p: c.p, lat: c.lat, lon: c.lon });
  }
  return kept;
}

/**
 * Converte um array de `prmslmsl` (Pa) — seja flat `[t * nx * ny + nó]` vindo
 * de `gridFromRows`, seja `Array<Float32Array>` por frame — no JSON v1 de isóbaras.
 */
function encodePressureIsobars({ paFrames, tier = ISOBAR_TIER, times, generatedAt, source, stepHpa = ISOBAR_STEP_HPA }) {
  const { nx, ny } = dimsOf(tier);
  const n = nx * ny;
  const nt = times.length;
  const isFlat = ArrayBuffer.isView(paFrames) || (Array.isArray(paFrames) && typeof paFrames[0] === 'number');
  const frames = [];
  for (let t = 0; t < nt; t++) {
    const hpa = new Float32Array(n);
    const src = isFlat ? paFrames : paFrames[t];
    const base = isFlat ? t * n : 0;
    for (let k = 0; k < n; k++) {
      const v = src[base + k];
      // GFS `prmslmsl` vem em Pa (~95000..105000); se já vier em hPa (<2000), aceita directo.
      hpa[k] = Number.isFinite(v) ? (v > 2000 ? v / 100 : v) : NaN;
    }
    const sm = smoothGrid(smoothGrid(hpa, nx, ny), nx, ny);
    frames.push({
      lines: extractIsobars(sm, tier, stepHpa),
      centers: findPressureCenters(sm, tier),
    });
  }
  return {
    v: ISOBAR_FORMAT_VERSION,
    generatedAt,
    source,
    stepHpa,
    t0: times[0],
    stepHours: times.length > 1 ? Math.round((times[1] - times[0]) / 3600) : 3,
    nt: frames.length,
    bounds: { south: tier.south, north: tier.north, west: tier.west, east: tier.east },
    frames,
  };
}

function isIsobarsFresh(file, nowMs, minAgeHours = ISOBAR_MIN_AGE_HOURS) {
  if (!file || file.v !== ISOBAR_FORMAT_VERSION || !Array.isArray(file.frames) || !file.frames.length) return false;
  const ageH = (nowMs - Date.parse(file.generatedAt)) / 3_600_000;
  return Number.isFinite(ageH) && ageH >= 0 && ageH < minAgeHours;
}

module.exports = {
  ISOBAR_FORMAT_VERSION,
  ISOBAR_STEP_HPA,
  ISOBAR_MIN_AGE_HOURS,
  ISOBAR_TIER,
  ERDDAP_PRESSURE,
  smoothGrid,
  simplifyLine,
  chainSegments,
  extractIsobars,
  findPressureCenters,
  encodePressureIsobars,
  isIsobarsFresh,
};
