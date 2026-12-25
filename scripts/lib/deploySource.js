'use strict';

/**
 * Deploy source resolution (workflow deploy.yml — opção B, separar código de
 * dados).
 *
 * The problem this module exists to solve: data workflows run every ~30 min
 * and push to main WITHOUT triggering CI (public/data/** is in paths-ignore),
 * so a deploy triggered by them publishes whatever code main happens to carry
 * — including a red-CI commit. The old gate ("CI vermelho ⇒ sem deploy") only
 * held for the push → CI path, which is now the minority of triggers.
 *
 * Option B separates the two: publish the DATA from main over the CODE of the
 * last commit whose CI run was green. Fresh conditions keep flowing to users
 * even while CI is red; broken code never reaches production.
 *
 * This module is pure (no fs/git/network): it takes already-resolved facts and
 * decides. scripts/resolve-deploy-source.js does the git/gh I/O and feeds it
 * here; scripts/lib/__tests__/deploySource.test.js covers the decisions. That
 * split is deliberate — the workflow cannot be exercised safely in production,
 * so the decision logic must be testable without running it.
 *
 * Two invariants the caller (and the workflow) must respect:
 *   1. The green run must NOT be a pull_request run. A green CI on a PR says
 *      nothing about main.
 *   2. The green SHA must be an ancestor of main. A run from a divergent or
 *      unreachable branch is not a valid base for main's data.
 *
 * See also: OVERLAY_PATHS (what travels over the green code) and the comment
 * on data-state in resolve-deploy-source.js — data-state/ is NOT overlaid
 * because neither the static build nor the data validators read it.
 */

/** Paths taken from main and laid over the green-code tree before the build.
 *  public/data is the product (SSG reads it at build time, so it MUST be in
 *  place before `next build` — copying it onto an already-built site would
 *  leave the served HTML/OG/SEO with the green commit's scores). */
const OVERLAY_PATHS = Object.freeze(['public/data']);

/** A green CI run older than this is not a credible base for production. */
const GREEN_RUN_MAX_AGE_DAYS_DEFAULT = 7;

/** Warn (not fail) once the green code lags main by more than these. Both are
 *  independent tripwires: a fast-cadence pipeline moves many commits in a few
 *  hours, and a quiet week moves few but ages a lot. */
const LAG_WARN_COMMITS_DEFAULT = 25;
const LAG_WARN_HOURS_DEFAULT = 48;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Is this CI run a usable base for production?
 *
 * @param {object|null|undefined} run a workflow run
 *   `{ conclusion, event, head_sha, created_at, html_url, run_number }`
 * @param {{ nowMs?: number; maxAgeDays?: number }} [opts]
 * @returns {boolean}
 */
function isAcceptableGreenRun(run, opts = {}) {
  if (!run || typeof run !== 'object') return false;
  if (run.conclusion !== 'success') return false;
  if (run.event === 'pull_request') return false;
  if (typeof run.head_sha !== 'string' || run.head_sha.length === 0) return false;
  const nowMs = opts.nowMs ?? Date.now();
  const maxAgeDays = opts.maxAgeDays ?? GREEN_RUN_MAX_AGE_DAYS_DEFAULT;
  const createdMs = new Date(run.created_at).getTime();
  if (!Number.isFinite(createdMs)) return false;
  // ignoreMaxAge: a procura de verdes tem de alcançar além da janela — a
  // decisão de aceitar um verde velho (diff só de dados) é do evaluator.
  if (opts.ignoreMaxAge) return true;
  return nowMs - createdMs <= maxAgeDays * DAY_MS;
}

/**
 * Newest acceptable green run, or null. `runs` may be in any order.
 *
 * @param {Array<object>} runs
 * @param {{ nowMs?: number; maxAgeDays?: number }} [opts]
 * @returns {object|null}
 */
function pickGreenRun(runs, opts = {}) {
  const acceptable = (Array.isArray(runs) ? runs : []).filter((r) =>
    isAcceptableGreenRun(r, opts),
  );
  if (acceptable.length === 0) return null;
  acceptable.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  return acceptable[0];
}

/** Retry policy for the CI-runs fetch. The workflow-runs API is served by an
 *  eventually-consistent index — a single snapshot can transiently omit the
 *  newest greens (observed 2026-09-29: the same query refused a deploy at
 *  10:37:31 and found the green 66 s later, on the same main SHA). Retrying
 *  turns that flake into a short delay instead of a skipped deploy; a real
 *  red-CI window still fails loudly after the last attempt. */
