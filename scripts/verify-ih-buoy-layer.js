/**
 * Verify IH buoy layer after fetch-ih-buoys.js — fails the job when IH_API_KEY
 * is configured but the produced data lacks the observed-wave layer.
 *
 * Contract (validated on 2026-09-02 with the real IH_API_KEY):
 *   - `getDatawellData` serves ONLY the Datawell Waverider family. The Fugro
 *     stations 2 (CSA88/2, Nazaré Costeira), 1010 (ZLT1) and 1011 (ZLT2)
 *     return an EMPTY set on a 48 h window — no HTTP error, no 401/403 — even
 *     though the keyless OGC API `buoys_Fugro_oceanor_wavescan/items` shows
 *     all three with last_data = 2026-09-02T11:00 (live stations, no NRT gap).
 *     Live stations + empty series = the endpoint does not cover this family.
 *   - The Datawell coastal buoys Leixões (4, CSA92/D), Sines (19, CSA83/1D),
 *     Faro (20, CSA82/D) and Caniçal (33, CSA94) all returned fresh readings
 *     (≤ 2 h) in the same run.
 *
 * Therefore:
 *   1. FAIL (exit 1) when `hasWaveData !== true` — the keyed run produced no
 *      wave rows at all (the honest "the layer is down" signal).
 *   2. FAIL (exit 1) when EVERY Datawell coastal buoy (4/19/20/33) lacks a
 *      fresh `latest` reading — same signal, from a keyed run that has no
 *      working station. Individual buoys drop out of service naturally (in
 *      the same collection BOND1–6 have last_data between 2022 and 2025), so
 *      requiring all four simultaneously would repeat the original defect: a
 *      maintenance stop in Faro stalls production on third-party data.
 *   3. WARNING (never fails) for the Fugro 2 buoy while it has no `latest` —
 *      so that IF IH ever starts serving the Fugro family through
 *      `getDatawellData`, it is noticed instead of silently accepted. Same for
 *      any individual Datawell station that is missing, has a wrong family or
 *      lacks a fresh reading.
 *
 *   4. UPSTREAM OUTAGE (incidente 2026-10-23, HTTP 500 em todas as Datawell):
 *      quando fetch-ih-buoys.js classificou o run como 'upstream-outage'
 *      (TODOS os pedidos falharam com 5xx/408/429/timeout/rede — ver
 *      classifyWaveFetch em lib/ihBuoys.js) o passo NÃO falha: emite
 *      ::warning:: com a idade das leituras mantidas e deixa o pipeline
 *      seguir. Um outage do IH não é acionável do nosso lado e não pode
 *      travar o commit/deploy dos dados. Continua a FALHAR: zero boias
 *      listadas (falha antes, no fetch) e key configurada com todas as
 *      respostas 2xx sem série ('empty' → regra 1).
 *
 *   5. KEY REJEITADA (HTTP 401/403): o fetch escreve
 *      `waveFetchStatus: 'auth'` + `apiKeyStatus: 'unauthorized'` e sai 0 —
 *      a camada IH corre degradada (fallback WMO/Copernicus) sem travar
 *      Open-Meteo/marés/commit/deploy. Este passo emite ::warning:: e sai 0
 *      (nunca falha): a key morta é acionável mas já foi alertada no fetch.
 *
 * Exit 0 = OK · exit 1 = ::error:: com diagnóstico (o job falha no passo).
 */

const fs = require('fs');
const path = require('path');

const OUTPUT_PATH =
  process.env.IH_BUOY_OUTPUT_PATH ||
  path.join(__dirname, '../public/data/ih-buoys.json');

/**
 * Estação Fugro: Nazaré Costeira (idEst 2, CSA88/2, WMO 6200199). Já não faz
 * falhar (ver intro — `getDatawellData` não serve a família Fugro, provado em
 * 2026-09-02: séries vazias em 48 h com as estações vivas na OGC keyless).
 * Fica como AVISO para detectar uma eventual cobertura futura.
 */
const FUGRO_2_KEY = '2';
const FUGRO_2_FAMILY = 'fugro';

/**
 * Boias Datawell da costa continental + Madeira — o contrato real da camada.
 * FALHA só se NENHUMA estiver fresca; cada uma em falta é AVISO.
 */
const DATAWELL_FAMILY = 'datawell';
const DATAWELL_COASTAL_BUOYS = [
  { key: '4', name: 'Leixões (CSA92/D)' },
  { key: '19', name: 'Sines (CSA83/1D)' },
  { key: '20', name: 'Faro (CSA82/D)' },
  { key: '33', name: 'Caniçal (CSA94)' },
];

/**
 * O fetch marcou este run como outage a montante (todos os pedidos com erro
 * transitório)? Exige os DOIS marcadores — o estado e o bloco de diagnóstico.
 * @param {object | null | undefined} data
 */
function isUpstreamOutage(data) {
  return (
    data?.waveFetchStatus === 'upstream-outage' &&
    data?.upstreamOutage != null &&
    typeof data.upstreamOutage === 'object'
  );
}

