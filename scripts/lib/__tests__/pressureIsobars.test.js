import { describe, expect, it } from 'vitest';
import {
  ISOBAR_TIER,
  encodePressureIsobars,
  extractIsobars,
  findPressureCenters,
} from '../pressureIsobars';

function syntheticPressureField(tier, highCenter, lowCenter) {
  const nx = Math.round((tier.east - tier.west) / tier.step) + 1;
  const ny = Math.round((tier.north - tier.south) / tier.step) + 1;
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    const lat = tier.south + j * tier.step;
    for (let i = 0; i < nx; i++) {
      const lon = tier.west + i * tier.step;
      const dh = (lat - highCenter[0]) ** 2 + (lon - highCenter[1]) ** 2;
      const dl = (lat - lowCenter[0]) ** 2 + (lon - lowCenter[1]) ** 2;
      // Base 1013 hPa + Anticiclone (+18 hPa) - Depressão (-20 hPa)
      out[j * nx + i] = 1013 + 18 * Math.exp(-dh / 180) - 20 * Math.exp(-dl / 160);
    }
  }
  return out;
}

describe('pressureIsobars (Marching Squares 4 hPa + centros H/L)', () => {
  it('extrai isóbaras de 4 em 4 hPa e detecta centros H e L próximos dos picos sintéticos', () => {
    const tier = { id: 'test', step: 1, south: 20, north: 60, west: -50, east: 10 };
    const hpa = syntheticPressureField(tier, [36, -28], [52, -16]);
    const lines = extractIsobars(hpa, tier, 4);
    expect(lines.length).toBeGreaterThan(5);
    expect(lines.every((l) => l.p % 4 === 0 && l.c.length >= 3)).toBe(true);

    const centers = findPressureCenters(hpa, tier);
    const high = centers.find((c) => c.t === 'H');
    const low = centers.find((c) => c.t === 'L');
    expect(high).toBeDefined();
    expect(low).toBeDefined();
    expect(Math.abs(high.lat - 36)).toBeLessThanOrEqual(1);
    expect(Math.abs(high.lon - -28)).toBeLessThanOrEqual(1);
    expect(high.p).toBeGreaterThanOrEqual(1028);
    expect(Math.abs(low.lat - 52)).toBeLessThanOrEqual(1);
    expect(Math.abs(low.lon - -16)).toBeLessThanOrEqual(1);
    expect(low.p).toBeLessThanOrEqual(996);
  });

  it('encodePressureIsobars converte Pa em hPa e gera payload v1 compacto', () => {
    const hpa = syntheticPressureField(ISOBAR_TIER, [37, -28], [55, -18]);
    const pa = Float32Array.from(hpa, (v) => v * 100);
    const file = encodePressureIsobars({
      paFrames: [pa, pa],
      times: [1_700_000_000, 1_700_010_800],
      generatedAt: '2026-07-21T00:00:00.000Z',
      source: 'test',
    });
    expect(file.v).toBe(1);
    expect(file.stepHpa).toBe(2);
    expect(file.stepHours).toBe(3);
    expect(file.nt).toBe(2);
    expect(file.frames).toHaveLength(2);
    expect(file.frames[0].lines.length).toBeGreaterThan(5);
    expect(file.frames[0].centers.some((c) => c.t === 'H')).toBe(true);
    expect(file.frames[0].centers.some((c) => c.t === 'L')).toBe(true);
  });

  it('preserva contornos lineares compridos simplificados para 2 pontos', () => {
    const tier = { id: 'lin', step: 1, south: 30, north: 46, west: -20, east: -4 };
    const nx = 17;
    const ny = 17;
    const hpa = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        hpa[j * nx + i] = 1004 + i; // gradiente oeste→este perfeitamente linear
      }
    }
    const lines = extractIsobars(hpa, tier, 4);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => l.c.length === 2)).toBe(true);
  });
});