const GREEN_RUN_RETRY_ATTEMPTS_DEFAULT = 3;
const GREEN_RUN_RETRY_DELAY_MS_DEFAULT = 20_000;

/** Blocking sleep between retries — injectable so tests stay instant. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Fetch the CI-runs page and pick the newest acceptable green, re-fetching
 * when a snapshot yields none (stale index, or fetch failed → null).
 * `fetchRuns` and `sleep` are injected so the policy is unit-testable
 * without network or real waiting.
 *
 * @param {() => Array<object>|null} fetchRuns
 * @param {{ nowMs?: number; maxAgeDays?: number; attempts?: number; delayMs?: number;
 *   sleep?: (ms: number) => void;
 *   onRetry?: (info: { attempt: number; attempts: number; runs: Array<object>|null }) => void }} [opts]
 * @returns {{ greenRun: object|null; runs: Array<object>|null; attemptsUsed: number }}
 */
function pickGreenRunWithRetries(fetchRuns, opts = {}) {
  const attempts = Math.max(1, opts.attempts ?? GREEN_RUN_RETRY_ATTEMPTS_DEFAULT);
  const delayMs = opts.delayMs ?? GREEN_RUN_RETRY_DELAY_MS_DEFAULT;
  const sleep = opts.sleep ?? sleepSync;
  let runs = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    runs = fetchRuns();
    const greenRun = pickGreenRun(runs, opts);
    if (greenRun) return { greenRun, runs, attemptsUsed: attempt };
    if (attempt < attempts) {
      if (opts.onRetry) opts.onRetry({ attempt, attempts, runs });
      sleep(delayMs);
    }
  }
  return { greenRun: null, runs, attemptsUsed: attempts };
}

// ── Prova de CI verde que sobrevive à limpeza do histórico ──────────────
//
// O histórico de runs não é duradouro: em dezembro de 2026 faltavam ~480 runs
// do CI e o verde mais recente tinha 52 dias, por isso os deploys foram
// recusados com código que já tinha passado. O último job do ci.yml grava um
// estado no próprio commit, que fica enquanto o commit existir.

const GREEN_STATUS_CONTEXT = 'ventu/ci-verde';

/**
 * Commits da main com o estado gravado pelo CI, na forma de um run.
 * @param {Array<{ oid: string; status: { context: { state: string; createdAt: string;
 *   targetUrl?: string|null } | null } | null }>|null|undefined} nodes
 */
function greenRunsFromStatuses(nodes) {
  return (Array.isArray(nodes) ? nodes : [])
    .filter((n) => n?.oid && n.status?.context?.state === 'SUCCESS')
    .map((n) => ({
      conclusion: 'success',
      event: 'push',
      head_sha: n.oid,
      created_at: n.status.context.createdAt,
      html_url: n.status.context.targetUrl || null,
      run_number: null,
    }));
}

/** Um CI vermelho há menos do que isto é um problema de código: não relança. */
const CI_KICK_COOLDOWN_HOURS = 24;

/**
 * O deploy não tem verde aceitável. Falhar já, esperar pelo CI que está a
 * correr, ou lançar o CI uma vez? Sem isto, um verde perdido dava uma run
 * vermelha a cada 30 min até alguém mexer na main.
 *
 * @param {Array<{ status: string; conclusion: string|null; event: string; created_at: string }>|null} tipRuns
 *   runs do CI para a ponta da main (null = API indisponível)
 * @param {number} nowMs
 * @returns {{ action: 'fail'|'wait'|'dispatch'; reason: string }}
 */
function decideCiKick(tipRuns, nowMs) {
  if (!Array.isArray(tipRuns)) return { action: 'fail', reason: 'estado do CI indisponível' };
  const runs = tipRuns.filter((r) => r.event !== 'pull_request');
  if (runs.some((r) => r.status !== 'completed')) {
    return { action: 'wait', reason: 'o CI já está a correr na ponta da main' };
  }
  const recent = runs.filter(
    (r) => nowMs - new Date(r.created_at).getTime() < CI_KICK_COOLDOWN_HOURS * 3600000,
  );
  if (recent.some((r) => r.conclusion !== 'success' && r.conclusion !== 'cancelled')) {
    return { action: 'fail', reason: 'o CI da ponta da main falhou há menos de 24 h' };
  }
  if (recent.some((r) => r.conclusion === 'success')) {
    return { action: 'wait', reason: 'o CI da ponta da main passou agora — o próximo deploy apanha-o' };
  }
  return { action: 'dispatch', reason: 'a ponta da main não tem CI recente' };
}

