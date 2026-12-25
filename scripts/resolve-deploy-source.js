#!/usr/bin/env node
'use strict';

/**
 * Resolve what the Deploy workflow should publish (opção B — separar código de
 * dados).
 *
 * Runs in the build job BEFORE any build step. It answers one question: which
 * commit's CODE should ship, and which commit's DATA should be laid over it?
 *
 * The decision itself lives in scripts/lib/deploySource.js (pure, unit-tested).
 * This script does the I/O the pure module cannot:
 *   - reads main's SHA from the checkout;
 *   - asks the GitHub API for the recent CI runs on main (re-fetched when a
 *     snapshot yields no green — the runs index is eventually consistent);
 *   - validates the candidate (event ≠ pull_request, SHA is an ancestor of
 *     main) — a green PR run says nothing about main;
 *   - measures the lag (commits and hours) between the green base and main;
 *   - writes the verdict to $GITHUB_OUTPUT and a human summary to
 *     $GITHUB_STEP_SUMMARY.
 *
 * It does NOT move git refs. The workflow does the two safe checkouts with the
 * SHAs emitted here (`git checkout --detach <green>` + `git checkout <main> --
 * public/data`). Never `checkout -f -B main` — on 2026-09-22 that moved the
 * shared main reference and detonated every other worktree.
 *
 * Prova de verde: primeiro o histórico de runs; se não der um verde dentro da
 * janela, o estado `ventu/ci-verde` que o CI grava no commit (não se perde
 * quando o histórico é limpo). Sem nenhum dos dois, lança o CI uma vez e salta
 * este deploy (decideCiKick).
 *
 * Failure policy: if there is no acceptable green run in the window (or the
 * API is unreachable) after the fetch retries, and the CI on main's tip is
 * red, the script fails LOUDLY (exit 1). Option B must never publish on a guess — a red-CI window that
 * outlasts the window is an incident, not a reason to ship unknown code.
 *
 * What is overlaid and why only public/data: the site is a static export and
 * the SSG reads public/data at BUILD time (scores baked into the served HTML,
 * OG images, SEO). So fresh data must be in place before `next build`, not
 * copied onto a finished site. data-state/ is deliberately NOT overlaid: the
 * static build and scripts/validate-data-files.js never read it (it is
 * pipeline scratch — archives the bots also commit), so carrying it over would
 * only risk incoherence. Confirmed by grep: no reference under src/, and
 * validate-data-files.js walks public/data only.
 *
 * Manual `workflow_dispatch` stays ungated (human decision): code = the chosen
 * commit. The data overlay still applies — live data only exists on ventu-data.
 *
 * Deploy sem mudanças (scripts/lib/deploySource.js — decideDeploySkip): depois
 * de decidir código/dados, calcula a impressão digital (árvore do código verde
 * + árvore public/data dos dados + blob do deploy.yml) e compara com
 * https://ventu.surf/deploy-source.json. Igual (e manifesto com < 6 h) ⇒
 * output skip=true e o workflow salta o build e o deploy. workflow_dispatch
 * nunca salta. `--write-manifest <ficheiro>` escreve o manifesto (o passo do
 * build põe-no em out/deploy-source.json).
 *
 * Usage (in CI):
 *   GH_TOKEN=... GITHUB_EVENT_NAME=workflow_run node scripts/resolve-deploy-source.js
 * Local dry check (no writes to GITHUB_OUTPUT/S):
 *   GITHUB_EVENT_NAME=workflow_dispatch node scripts/resolve-deploy-source.js
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const {
  DEPLOY_SOURCE_LIVE_URL_DEFAULT,
  DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT,
  computeDeployFingerprint,
  decideDeploySkip,
  formatDeploySourceManifest,
  GREEN_RUN_MAX_AGE_DAYS_DEFAULT,
  GREEN_RUN_RETRY_ATTEMPTS_DEFAULT,
  GREEN_RUN_RETRY_DELAY_MS_DEFAULT,
  LAG_WARN_COMMITS_DEFAULT,
  LAG_WARN_HOURS_DEFAULT,
  GREEN_STATUS_CONTEXT,
  greenRunsFromStatuses,
  decideCiKick,
  pickGreenRun,
  pickGreenRunWithRetries,
  evaluateDeploySource,
  formatDeploySummary,
} = require('./lib/deploySource');

const REPO = process.env.GITHUB_REPOSITORY || 'braindeadpt/VenTu';
const CI_WORKFLOW_FILE = process.env.VENTU_CI_WORKFLOW_FILE || 'ci.yml';
const EVENT = process.env.GITHUB_EVENT_NAME || 'workflow_dispatch';
const DRY_RUN = process.env.VENTU_DRY_RUN === '1' || process.env.VENTU_DRY_RUN === 'true';

const maxAgeDays = Number(process.env.VENTU_GREEN_RUN_MAX_AGE_DAYS) || GREEN_RUN_MAX_AGE_DAYS_DEFAULT;
const retryAttempts =
  Number(process.env.VENTU_GREEN_RUN_RETRY_ATTEMPTS) || GREEN_RUN_RETRY_ATTEMPTS_DEFAULT;
const retryDelayMs =
  Number(process.env.VENTU_GREEN_RUN_RETRY_DELAY_MS) || GREEN_RUN_RETRY_DELAY_MS_DEFAULT;
const lagWarnCommits = Number(process.env.VENTU_LAG_WARN_COMMITS) || LAG_WARN_COMMITS_DEFAULT;
const lagWarnHours = Number(process.env.VENTU_LAG_WARN_HOURS) || LAG_WARN_HOURS_DEFAULT;

const short = (sha) => (sha ? String(sha).slice(0, 9) : '—');

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf-8' }).trim();
}

function gitTry(...args) {
  try {
    return git(...args);
  } catch {
    return null;
  }
}

function ghApi(path, jq) {
  try {
    const out = execFileSync(
      'gh',
      ['api', path, '--jq', jq],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();
    return out;
  } catch (e) {
    console.error(`⚠️ gh api falhou (${path}): ${e.message || e}`);
    return null;
  }
}

function writeOutputs(pairs) {
  const out = process.env.GITHUB_OUTPUT;
  if (!out) {
    console.log('ℹ️ GITHUB_OUTPUT ausente — outputs:');
    for (const [k, v] of Object.entries(pairs)) console.log(`   ${k}=${v}`);
    return;
  }
  let buf = '';
  for (const [k, v] of Object.entries(pairs)) buf += `${k}=${v}\n`;
  fs.appendFileSync(out, buf);
}

function writeSummary(md) {
  const out = process.env.GITHUB_STEP_SUMMARY;
  if (!out) return;
  fs.appendFileSync(out, `${md}\n`);
}

/** Recent completed CI runs on main, normalized to the shape deploySource uses. */
function fetchCiRuns() {
  const jq =
    '[.workflow_runs[] | {conclusion, event, head_sha, created_at, html_url, run_number}]';
  const raw = ghApi(
    `repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?branch=main&status=success&per_page=50`,
    jq,
  );
  if (!raw) return null;
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : null;
  } catch (e) {
    console.error(`⚠️ resposta do API não é JSON: ${e.message}`);
    return null;
  }
}

