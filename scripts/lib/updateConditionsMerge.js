const { wavePowerFromMarine, seriesMean, finiteOrNull, tideFromSeries } = require('./updateConditionsPure');

/** SMOC surface current. Missing arrays (tests, older payloads) → slack water. */
function readOceanCurrent(hourly, i) {
  const spd = Number(hourly?.ocean_current_velocity?.[i]);
  const dir = Number(hourly?.ocean_current_direction?.[i]);
  return {
    currentSpeed: Number.isFinite(spd) && spd > 0 ? Math.round(spd * 100) / 100 : 0,
    currentDir: Number.isFinite(dir) ? ((Math.round(dir) % 360) + 360) % 360 : 0,
  };
}

function buildConditionsRow(marineData, weatherData, current, biasRow, confidenceDetail, dailyConfidence, useMultiModel) {
  return {
    ...biasRow,
    confidence: confidenceDetail.confidence,
    confidenceDetail: {
      waveSpread: confidenceDetail.waveSpread,
      windSpread: confidenceDetail.windSpread,
      waveSpreadPct: confidenceDetail.waveSpreadPct,
      windSpreadPct: confidenceDetail.windSpreadPct,
      combinedSpreadPct: confidenceDetail.combinedSpreadPct,
      degraded: confidenceDetail.degraded ?? !useMultiModel,
    },
    dailyConfidence,
    ...(weatherData._windBlend ? { windBlend: {
      method: weatherData._windBlend.method,
      blended: weatherData._windBlend.blended,
      modelCount: weatherData._windBlend.modelCount,
    } } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Linhas horárias do forecast. Auditoria de dados 16/10:
 * - M2: um valor em falta na fonte fica `null` (antes `|| 0` virava «0 kt /
 *   0 m / 0 °C»). A UI diz «sem dados» e o motor v6 não avalia essa hora.
 * - A4: `tideHeight` é a maré relativa ao nível médio da PRÓPRIA série
 *   (retira-se a média de `sea_level_height_msl`, deslocada −0,35 a −0,41 m
 *   no continente); `horaSpot.ts` soma o nível médio do porto IH.
 */
/**
 * Chuva e nuvens da hora (#218, §1 da issue): a mesma fonte e a mesma hora do
 * vento (Open-Meteo forecast, `precipitation` mm/h e `cloud_cover` %).
 * Formato compacto, porque vai em cada `forecasts/<id>.json`
 * (conta para o orçamento de `public/data`):
 * - `cloudCover` (% inteiro) sempre que a série o traz: é também a marca de que
 *   a hora tem dados de tempo;
 * - `precipitation` (mm/h, 1 casa) só quando chove (> 0 depois de arredondar).
 *   Sem o campo e com `cloudCover` = 0 mm/h; sem os dois = «sem dados»
 *   (`horaSpot.ts:horaDeLinha`). Medido a 25/10/2026: +0,50 MB por cópia
 *   (nomes completos e zeros explícitos custavam +1,08 MB por cópia).
 * `null` da série nunca vira 0 (como o `uvIndex`).
 */
function rainCloudFields(wh, i) {
  const out = {};
  const cc = wh.cloud_cover?.[i];
  if (cc != null && Number.isFinite(Number(cc))) out.cloudCover = Math.max(0, Math.min(100, Math.round(Number(cc))));
  const pr = wh.precipitation?.[i];
  if (pr != null && Number.isFinite(Number(pr))) {
    const mm = Math.round(Math.max(0, Number(pr)) * 10) / 10;
    if (mm > 0) out.precipitation = mm;
    // série com chuva mas sem nuvens: o 0 tem de ficar explícito (não há marca)
    else if (out.cloudCover == null) out.precipitation = 0;
  }
  return out;
}

function mergeForecast(marineData, weatherData) {
  const result = [];
  const mh = marineData.hourly;
  const wh = weatherData.hourly;
  const maxHours = Math.min(mh.time.length, 168);
  const tideMean = seriesMean(mh.sea_level_height_msl);
  // Alinha weather a marine por timestamp (nunca índice cego): se uma das APIs
  // Open-Meteo atrasar 1 h ou saltar um slot, evita misturar vento de outra hora.
  const weatherByTime = new Map();
  if (Array.isArray(wh?.time)) {
    for (let k = 0; k < wh.time.length; k++) {
      if (typeof wh.time[k] === 'string' && !weatherByTime.has(wh.time[k])) {
        weatherByTime.set(wh.time[k], k);
      }
    }
  }
  const useTimestampMatch = weatherByTime.size > 0;
  for (let i = 0; i < maxHours; i += 1) {
    const t = mh.time[i];
    const wi = useTimestampMatch ? weatherByTime.get(t) : i < (wh?.time?.length ?? 0) ? i : undefined;
    if (wi === undefined) continue;
    const fh = finiteOrNull(mh.wave_height?.[i]);
    const ft = finiteOrNull(mh.wave_period?.[i]);
    const fSwellH = finiteOrNull(mh.swell_wave_height?.[i]);
    const fSwellT = finiteOrNull(mh.swell_wave_period?.[i]);
    result.push({
      time: t, waveHeight: fh, wavePeriod: ft,
      waveDirection: finiteOrNull(mh.wave_direction?.[i]),
      swellHeight: fSwellH, swellPeriod: fSwellT,
      swellDirection: finiteOrNull(mh.swell_wave_direction?.[i]),
      windWaveHeight: finiteOrNull(mh.wind_wave_height?.[i]),
      wavePowerKw:
        fh == null && fSwellH == null
          ? null
          : wavePowerFromMarine({ swellHeight: fSwellH ?? 0, swellPeriod: fSwellT ?? 0, waveHeight: fh ?? 0, wavePeriod: ft ?? 0 }),
      windSpeed: finiteOrNull(wh.wind_speed_10m?.[wi]),
      windDirection: finiteOrNull(wh.wind_direction_10m?.[wi]),
      windGust: finiteOrNull(wh.wind_gusts_10m?.[wi]),
      waterTemp: finiteOrNull(mh.sea_surface_temperature?.[i]),
      ...(Number.isFinite(Number(wh.temperature_2m?.[wi])) && wh.temperature_2m?.[wi] != null
        ? { airTemp: Math.round(Number(wh.temperature_2m[wi]) * 10) / 10 }
        : {}),
      // uv_index: `Number(null) === 0` — null da série significa «sem
      // dados», nunca «UV 0». Só emitimos o campo com valor real.
      ...(wh.uv_index?.[wi] != null &&
        Number.isFinite(Number(wh.uv_index[wi]))
        ? { uvIndex: Math.round(Number(wh.uv_index[wi]) * 10) / 10 }
        : {}),
      ...rainCloudFields(wh, wi),
      ...(wh.pressure_msl?.[wi] != null && Number.isFinite(Number(wh.pressure_msl[wi]))
        ? { pressureMsl: Math.round(Number(wh.pressure_msl[wi])) }
        : {}),
      tideHeight: tideFromSeries(mh.sea_level_height_msl?.[i], tideMean),
      ...readOceanCurrent(mh, i),
    });
  }
  return result;
}

module.exports = { buildConditionsRow, mergeForecast, rainCloudFields, readOceanCurrent };
