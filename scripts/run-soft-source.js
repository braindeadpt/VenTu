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
 * Ficheiros válidos ficam como estão: uma fonte pode falhar de propósito
 * depois de gravar o seu próprio estado de falha.
 * @returns {string[]} caminhos repostos ou apagados
 */
function restoreBrokenJson(cwd) {
  const dirs = DATA_DIRS.filter((d) => fs.existsSync(path.join(cwd, d)));
  if (dirs.length === 0) return [];
  const fixed = [];
  for (const rel of gitLines(cwd, ['diff', '--name-only', '--relative', '-z', '--', ...dirs])) {
    if (!rel.endsWith('.json') || isReadableJson(path.join(cwd, rel))) continue;
    execFileSync('git', ['checkout', '--', rel], { cwd });
    fixed.push(rel);
  }
  for (const rel of gitLines(cwd, ['ls-files', '--others', '-z', '--', ...dirs])) {
    const orphanTmp = /\.tmp(\b|$)/.test(path.basename(rel));
    if (!orphanTmp && (!rel.endsWith('.json') || isReadableJson(path.join(cwd, rel)))) continue;
    fs.rmSync(path.join(cwd, rel), { force: true });
    fixed.push(rel);
  }
  return fixed;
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
  if (timeoutS < 5) {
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
    restored = restoreBrokenJson(cwd);
    if (restored.length > 0) restoreNote = ` Repostos: ${restored.join(', ')}.`;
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