/**
 * O fetch marcou este run como key rejeitada (HTTP 401/403)? Exige os DOIS
 * marcadores — o estado 'auth' e o apiKeyStatus 'unauthorized'.
 * @param {object | null | undefined} data
 */
function isIhAuthRejected(data) {
  return data?.waveFetchStatus === 'auth' && data?.apiKeyStatus === 'unauthorized';
}

function hoursSince(iso, nowMs) {
  if (typeof iso !== 'string') return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? (nowMs - t) / 3_600_000 : null;
}

/**
 * Pure: verifica a camada de boias IH num payload de ih-buoys.json.
 * @param {object | null | undefined} data
 * @returns {{ ok: boolean, problems: string[], warnings: string[],
 *            fugro2: object | null, datawell: Array<{ key: string, name: string,
 *              ok: boolean, reason?: string, station?: object }>,
 *            freshDatawell: Array<{ key: string, name: string }> }}
 */
function verifyIhBuoyLayer(data, nowMs = Date.now()) {
  const problems = [];
  const warnings = [];

  // Regra 4 — outage a montante classificado pelo fetch: aviso, nunca falha.
  if (isUpstreamOutage(data)) {
    const o = data.upstreamOutage;
    const codes = [
      ...new Set((o.failures ?? []).map((f) => (f.status != null ? `HTTP ${f.status}` : String(f.error ?? '?')))),
    ].join(', ');
    const sinceH = hoursSince(o.since, nowMs);
    const newestH = hoursSince(o.newestKeptReadingAt, nowMs);
    warnings.push(
      `IH em baixo a montante (${o.scope === 'stations' ? 'listagem OGC' : 'getDatawellData'}: ` +
        `${codes || 'erro transitório'}) desde ${o.since ?? '?'}` +
        `${sinceH != null ? ` (~${sinceH.toFixed(1)} h)` : ''} — ` +
        (Number(o.keptReadings) > 0
          ? `${o.keptReadings} leituras anteriores mantidas, a mais recente de ${o.newestKeptReadingAt}` +
            `${newestH != null ? ` (~${newestH.toFixed(1)} h)` : ''}: NÃO frescas (o observedWave só anexa ≤ 3 h).`
          : 'sem leituras anteriores ≤ 24 h (hasWaveData=false).') +
        ' O job continua; fallback WMO/Copernicus.',
    );
    const datawell = DATAWELL_COASTAL_BUOYS.map(({ key, name }) => ({
      key,
      name,
      ok: false,
      reason: 'upstream-outage',
      station: data?.stations?.[key] ?? null,
    }));
    return {
      ok: true,
      outage: true,
      authRejected: false,
      problems,
      warnings,
      fugro2: data?.stations?.[FUGRO_2_KEY] ?? null,
      datawell,
      freshDatawell: [],
    };
  }

  // Regra 5 — key rejeitada (401/403) classificada pelo fetch: aviso, nunca
  // falha — o alerta accionável já saiu no fetch e o pipeline segue degradado.
  if (isIhAuthRejected(data)) {
    const status = data.authError?.status ?? '401/403';
    const at = data.authError?.at ? ` em ${data.authError.at}` : '';
    warnings.push(
      `IH_API_KEY rejeitada (HTTP ${status})${at} — a camada observedWave IH está em modo degradado ` +
        '(sem leituras das boias IH; o pipeline segue com fallback WMO/Copernicus). ' +
        'Renova a key: docs/IH_API_KEY.md.',
    );
    const datawell = DATAWELL_COASTAL_BUOYS.map(({ key, name }) => ({
      key,
      name,
      ok: false,
      reason: 'auth-rejected',
      station: data?.stations?.[key] ?? null,
    }));
    return {
      ok: true,
      outage: false,
      authRejected: true,
      problems,
      warnings,
      fugro2: data?.stations?.[FUGRO_2_KEY] ?? null,
      datawell,
      freshDatawell: [],
    };
  }

  if (data?.hasWaveData !== true) {
    problems.push(
      `hasWaveData=${String(data?.hasWaveData)} — a key não produziu séries de onda (esperado true). ` +
        'Diagnóstico: fetch-ih-buoys.js com IH_API_KEY e a API a devolver leituras.',
    );
  }

  // Sinais só fazem sentido com a key activa (sem key não há séries para exigir);
  // com key, um payload sem `stations` conta como "nenhuma boia fresca" (falha).
  if (data?.hasWaveData === true) {
    const stMap = data.stations ?? {};
    const freshDatawell = [];

    // Família Fugro — AVISO, nunca falha (getDatawellData não a serve; 2026-09-02).
    const fugro2 = stMap[FUGRO_2_KEY] ?? null;
    if (!fugro2) {
      warnings.push(
        `AVISO Fugro: estação ${FUGRO_2_KEY} (Nazaré Costeira) não está catalogada. ` +
          'getDatawellData não serve a família Fugro (provado 2026-09-02: séries vazias ' +
          'em 48 h com as estações vivas na OGC keyless) — se passar a servir, este aviso ' +
          'some e a camada volta a cobrir a Costa de Prata.',
      );
    } else {
      if (fugro2.family !== FUGRO_2_FAMILY) {
        warnings.push(
          `AVISO Fugro: estação ${FUGRO_2_KEY} tem family '${fugro2.family}' (esperado '${FUGRO_2_FAMILY}').`,
        );
      }
      const latest = fugro2.latest;
      if (!latest || typeof latest !== 'object' || !Number.isFinite(Number(latest.hm0))) {
        warnings.push(
          `AVISO Fugro: boia ${FUGRO_2_KEY} (${fugro2.name ?? '?'}, ${fugro2.area ?? '?'}) sem leitura ` +
            '(latest) — esperado: getDatawellData não devolve séries da família Fugro ' +
            '(2026-09-02, estações 2/1010/1011 vivas na OGC keyless mas com série vazia em 48 h). ' +
            'A Costa de Prata fica sem observedWave de origem IH; a fallback WMO ES cobre ' +
            'os spots do NW dentro do alcance — ver docs/IH_API_KEY.md.',
        );
      }
    }

    // Boias Datawell costeiras: ≥ 1 fresca obrigatória; cada uma em falta é aviso.
    for (const { key, name } of DATAWELL_COASTAL_BUOYS) {
      const st = stMap[key] ?? null;
      if (!st) {
        warnings.push(
          `AVISO Datawell: boia ${name} (estação ${key}) não está catalogada em ih-buoys.json.`,
        );
        continue;
      }
      if (st.family !== DATAWELL_FAMILY) {
        warnings.push(
          `AVISO Datawell: estação ${key} (${name}) tem family '${st.family}' (esperado '${DATAWELL_FAMILY}').`,
        );
        continue;
      }
      const latest = st.latest;
      const okLatest = latest && typeof latest === 'object' && Number.isFinite(Number(latest.hm0));
      if (!okLatest) {
        warnings.push(
          `AVISO Datawell: boia ${name} (estação ${key}) sem leitura fresca (latest).`,
        );
      } else {
        freshDatawell.push({ key, name });
      }
    }

    if (freshDatawell.length === 0) {
      problems.push(
        'Nenhuma boia Datawell costeira (Leixões 4, Sines 19, Faro 20, Caniçal 33) tem leitura ' +
          'fresca (latest) com a key activa — a camada observedWave não está a funcionar.',
      );
    }
  }

  const datawell = DATAWELL_COASTAL_BUOYS.map(({ key, name }) => {
    const st = data?.stations?.[key] ?? null;
    const okLatest =
      st && st.latest && typeof st.latest === 'object' && Number.isFinite(Number(st.latest.hm0));
    return { key, name, ok: Boolean(okLatest), reason: okLatest ? undefined : 'no-latest', station: st };
  });

  return {
    ok: problems.length === 0,
    outage: false,
    authRejected: false,
    problems,
    warnings,
    fugro2: data?.stations?.[FUGRO_2_KEY] ?? null,
    datawell,
    freshDatawell:
      data?.hasWaveData === true
        ? datawell.filter((d) => d.ok).map(({ key, name }) => ({ key, name }))
        : [],
  };
}