/**
 * Decide what the deploy publishes and whether it is warned/allowed.
 *
 * @param {{
 *   mode: 'workflow_run' | 'workflow_dispatch';
 *   mainSha: string;
 *   // Ponta da ventu-data (os dados vivos). null = não resolvida ⇒ recusa.
 *   dataSha?: string|null;
 *   greenRun?: object|null;
 *   greenIsAncestor?: boolean;
 *   lagCommits?: number;
 *   lagHours?: number;
 *   greenCommitAt?: string|null;
 *   lagWarnCommits?: number;
 *   lagWarnHours?: number;
 *   // Verde fora da janela: só é aceite quando o caller prova (git diff
 *   // --name-only <verde>..<main>) que TODOS os ficheiros alterados vivem
 *   // em public/data/ — código não testado nunca é publicado.
 *   greenAgeDays?: number;
 *   staleGreenDataOnly?: boolean;
 *   staleNonDataPath?: string|null;
 *   maxAgeDays?: number;
 * }} input
 * @returns {{
 *   status: 'ok' | 'fail' | 'manual';
 *   reason: string;
 *   codeSha: string;
 *   dataSha: string;
 *   overlayPaths: string[];
 *   lagCommits: number|null;
 *   lagHours: number|null;
 *   warn: boolean;
 *   warnReason: string|null;
 * }}
 */