/** Verdes gravados pelo CI nos últimos 100 commits da main. */
function fetchGreenStatuses() {
  const [owner, name] = REPO.split('/');
  try {
    const raw = execFileSync(
      'gh',
      [
        'api', 'graphql',
        '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `context=${GREEN_STATUS_CONTEXT}`,
        '-f', `query=query($owner:String!,$name:String!,$context:String!){repository(owner:$owner,name:$name){ref(qualifiedName:"refs/heads/main"){target{... on Commit{history(first:100){nodes{oid status{context(name:$context){state createdAt targetUrl}}}}}}}}}`,
      ],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return greenRunsFromStatuses(JSON.parse(raw).data.repository.ref.target.history.nodes);
  } catch (e) {
    console.error(`⚠️ estados ${GREEN_STATUS_CONTEXT} indisponíveis: ${e.message || e}`);
    return [];
  }
}

/** Runs do CI para um commit da main, ou null se a API falhar. */
function fetchTipRuns(sha) {
  const raw = ghApi(
    `repos/${REPO}/actions/workflows/${CI_WORKFLOW_FILE}/runs?branch=main&head_sha=${sha}&per_page=20`,
    '[.workflow_runs[] | {status, conclusion, event, created_at}]',
  );
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Só lança o CI dentro do Actions: uma verificação local nunca o faz.
 * @returns {string|null} o que aconteceu, ou null se o lançamento falhou
 */
function dispatchCi() {
  if (process.env.GITHUB_ACTIONS !== 'true' || DRY_RUN) return 'seria lançado o CI (simulação)';
  try {
    execFileSync('gh', ['workflow', 'run', CI_WORKFLOW_FILE, '--repo', REPO, '--ref', 'main'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return 'CI lançado';
  } catch (e) {
    console.error(`⚠️ não foi possível lançar o CI: ${e.message || e}`);
    return null;
  }
}

/** Hours since the green commit landed (the age of the code base). */
function greenCommitAgeHours(greenSha, nowMs) {
  const iso = gitTry('show', '-s', '--format=%cI', greenSha);
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (nowMs - t) / 3600000);
}

/** Impressão digital do que este deploy publicaria (null se o git falhar). */
function fingerprintFor(res, mainSha) {
  if (!res.codeSha || !res.dataSha) return null;
  return computeDeployFingerprint({
    codeTree: gitTry('rev-parse', `${res.codeSha}^{tree}`),
    dataTree: gitTry('rev-parse', `${res.dataSha}:public/data`),
    workflowBlob: gitTry('rev-parse', `${mainSha}:.github/workflows/deploy.yml`),
  });
}

async function fetchLiveManifest() {
  const url = process.env.VENTU_DEPLOY_SOURCE_URL || DEPLOY_SOURCE_LIVE_URL_DEFAULT;
  try {
    const r = await fetch(`${url}?t=${Date.now()}`, {
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      console.log(`ℹ️ manifesto do live: HTTP ${r.status}`);
      return null;
    }
    return await r.json();
  } catch (e) {
    console.log(`ℹ️ manifesto do live indisponível: ${e.message || e}`);
    return null;
  }
}

async function skipDecision(res, mainSha, nowMs) {
  const fingerprint = fingerprintFor(res, mainSha);
  if (res.status !== 'ok' && res.status !== 'manual') return { fingerprint, skip: false, reason: '' };
  const liveManifest = EVENT === 'workflow_run' ? await fetchLiveManifest() : null;
  const maxAgeHours = Number(process.env.VENTU_DEPLOY_SKIP_MAX_AGE_HOURS) || DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT;
  const d = decideDeploySkip({
    mode: EVENT === 'workflow_run' ? 'workflow_run' : 'workflow_dispatch',
    status: res.status,
    fingerprint,
    liveManifest,
    nowMs,
    maxAgeHours,
  });
  return { fingerprint, ...d };
}

/**
 * Contexto do run que DISPAROU este deploy, lido do payload do evento
 * (workflow_run). É a fonte honesta do gatilho: em workflow_run, o SHA que o
 * Actions mostra no run é a ponta da main no momento do gatilho, não o run que
 * disparou — um deploy skipped (CI cancelado, por exemplo) aparecia etiquetado
 * com o commit de outro run e parecia um deploy daquele código.
 */
function readTrigger() {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path) return null;
  try {
    const payload = JSON.parse(fs.readFileSync(path, 'utf-8'));
    const wr = payload && payload.workflow_run;
    if (!wr || typeof wr !== 'object') return null;
    return {
      workflow: wr.name || null,
      runNumber: wr.run_number ?? null,
      runId: wr.id ?? null,
      conclusion: wr.conclusion || null,
      event: wr.event || null,
      headSha: wr.head_sha || null,
      url: wr.html_url || null,
    };
  } catch (e) {
    console.error(`⚠️ event payload ilegível: ${e.message || e}`);
    return null;
  }
}

function finish(res, greenRun, sk = { fingerprint: null, skip: false, reason: '' }, trigger = null, actionsSha = null) {
  let md = formatDeploySummary(res, { greenRun, dryRun: DRY_RUN, trigger, actionsSha });
  if (sk.reason) {
    md += `\n\n- **impressão digital:** \`${sk.fingerprint ? sk.fingerprint.slice(0, 12) : '—'}\` · **salto:** ${sk.skip ? 'sim' : 'não'} — ${sk.reason}`;
  }
  writeSummary(md);

  // needs_checkout: sempre que há sobreposição de dados, incluindo no dispatch
  // manual (aí o code_sha é o próprio commit escolhido).
  writeOutputs({
    mode: res.status,
    code_sha: res.codeSha || '',
    data_sha: res.dataSha || '',
    needs_checkout: res.status === 'ok' || res.overlayPaths.length > 0 ? 'true' : 'false',
    warn: res.warn ? 'true' : 'false',
    fingerprint: sk.fingerprint || '',
    skip: sk.skip ? 'true' : 'false',
    stale_data_only_days:
      res.staleDataOnly && res.staleAgeDays !== null ? res.staleAgeDays.toFixed(1) : '',
  });

  console.log(md);

  if (res.warn && res.warnReason) {
    console.log(`::warning::Deploy: ${res.warnReason}`);
  }

  if (sk.skip) {
    console.log(`::notice::Deploy saltado — ${sk.reason}`);
  }

  if (res.status === 'fail') {
    console.log(`::error::Deploy recusado — ${res.reason}`);
    process.exit(1);
  }
  process.exit(0);
}

function writeManifest(file) {
  const fingerprint = process.env.DEPLOY_FINGERPRINT;
  const codeSha = process.env.CODE_SHA || gitTry('rev-parse', 'HEAD');
  const dataSha = process.env.DATA_SHA || codeSha;
  if (!fingerprint) {
    console.log('::warning::DEPLOY_FINGERPRINT vazio — deploy-source.json não escrito (o próximo deploy publica sempre)');
    return;
  }
  const staleRaw = process.env.STALE_DATA_ONLY_DAYS;
  const staleDays = staleRaw != null && staleRaw !== '' ? Number(staleRaw) : null;
  fs.mkdirSync(require('path').dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    formatDeploySourceManifest({
      fingerprint,
      codeSha,
      dataSha,
      staleDataOnlyDays: Number.isFinite(staleDays) ? staleDays : null,
    }),
  );
  console.log(`deploy-source.json → ${file} (${fingerprint.slice(0, 12)})`);
}

async function main() {
  const wm = process.argv.indexOf('--write-manifest');
  if (wm !== -1) {
    writeManifest(process.argv[wm + 1] || 'out/deploy-source.json');
    return;
  }
  const nowMs = Date.now();
  const trigger = EVENT === 'workflow_run' ? readTrigger() : null;
  // GITHUB_SHA é a etiqueta que o Actions dá a este run: num workflow_run é a
  // ponta da main NO GATILHO — distinta tanto do head_sha do run que disparou
  // como do mainSha abaixo (a ponta da main NO CHECKOUT, que pode ter avançado
  // enquanto o deploy esperava na fila `pages`).
  const actionsSha = process.env.GITHUB_SHA || null;
  const mainSha = gitTry('rev-parse', 'HEAD');
  if (!mainSha) {
    console.log('::error::não foi possível resolver o HEAD do checkout');
    process.exit(1);
  }

  // Os dados vivem na branch órfão ventu-data (nunca na main) — o overlay do
  // deploy sai da ponta dela. Sem ela o deploy é recusado (evaluateDeploySource):
  // o public/data da main está congelado.
  const dataBranchSha = gitTry('rev-parse', '--verify', '--quiet', 'origin/ventu-data') || null;

  if (EVENT !== 'workflow_run') {
    const res = evaluateDeploySource({
      mode: 'workflow_dispatch',
      mainSha,
      dataSha: dataBranchSha,
      lagWarnCommits,
      lagWarnHours,
    });
    finish(res, null, await skipDecision(res, mainSha, nowMs), trigger, actionsSha);
    return;
  }

  // A página de runs vem de um índice eventualmente consistente — um snapshot
  // sem verdes não prova CI vermelho. Re-tenta antes de recusar o deploy.
  // ignoreMaxAge: precisa de ver verdes para lá da janela — a aceitação de
  // um verde velho (diff só de dados) é decidida abaixo, não aqui.
  const picked = pickGreenRunWithRetries(fetchCiRuns, {
    nowMs,
    ignoreMaxAge: true,
    attempts: retryAttempts,
    delayMs: retryDelayMs,
    onRetry: ({ attempt, attempts, runs: page }) =>
      console.log(
        `⚠️ sem run verde na tentativa ${attempt}/${attempts} ` +
          `(${page ? page.length : 'indisponível'} runs analisados) — ` +
          `retry em ${Math.round(retryDelayMs / 1000)} s`,
      ),
  });

  const { runs, attemptsUsed } = picked;
  let { greenRun } = picked;
  if (!pickGreenRun([greenRun], { nowMs, maxAgeDays })) {
    // Histórico sem verde dentro da janela: usa a prova gravada nos commits.
    greenRun = pickGreenRun([greenRun, ...fetchGreenStatuses()], { nowMs, ignoreMaxAge: true });
  }

  let greenIsAncestor = false;
  let lagCommits = null;
  let lagHours = null;

  if (greenRun) {
    greenIsAncestor = gitTry('merge-base', '--is-ancestor', greenRun.head_sha, mainSha) !== null;
    if (greenIsAncestor) {
      const count = gitTry('rev-list', '--count', `${greenRun.head_sha}..${mainSha}`);
      lagCommits = count === null ? null : Number(count);
      if (!Number.isFinite(lagCommits)) lagCommits = null;
      // No drift → lag 0 (don't report the age of a commit that IS main).
      lagHours = lagCommits === 0 ? 0 : greenCommitAgeHours(greenRun.head_sha, nowMs);
    }
  }

  // Verde fora da janela: só é aceite quando TODOS os ficheiros entre o SHA
  // verde e main vivem em public/data/ — se o git falhar, recusa (fail-safe).
  let greenAgeDays = null;
  let staleGreenDataOnly = false;
  let staleNonDataPath = null;
  if (greenRun && greenIsAncestor) {
    const createdMs = new Date(greenRun.created_at).getTime();
    if (Number.isFinite(createdMs)) greenAgeDays = (nowMs - createdMs) / 86400000;
    if (greenAgeDays !== null && greenAgeDays > maxAgeDays) {
      const diff = gitTry('diff', '--name-only', `${greenRun.head_sha}..${mainSha}`);
      if (diff !== null) {
        const files = diff.split('\n').map((l) => l.trim()).filter(Boolean);
        staleGreenDataOnly = files.every((f) => f.startsWith('public/data/'));
        staleNonDataPath = files.find((f) => !f.startsWith('public/data/')) ?? null;
      }
    }
  }

  const res = evaluateDeploySource({
    mode: 'workflow_run',
    mainSha,
    dataSha: dataBranchSha,
    greenRun,
    greenIsAncestor,
    lagCommits,
    lagHours,
    lagWarnCommits,
    lagWarnHours,
    greenAgeDays,
    staleGreenDataOnly,
    staleNonDataPath,
    maxAgeDays,
  });
  res.dataSha = dataBranchSha;

  console.log(
    `CI runs analisados: ${runs ? runs.length : 'indisponível'} (tentativa ${attemptsUsed}/${retryAttempts}) · verde escolhido: ${short(
      greenRun && greenRun.head_sha,
    )} (${greenRun ? greenRun.created_at : '—'}) · main: ${short(mainSha)}`,
  );

  if (res.status === 'fail' && dataBranchSha) {
    const kick = decideCiKick(fetchTipRuns(mainSha), nowMs);
    const launched = kick.action === 'dispatch' ? dispatchCi() : null;
    if (kick.action === 'wait' || launched) {
      const reason = `${res.reason} — ${kick.reason}${launched ? `; ${launched}` : ''}`;
      console.log(`::warning::Deploy adiado — ${reason}`);
      finish({ ...res, status: 'waiting', reason }, greenRun, { fingerprint: null, skip: true, reason: kick.reason }, trigger, actionsSha);
      return;
    }
    const notLaunched = kick.action === 'dispatch' ? '; não foi possível lançar o CI' : '';
    res.reason += ` (${kick.reason}${notLaunched})`;
  }

  finish(res, greenRun, await skipDecision(res, mainSha, nowMs), trigger, actionsSha);
}

main().catch((e) => {
  console.log(`::error::resolve-deploy-source falhou: ${e.message || e}`);
  process.exit(1);
});