function main() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
  } catch (err) {
    console.error(`::error::ih-buoys.json ilegível: ${err.message}`);
    process.exit(1);
  }

  const { ok, outage, authRejected, problems, warnings, fugro2, freshDatawell } = verifyIhBuoyLayer(data);
  if (!ok) {
    for (const p of problems) console.error(`::error::${p}`);
    if (data?.waveFetchStatus) {
      console.error(`   waveFetchStatus: ${data.waveFetchStatus}`);
    }
    process.exit(1);
  }

  for (const w of warnings) console.warn(`::warning::${w}`);
  if (outage) {
    console.log('⚠️ IH buoy layer em outage a montante — verificação em modo aviso (exit 0).');
    return;
  }
  if (authRejected) {
    console.log('⚠️ IH_API_KEY rejeitada — camada observedWave degradada, verificação em modo aviso (exit 0).');
    return;
  }

  const freshLine =
    freshDatawell.length > 0
      ? ` · Datawell frescas: ${freshDatawell.map((d) => d.name).join(' / ')}`
      : ' · nenhuma Datawell fresca';
  const fugroLatest = fugro2?.latest;
  const fugroLine =
    fugroLatest && Number.isFinite(Number(fugroLatest.hm0))
      ? ` · Fugro 2 (${fugro2.name}, ${fugro2.area}) fresca: hm0 ${fugroLatest.hm0} m @ ${fugroLatest.date ?? '?'}`
      : ' · Fugro 2 sem leitura (esperado — família não servida por getDatawellData)';
  console.log(`✅ IH buoy layer OK — hasWaveData: true${freshLine}${fugroLine}`);
}

// Só corre como CLI; nos testes importa-se a função pura verifyIhBuoyLayer.
if (require.main === module) {
  main();
}

module.exports = {
  verifyIhBuoyLayer,
  isUpstreamOutage,
  isIhAuthRejected,
  FUGRO_2_KEY,
  FUGRO_2_FAMILY,
  DATAWELL_FAMILY,
  DATAWELL_COASTAL_BUOYS,
  main,
};