function evaluateDeploySource(input) {
  const {
    mode,
    mainSha,
    dataSha,
    greenRun = null,
    greenIsAncestor = false,
    lagCommits = null,
    lagHours = null,
    lagWarnCommits = LAG_WARN_COMMITS_DEFAULT,
    lagWarnHours = LAG_WARN_HOURS_DEFAULT,
    greenAgeDays = null,
    staleGreenDataOnly = false,
    staleNonDataPath = null,
  } = input;

  // Sem ventu-data não há dados vivos: publicar com os da main punha no ar
  // condições antigas. Vale para os dois modos.
  if (dataSha === null) {
    return {
      status: 'fail',
      reason: 'branch ventu-data não encontrada no checkout — sem dados frescos não se publica',
      codeSha: null,
      dataSha: null,
      overlayPaths: [],
      lagCommits: null,
      lagHours: null,
      warn: false,
      warnReason: null,
      staleDataOnly: false,
      staleAgeDays: null,
    };
  }

  // Dispatch manual = decisão explícita: o CÓDIGO é o commit escolhido, sem
  // portão. Os DADOS vêm sempre da ventu-data — o public/data da main está
  // congelado desde que os bots passaram a escrever nessa branch, e publicá-lo
  // punha no ar condições com um mês (23–24 dez 2026: os 4 dispatches do Dawn
  // Patrol falharam no smoke com dados de 23 nov).
  if (mode === 'workflow_dispatch') {
    const overlay = Boolean(dataSha) && dataSha !== mainSha;
    return {
      status: 'manual',
      reason: `workflow_dispatch — decisão humana explícita, sem portão${
        overlay ? ' + dados da ventu-data' : ''
      }`,
      codeSha: mainSha,
      dataSha: dataSha || mainSha,
      overlayPaths: overlay ? [...OVERLAY_PATHS] : [],
      lagCommits: null,
      lagHours: null,
      warn: false,
      warnReason: null,
    };
  }

  if (!greenRun) {
    return {
      status: 'fail',
      reason:
        'nenhum run verde do CI em main dentro da janela — recusar publicar às escuras',
      codeSha: null,
      dataSha: mainSha,
      overlayPaths: [],
      lagCommits: null,
      lagHours: null,
      warn: false,
      warnReason: null,
    };
  }

  if (!greenIsAncestor) {
    return {
      status: 'fail',
      reason: `SHA verde ${String(greenRun.head_sha).slice(0, 9)} não é antepassado de main — base inválida`,
      codeSha: null,
      dataSha: mainSha,
      overlayPaths: [],
      lagCommits: null,
      lagHours: null,
      warn: false,
      warnReason: null,
      staleDataOnly: false,
      staleAgeDays: null,
    };
  }

  // Janela expirada: o CI não corre em commits só de dados (paths-ignore),
  // por isso um verde velho continua válido quando main só avançou em
  // public/data/. Se o diff sair de public/data/ (ou não puder ser provado),
  // recusa-se — nunca se publica código sem CI.
  const maxAgeDays = input.maxAgeDays ?? GREEN_RUN_MAX_AGE_DAYS_DEFAULT;
  const stale = Number.isFinite(greenAgeDays) && greenAgeDays > maxAgeDays;
  if (stale && !staleGreenDataOnly) {
    return {
      status: 'fail',
      reason:
        `run verde ${String(greenRun.head_sha).slice(0, 9)} fora da janela ` +
        `(${greenAgeDays.toFixed(1)} dias > ${maxAgeDays}) e o diff até main ` +
        (staleNonDataPath
          ? `sai de public/data/ (ex.: ${staleNonDataPath})`
          : `não é só de public/data/`) +
        ' — recusar publicar código sem CI',
      codeSha: null,
      dataSha: mainSha,
      overlayPaths: [],
      lagCommits: null,
      lagHours: null,
      warn: false,
      warnReason: null,
      staleDataOnly: false,
      staleAgeDays: greenAgeDays,
    };
  }

  const reasons = [];
  if (Number.isFinite(lagCommits) && lagCommits > lagWarnCommits) {
    reasons.push(`${lagCommits} commits`);
  }
  if (Number.isFinite(lagHours) && lagHours > lagWarnHours) {
    reasons.push(`${lagHours.toFixed(1)} h`);
  }

  return {
    status: 'ok',
    reason:
      `código do CI verde ${String(greenRun.head_sha).slice(0, 9)} + dados de main` +
      (stale
        ? ` — verde fora da janela (${greenAgeDays.toFixed(1)} dias > ${maxAgeDays}) aceite porque o diff até main é só public/data/`
        : ''),
    codeSha: greenRun.head_sha,
    dataSha: mainSha,
    overlayPaths: [...OVERLAY_PATHS],
    lagCommits: Number.isFinite(lagCommits) ? lagCommits : null,
    lagHours: Number.isFinite(lagHours) ? lagHours : null,
    warn: reasons.length > 0,
    warnReason:
      reasons.length > 0
        ? `código atrás de main há ${reasons.join(' / ')} — CI vermelho prolongado?`
        : null,
    staleDataOnly: stale && staleGreenDataOnly === true,
    staleAgeDays: stale ? greenAgeDays : null,
  };
}

/**
 * Markdown job summary. Always written (success or failure) so the lag is
 * never invisible — the failure mode of option B is production staying green
 * and fresh while the CODE silently stalls on an old commit.
 *
 * O resumo nomeia também o run que DISPAROU o deploy (`trigger`) e a etiqueta
 * que o Actions dá a este run (`actionsSha` = GITHUB_SHA). São coisas
 * diferentes:
 *   - trigger.headSha — o head_sha do run que disparou (payload do evento);
 *   - actionsSha — a ponta da main NO GATILHO, que é o SHA que o Actions
 *     mostra no run (um skipped por CI cancelado ficava etiquetado com o
 *     commit de outro run — visto em 2026-11-16);
 *   - res.dataSha — a ponta da main NO CHECKOUT, que pode ter avançado
 *     enquanto o deploy esperava na fila `pages` (e é daí que os dados vêm).
 *
 * @param {ReturnType<typeof evaluateDeploySource>} res
 * @param {{ greenRun?: object|null; mainSha?: string; dryRun?: boolean;
 *   trigger?: { workflow?: string|null; runNumber?: number|null; runId?: number|null;
 *     conclusion?: string|null; event?: string|null; headSha?: string|null;
 *     url?: string|null } | null;
 *   actionsSha?: string|null;
 *   generatedAt?: string }} [ctx]
 * @returns {string}
 */
