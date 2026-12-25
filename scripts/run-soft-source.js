/**
 * Corre uma fonte de dados secundária sem nunca parar o pipeline.
 *
 * Porquê: entre 15 e 22 dez 2026 o Instituto Hidrográfico recusou a chave das
 * boias e esse único passo deitou abaixo 186 runs do update-data — previsão
 * incluída. Cada fonte tratava as suas falhas à sua maneira e cada caso novo
 * pedia um PR próprio. Aqui a regra é uma só, para todas:
 *
 *   1. tempo limite por fonte (um socket pendurado não come o job);
 *   2. orçamento comum: VENTU_SOURCES_DEADLINE (epoch em segundos) — passado
 *      esse instante as fontes que faltam são saltadas, para sobrar tempo ao
 *      Open-Meteo;
 *   3. ao falhar, os JSON que ficaram ilegíveis voltam à última versão boa (a
 *      do índice git, hidratada da ventu-data) — senão o validate-data
 *      bloqueava a publicação por causa de um ficheiro cortado a meio;
 *   4. sai sempre 0, com ::warning:: e uma linha no resumo do run.
 *
 * Só para fontes secundárias. Open-Meteo, validação e push continuam a falhar
 * a run. O teste softSource.test.js recusa fontes fora deste padrão.
 *
 * Uso: node scripts/run-soft-source.js <segundos> <script.js> [args…]
 */

const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const DATA_DIRS = ['public/data', 'data-state'];

/** Com menos do que isto no orçamento, arrancar a fonte só servia para a cortar. */
const MIN_RUN_S = 5;

/** Segundos a dar à fonte: o limite dela ou o que resta do orçamento comum. */
function effectiveTimeout(limitS, deadlineS, nowS) {
  if (!Number.isFinite(deadlineS) || deadlineS <= 0) return limitS;
  return Math.min(limitS, Math.floor(deadlineS - nowS));
}

function gitLines(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

function isReadableJson(file) {
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Repõe os JSON ilegíveis e apaga os que a fonte criou e deixou a meio.
 * Ficheiros válidos ficam como estão. O diff é contra o índice e inclui o que
 * as fontes anteriores desta run já refrescaram: repor tudo deitava fora esses
 * dados (e o estado de falha que uma fonte grava de propósito).
 * @returns {{ restored: string[]; failed: string[] }}
 */
function restoreBrokenJson(cwd) {
  const dirs = DATA_DIRS.filter((d) => fs.existsSync(path.join(cwd, d)));
  const restored = [];
  const failed = [];
  if (dirs.length === 0) return { restored, failed };
  // Um ficheiro que não se consegue repor não impede os seguintes.
  const attempt = (rel, fix) => {
    try {
      fix();
      restored.push(rel);
    } catch {
      failed.push(rel);
    }
  };
  for (const rel of gitLines(cwd, ['diff', '--name-only', '--relative', '-z', '--', ...dirs])) {
    if (!rel.endsWith('.json') || isReadableJson(path.join(cwd, rel))) continue;
    attempt(rel, () => execFileSync('git', ['checkout', '--', rel], { cwd, stdio: 'pipe' }));
  }
  for (const rel of gitLines(cwd, ['ls-files', '--others', '-z', '--', ...dirs])) {
    const orphanTmp = /\.tmp(\b|$)/.test(path.basename(rel));
    if (!orphanTmp && (!rel.endsWith('.json') || isReadableJson(path.join(cwd, rel)))) continue;
    attempt(rel, () => fs.rmSync(path.join(cwd, rel), { force: true }));
  }
  return { restored, failed };
}

function report(message) {
  console.warn(`::warning::${message}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ⚠️ ${message}\n`);
  }
}

function runSoftSource({ limitS, script, args = [], cwd = process.cwd(), nowS = Date.now() / 1000 }) {
  const name = path.basename(script).replace(/\.m?js$/, '');
  const timeoutS = effectiveTimeout(limitS, Number(process.env.VENTU_SOURCES_DEADLINE), nowS);
  if (timeoutS < MIN_RUN_S) {
    report(`${name}: saltada — o orçamento de tempo das fontes acabou; ficam os dados anteriores.`);
    return { status: 'skipped', restored: [] };
  }

  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    stdio: 'inherit',
    timeout: timeoutS * 1000,
    killSignal: 'SIGKILL',
  });
  if (res.status === 0) return { status: 'ok', restored: [] };

  const timedOut = res.error?.code === 'ETIMEDOUT';
  const why = timedOut
    ? `sem resposta ao fim de ${timeoutS} s`
    : res.error?.message || `saiu com ${res.status ?? res.signal}`;
  let restored = [];
  let restoreNote = '';
  try {
    const result = restoreBrokenJson(cwd);
    restored = result.restored;
    if (restored.length > 0) restoreNote = ` Repostos: ${restored.join(', ')}.`;
    if (result.failed.length > 0) restoreNote += ` Por repor: ${result.failed.join(', ')}.`;
  } catch (err) {
    restoreNote = ` Não foi possível verificar os ficheiros (${err.message}).`;
  }
  report(`${name}: ${why} — o pipeline continua com os dados anteriores.${restoreNote}`);
  return { status: timedOut ? 'timeout' : 'failed', restored };
}

if (require.main === module) {
  const [limit, script, ...args] = process.argv.slice(2);
  const limitS = Number(limit);
  if (!Number.isInteger(limitS) || limitS <= 0 || !script) {
    // Erro de quem escreveu o workflow, não da fonte: aqui falha mesmo.
    console.error('Uso: node scripts/run-soft-source.js <segundos> <script.js> [args…]');
    process.exit(2);
  }
  runSoftSource({ limitS, script, args });
}

module.exports = { effectiveTimeout, restoreBrokenJson, runSoftSource };
