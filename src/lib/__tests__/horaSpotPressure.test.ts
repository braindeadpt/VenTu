import { describe, expect, it } from 'vitest';
import { horaDeLinha, type LinhaForecast } from '@/lib/horaSpot';

const LOCAL = { lat: 38.73, lon: -9.47, praiaVirada: 270 };

function linha(hour: number, pressureMsl?: number): LinhaForecast {
  const hh = String(hour).padStart(2, '0');
  return {
    time: `2026-07-21T${hh}:00+01:00`,
    windSpeed: 7,
    windDirection: 320,
    windGust: 9,
    waveHeight: 1.4,
    wavePeriod: 11,
    waveDirection: 310,
    tideHeight: 0.2,
    ...(pressureMsl != null ? { pressureMsl } : {}),
  };
}

describe('horaDeLinha — pressão atmosférica e tendência barométrica 3h', () => {
  it('calcula pressao inteira e tendência a subir (+1), estável (0) e a descer (−1)', () => {
    const serie: LinhaForecast[] = [
      linha(9, 1012),
      linha(10, 1013),
      linha(11, 1014),
      linha(12, 1015), // +3 vs 9h → +1
      linha(13, 1015), // +2 vs 10h → +1
      linha(14, 1014.4), // +0.4 vs 11h → 0 (1014 vs 1014)
      linha(15, 1012), // -3 vs 12h → -1
    ];
    expect(horaDeLinha(serie, 0, LOCAL)).toMatchObject({ pressao: 1012, pressaoTend: 1 });
    expect(horaDeLinha(serie, 3, LOCAL)).toMatchObject({ pressao: 1015, pressaoTend: 1 });
    expect(horaDeLinha(serie, 5, LOCAL)).toMatchObject({ pressao: 1014, pressaoTend: 0 });
    expect(horaDeLinha(serie, 6, LOCAL)).toMatchObject({ pressao: 1012, pressaoTend: -1 });
  });

  it('omite pressao e pressaoTend quando a série não traz pressureMsl', () => {
    const h = horaDeLinha([linha(12)], 0, LOCAL);
    expect(h.pressao).toBeUndefined();
    expect(h.pressaoTend).toBeUndefined();
  });

  it('selecciona referência de 3 h por timestamp mesmo quando falta uma hora intermédia', () => {
    // Horas 10, 11, 13, 14 (falta a 12h): na hora 14 deve comparar com 11h (1014), não 10h (1010)
    const serie: LinhaForecast[] = [
      linha(10, 1010),
      linha(11, 1014),
      linha(13, 1013),
      linha(14, 1012),
    ];
    expect(horaDeLinha(serie, 3, LOCAL)).toMatchObject({ pressao: 1012, pressaoTend: -1 });
  });

  it('omite pressaoTend quando não existem amostras a ±3 h (distinto de estável)', () => {
    const h = horaDeLinha([linha(12, 1018)], 0, LOCAL);
    expect(h.pressao).toBe(1018);
    expect(h.pressaoTend).toBeUndefined();
  });
});