function formatDeploySummary(res, ctx = {}) {
  const {
    greenRun = null,
    dryRun = false,
    trigger = null,
    actionsSha = null,
    generatedAt = new Date().toISOString(),
  } = ctx;
  const short = (sha) => (sha ? String(sha).slice(0, 9) : '—');
  const lines = [
    '## Deploy source (código verde + dados frescos)',
    '',
  ];
  if (trigger) {
    lines.push(
      `- **disparado por:** ${trigger.workflow || 'workflow'}${
        trigger.runNumber != null ? ` #${trigger.runNumber}` : ''
      }${trigger.event ? ` (${trigger.event})` : ''} · run \`${trigger.runId ?? '—'}\` · conclusão **${
        trigger.conclusion || '—'
      }** · head_sha \`${short(trigger.headSha)}\`${
        trigger.url ? ` · [ver run](${trigger.url})` : ''
      }`,
    );
    // GITHUB_SHA (a etiqueta do run) ≠ head_sha do gatilho: explica que o
    // SHA mostrado pelo Actions é a ponta da main no gatilho, não o commit
    // do run que disparou.
    if (trigger.headSha && actionsSha && actionsSha !== trigger.headSha) {
      lines.push(
        `- **etiqueta do run:** \`${short(actionsSha)}\` — ponta da main no gatilho (o SHA que o Actions mostra neste run), não o head_sha acima`,
      );
    }
    // res.dataSha é o main do checkout, não o do gatilho: se avançou (deploy
    // à espera na fila `pages`), os dados publicados vêm do commit mais novo.
    if (res.dataSha && actionsSha && res.dataSha !== actionsSha) {
      lines.push(
        `- **main no checkout:** \`${short(res.dataSha)}\` — main avançou desde o gatilho; os dados publicados vêm deste commit`,
      );
    }
  } else {
    lines.push('- **disparado por:** manual (workflow_dispatch)');
  }
  lines.push(
    `- **estado:** ${res.status}${dryRun ? ' (dry_run — não publica)' : ''}`,
    `- **código:** \`${short(res.codeSha)}\`${
      greenRun
        ? ` (CI verde a ${greenRun.created_at}${greenRun.run_number ? `, run #${greenRun.run_number}` : ''})`
        : ''
    }`,
    `- **dados:** \`${short(res.dataSha)}\``,
    `- **atraso:** ${
      res.lagCommits === null && res.lagHours === null
        ? '—'
        : `${res.lagCommits ?? '—'} commits / ${
            res.lagHours === null ? '—' : `${res.lagHours.toFixed(1)} h`
          }`
    }`,
    `- **sobreposição:** ${res.overlayPaths.length ? res.overlayPaths.map((p) => `\`${p}\``).join(', ') : 'nenhuma'}`,
    `- **razão:** ${res.reason}`,
  );
  if (res.staleDataOnly) {
    lines.push(
      `- **janela:** run verde aceite fora da janela (${
        res.staleAgeDays === null ? '—' : `${res.staleAgeDays.toFixed(1)} dias`
      }) — o diff até main só tem \`public/data/\``,
    );
  }
  if (res.warn && res.warnReason) {
    lines.push('', `> ⚠️ ${res.warnReason}`);
  }
  if (greenRun && greenRun.html_url) {
    lines.push('', `Run verde: ${greenRun.html_url}`);
  }
  lines.push('', `_Gerado em ${generatedAt} por scripts/resolve-deploy-source.js_`);
  return lines.join('\n');
}

// ── Saltar deploys sem mudanças ──────────────────────────────────────────
//
// O deploy corre em cada workflow_run concluído com sucesso (CI, Update VenTu
// Data, Dawn Patrol). Um run do update-data cujo gate deu `skip` (2× por hora
// fora dos slots, mais os pings do keep-alive) termina «success» sem commit —
// e o deploy reconstruía e republicava ~2340 rotas iguais (15–20 min de
// runner cada, e a concurrency `pages` a enfileirar o deploy útil seguinte).
//
// Impressão digital do que se publica: árvore git do código verde + árvore
// de public/data dos dados + blob do deploy.yml que corre (o workflow da main
// também molda o artefacto). O build escreve-a em out/deploy-source.json; o
// próximo deploy compara com https://ventu.surf/deploy-source.json e, se é a
// mesma, salta. workflow_dispatch nunca salta (decisão humana). Um manifesto
// do live mais velho do que DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT nunca faz saltar:
// o export estático coze algum estado dependente da hora (rótulos de «agora»
// no HTML antes da hidratação), por isso pelo menos um rebuild a cada 6 h.

