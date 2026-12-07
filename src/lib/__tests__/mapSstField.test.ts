import { describe, expect, it } from 'vitest';
import {
  sstFill,
  sstNorm,
  sstRange,
  sstLegendGradient,
  idwSst,
  collectSstSamples,
  MAP_SST_MIN,
  MAP_SST_MAX,
  SST_COLOR_STOPS,
} from '@/lib/mapSstField';
import { landAwareFalloff, isOceanFieldSpot } from '@/lib/mapHsField';
import type { MapHoursFile } from '@/lib/mapHours';

describe('mapSstField', () => {
  it('IDW is closer to the nearer sample', () => {
    const samples = [
      { lat: 38.73, lon: -9.47, sst: 22 },
      { lat: 41.15, lon: -8.68, sst: 14 },
    ];
    const nearGuincho = idwSst(samples, 38.74, -9.48, 80);
    expect(nearGuincho).not.toBeNull();
    expect(nearGuincho!).toBeGreaterThan(19);
    expect(nearGuincho!).toBeLessThan(22.1);
  });

  it('returns null beyond max distance', () => {
    const samples = [{ lat: 38.73, lon: -9.47, sst: 18 }];
    expect(idwSst(samples, 32.6, -16.9, 80)).toBeNull();
  });

  it('sstFill differentiates very cold, cold, mild, warm and very warm', () => {
    expect(sstFill(0).a).toBe(0);
    const veryCold = sstFill(MAP_SST_MIN);
    const cold = sstFill(15);
    const cool = sstFill(17);
    const mild = sstFill(19);
    const warm = sstFill(21);
    const veryWarm = sstFill(23);
    const extreme = sstFill(MAP_SST_MAX);

    expect(veryCold).toMatchObject({ r: 29, g: 78, b: 216 });
    expect(cold).toMatchObject({ r: 2, g: 132, b: 199 });
    expect(cool).toMatchObject({ r: 34, g: 211, b: 238 });
    expect(mild).toMatchObject({ r: 52, g: 211, b: 153 });
    expect(warm).toMatchObject({ r: 250, g: 204, b: 21 });
    expect(veryWarm).toMatchObject({ r: 249, g: 115, b: 22 });
    expect(extreme).toMatchObject({ r: 239, g: 68, b: 68 });

    // Adjacent bands must be visually distinct (Euclidean RGB distance ≥ 60)
    const dist = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) =>
      Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
    expect(dist(veryCold, cold)).toBeGreaterThanOrEqual(60);
    expect(dist(cold, cool)).toBeGreaterThanOrEqual(60);
    expect(dist(cool, mild)).toBeGreaterThanOrEqual(60);
    expect(dist(mild, warm)).toBeGreaterThanOrEqual(60);
    expect(dist(warm, veryWarm)).toBeGreaterThanOrEqual(60);
    expect(dist(veryWarm, extreme)).toBeGreaterThanOrEqual(45);

    expect(veryCold.a).toBeGreaterThanOrEqual(0.65);
    expect(extreme.a).toBeGreaterThan(veryCold.a);
    expect(sstNorm(19)).toBeCloseTo(0.5, 5);
  });

  it('sstLegendGradient and sstRange reflect stops and samples', () => {
    const grad = sstLegendGradient();
    expect(grad.startsWith('linear-gradient(to right,')).toBe(true);
    for (const s of SST_COLOR_STOPS) {
      expect(grad).toContain(`rgb(${s.r} ${s.g} ${s.b})`);
    }
    expect(sstRange([])).toBeNull();
    expect(
      sstRange([
        { lat: 38.7, lon: -9.4, sst: 16.2 },
        { lat: 37.0, lon: -7.9, sst: 21.8 },
        { lat: 41.1, lon: -8.6, sst: 14.5 },
      ]),
    ).toEqual({ min: 14.5, max: 21.8 });
  });

  it('collectSstSamples follows the hour index', () => {
    const file = {
      generatedAt: '2026-09-03T07:00:00.000Z',
      stepHours: 3,
      times: ['2026-09-03T08:00', '2026-09-03T11:00', '2026-09-03T14:00', '2026-09-03T17:00'],
      sports: ['surf'],
      spots: {},
      sst: { guincho: [14, 16, 18, 22] },
    } as unknown as MapHoursFile;
    const spots = [{ id: 'guincho', lat: 38.73, lon: -9.47 }];
    expect(collectSstSamples(file, spots, 0)[0]?.sst).toBe(14);
    expect(collectSstSamples(file, spots, 3)[0]?.sst).toBe(22);
  });

  it('skips inland wake/lagoa spots in the ocean field', () => {
    expect(isOceanFieldSpot({ type: 'surf', bestSwell: 'NW' })).toBe(true);
    const file = {
      generatedAt: '2026-09-03T07:00:00.000Z',
      stepHours: 3,
      times: ['2026-09-03T08:00'],
      sports: ['surf'],
      spots: {},
      sst: { alqueva: [18], guincho: [18] },
    } as unknown as MapHoursFile;
    const samples = collectSstSamples(
      file,
      [
        { id: 'alqueva', lat: 38.2, lon: -7.5, type: 'wakeboard', bestSwell: 'Lagoa' },
        { id: 'guincho', lat: 38.73, lon: -9.47, type: 'surf', bestSwell: 'NW' },
      ],
      0,
    );
    expect(samples).toHaveLength(1);
    expect(samples[0].lat).toBe(38.73);
  });

  it('landAwareFalloff keeps ocean and kills inland cells', () => {
    const guincho = { lat: 38.73, lon: -9.47 };
    const ocean = landAwareFalloff(38.73, -9.95, guincho, 8, 38, 'mainland');
    const inland = landAwareFalloff(38.73, -8.55, guincho, 8, 38, 'mainland');
    expect(ocean).toBeGreaterThan(0.9);
    expect(inland).toBeLessThan(0.35);
  });
});
