import { describe, expect, it } from 'vitest';
import { isobarLabelAnchor, pressureFrameIndex, smoothIsobarPolyline } from '@/lib/pressureIsobars';

describe('pressureIsobars client helpers', () => {
  it('pressureFrameIndex devolve o índice mais próximo dentro de [0, nt-1]', () => {
    const file = {
      t0: 1_700_000_000,
      stepHours: 3,
      frames: Array.from({ length: 17 }, () => ({ lines: [], centers: [] })),
    };
    expect(pressureFrameIndex(file, null)).toBe(0);
    expect(pressureFrameIndex(file, (1_700_000_000 - 3600) * 1000)).toBe(0);
    expect(pressureFrameIndex(file, (1_700_000_000 + 3 * 3600) * 1000)).toBe(1);
    expect(pressureFrameIndex(file, (1_700_000_000 + 18 * 3600) * 1000)).toBe(6);
    expect(pressureFrameIndex(file, (1_700_000_000 + 96 * 3600) * 1000)).toBe(16);
  });

  it('isobarLabelAnchor devolve [lat, lon] do vértice central', () => {
    expect(isobarLabelAnchor([])).toBeNull();
    expect(
      isobarLabelAnchor([
        [-12, 36],
        [-10, 38],
        [-8, 40],
      ]),
    ).toEqual([38, -10]);
  });

  it('smoothIsobarPolyline suaviza curvas abertas preservando extremos e fecha anéis', () => {
    const open = smoothIsobarPolyline(
      [
        [-20, 35],
        [-15, 40],
        [-10, 35],
      ],
      2,
    );
    expect(open.length).toBeGreaterThan(3);
    expect(open[0]).toEqual([35, -20]);
    expect(open[open.length - 1]).toEqual([35, -10]);

    const ring = smoothIsobarPolyline(
      [
        [-10, 40],
        [-6, 40],
        [-6, 44],
        [-10, 44],
        [-10, 40],
      ],
      1,
    );
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(ring.length).toBe(9);
  });
});