const DEPLOY_SOURCE_MANIFEST = 'deploy-source.json';
const DEPLOY_SOURCE_LIVE_URL_DEFAULT = 'https://ventu.surf/deploy-source.json';
const DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT = 6;

/**
 * @param {{ codeTree: string; dataTree: string; workflowBlob?: string | null }} parts
 *   shas git (árvore do commit de código, árvore public/data do commit de
 *   dados, blob do deploy.yml)
 * @returns {string | null} sha256 hex, ou null se faltar uma parte obrigatória
 */
function computeDeployFingerprint(parts) {
  const { codeTree, dataTree, workflowBlob = null } = parts || {};
  if (!codeTree || !dataTree) return null;
  const crypto = require('crypto');
  return crypto
    .createHash('sha256')
    .update(`v1\ncode-tree:${codeTree}\ndata-tree:${dataTree}\nworkflow:${workflowBlob || '-'}\n`)
    .digest('hex');
}

/**
 * @param {{
 *   mode: 'workflow_run' | 'workflow_dispatch';
 *   status: 'ok' | 'fail' | 'manual';
 *   fingerprint: string | null;
 *   liveManifest?: { fingerprint?: string; generatedAt?: string } | null;
 *   nowMs?: number;
 *   maxAgeHours?: number;
 * }} input
 * @returns {{ skip: boolean; reason: string }}
 */
function decideDeploySkip(input) {
  const { mode, status, fingerprint, liveManifest = null } = input;
  const nowMs = input.nowMs ?? Date.now();
  const maxAgeHours = input.maxAgeHours ?? DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT;
  if (mode === 'workflow_dispatch') return { skip: false, reason: 'workflow_dispatch — nunca salta' };
  if (status !== 'ok') return { skip: false, reason: `estado ${status} — sem salto` };
  if (!fingerprint) return { skip: false, reason: 'impressão digital indisponível — publica' };
  if (!liveManifest || typeof liveManifest.fingerprint !== 'string') {
    return { skip: false, reason: 'manifesto do live indisponível — publica' };
  }
  if (liveManifest.fingerprint !== fingerprint) {
    return { skip: false, reason: 'código ou dados mudaram face ao live — publica' };
  }
  const genMs = new Date(liveManifest.generatedAt).getTime();
  if (!Number.isFinite(genMs)) return { skip: false, reason: 'manifesto do live sem generatedAt válido — publica' };
  const ageH = (nowMs - genMs) / 3600000;
  if (ageH > maxAgeHours) {
    return { skip: false, reason: `live igual mas com ${ageH.toFixed(1)} h (> ${maxAgeHours} h) — rebuild periódico` };
  }
  return { skip: true, reason: `live já publica esta impressão digital (há ${ageH.toFixed(1)} h) — nada a publicar` };
}

/**
 * @param {{ fingerprint: string; codeSha: string; dataSha: string; generatedAt?: string }} m
 */
function formatDeploySourceManifest(m) {
  return `${JSON.stringify(
    {
      fingerprint: m.fingerprint,
      codeSha: m.codeSha,
      dataSha: m.dataSha,
      generatedAt: m.generatedAt || new Date().toISOString(),
      // Quando o verde foi aceite fora da janela por diff só de dados:
      // a idade do run em dias (ausente nos casos normais).
      ...(m.staleDataOnlyDays != null ? { staleDataOnlyDays: m.staleDataOnlyDays } : {}),
    },
    null,
    2,
  )}\n`;
}

module.exports = {
  GREEN_STATUS_CONTEXT,
  CI_KICK_COOLDOWN_HOURS,
  greenRunsFromStatuses,
  decideCiKick,
  DEPLOY_SOURCE_MANIFEST,
  DEPLOY_SOURCE_LIVE_URL_DEFAULT,
  DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT,
  computeDeployFingerprint,
  decideDeploySkip,
  formatDeploySourceManifest,
  OVERLAY_PATHS,
  GREEN_RUN_MAX_AGE_DAYS_DEFAULT,
  GREEN_RUN_RETRY_ATTEMPTS_DEFAULT,
  GREEN_RUN_RETRY_DELAY_MS_DEFAULT,
  LAG_WARN_COMMITS_DEFAULT,
  LAG_WARN_HOURS_DEFAULT,
  isAcceptableGreenRun,
  pickGreenRun,
  pickGreenRunWithRetries,
  evaluateDeploySource,
  formatDeploySummary,
};
