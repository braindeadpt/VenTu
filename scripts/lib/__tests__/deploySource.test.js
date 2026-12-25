import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  OVERLAY_PATHS,
  GREEN_RUN_MAX_AGE_DAYS_DEFAULT,
  GREEN_RUN_RETRY_ATTEMPTS_DEFAULT,
  LAG_WARN_COMMITS_DEFAULT,
  LAG_WARN_HOURS_DEFAULT,
  isAcceptableGreenRun,
  pickGreenRun,
  pickGreenRunWithRetries,
  evaluateDeploySource,
  formatDeploySummary,
  DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT,
  computeDeployFingerprint,
  decideDeploySkip,
  formatDeploySourceManifest,
  GREEN_STATUS_CONTEXT,
  greenRunsFromStatuses,
  decideCiKick,
} = require('../deploySource.js');

const NOW = new Date('2026-09-25T12:00:00Z').getTime();
const hoursAgo = (h) => new Date(NOW - h * 3600_000).toISOString();

const run = (over = {}) => ({
  conclusion: 'success',
  event: 'push',
  head_sha: 'a'.repeat(40),
  created_at: hoursAgo(2),
  html_url: 'https://github.com/braindeadpt/VenTu/actions/runs/1',
  run_number: 101,
  ...over,
});

describe('deploySource — escolha do run verde', () => {
  it('overlays only public/data (the product the SSG reads at build time)', () => {
    expect(OVERLAY_PATHS).toEqual(['public/data']);
  });

  it('accepts a green push run within the window', () => {
    expect(isAcceptableGreenRun(run(), { nowMs: NOW })).toBe(true);
  });

  it('rejects failed / cancelled runs', () => {
    expect(isAcceptableGreenRun(run({ conclusion: 'failure' }), { nowMs: NOW })).toBe(false);
    expect(isAcceptableGreenRun(run({ conclusion: 'cancelled' }), { nowMs: NOW })).toBe(false);
  });

  it('rejects pull_request runs even when green (says nothing about main)', () => {
    expect(isAcceptableGreenRun(run({ event: 'pull_request' }), { nowMs: NOW })).toBe(false);
  });

  it('rejects a run without head_sha', () => {
    expect(isAcceptableGreenRun(run({ head_sha: '' }), { nowMs: NOW })).toBe(false);
  });

  it('rejects a run without a parseable created_at', () => {
    expect(isAcceptableGreenRun(run({ created_at: 'not-a-date' }), { nowMs: NOW })).toBe(false);
  });

  it('rejects a green run older than the window', () => {
    const old = run({ created_at: hoursAgo((GREEN_RUN_MAX_AGE_DAYS_DEFAULT + 1) * 24) });
    expect(isAcceptableGreenRun(old, { nowMs: NOW })).toBe(false);
    const fresh = run({ created_at: hoursAgo((GREEN_RUN_MAX_AGE_DAYS_DEFAULT - 1) * 24) });
    expect(isAcceptableGreenRun(fresh, { nowMs: NOW })).toBe(true);
  });

  it('picks the NEWEST acceptable run, ignoring failed and PR runs', () => {
    const picked = pickGreenRun(
      [
        run({ head_sha: 'old', created_at: hoursAgo(10) }),
        run({ head_sha: 'new', created_at: hoursAgo(1) }),
        run({ head_sha: 'broken', created_at: hoursAgo(0.5), conclusion: 'failure' }),
        run({ head_sha: 'pr', created_at: hoursAgo(0.2), event: 'pull_request' }),
      ],
      { nowMs: NOW },
    );
    expect(picked.head_sha).toBe('new');
  });

  it('returns null when nothing is acceptable (never publishes blindly)', () => {
    expect(pickGreenRun([run({ conclusion: 'failure' })], { nowMs: NOW })).toBeNull();
    expect(pickGreenRun([], { nowMs: NOW })).toBeNull();
    expect(pickGreenRun(null, { nowMs: NOW })).toBeNull();
  });
});

describe('deploySource — retry do fetch (a API de runs é eventualmente consistente)', () => {
  const green = () => run({ head_sha: 'g'.repeat(40) });
  const redPage = () => [run({ conclusion: 'failure' })];

  it('does not sleep when the first page already has a green', () => {
    const sleeps = [];
    const res = pickGreenRunWithRetries(() => [green()], {
      nowMs: NOW,
      sleep: (ms) => sleeps.push(ms),
    });
    expect(res.greenRun.head_sha).toBe('g'.repeat(40));
    expect(res.attemptsUsed).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('recovers when a stale page omits the green and the next has it', () => {
    const sleeps = [];
    const retries = [];
    const pages = [redPage(), [green()]];
    const res = pickGreenRunWithRetries(() => pages.shift() ?? null, {
      nowMs: NOW,
      sleep: (ms) => sleeps.push(ms),
      onRetry: (info) => retries.push(info),
    });
    expect(res.greenRun.head_sha).toBe('g'.repeat(40));
    expect(res.attemptsUsed).toBe(2);
    expect(sleeps).toHaveLength(1);
    expect(retries[0].attempt).toBe(1);
  });

  it('treats a failed fetch (null) like a green-less page and retries', () => {
    const pages = [null, [green()]];
    const res = pickGreenRunWithRetries(() => pages.shift(), {
      nowMs: NOW,
      sleep: () => {},
    });
    expect(res.greenRun).not.toBeNull();
    expect(res.attemptsUsed).toBe(2);
  });

  it('still returns null after the last attempt — a real red window fails loudly', () => {
    const sleeps = [];
    const res = pickGreenRunWithRetries(() => redPage(), {
      nowMs: NOW,
      attempts: GREEN_RUN_RETRY_ATTEMPTS_DEFAULT,
      sleep: (ms) => sleeps.push(ms),
    });
    expect(res.greenRun).toBeNull();
    expect(res.attemptsUsed).toBe(GREEN_RUN_RETRY_ATTEMPTS_DEFAULT);
    expect(sleeps).toHaveLength(GREEN_RUN_RETRY_ATTEMPTS_DEFAULT - 1);
  });
});

describe('deploySource — decisão', () => {
  it('workflow_dispatch: código escolhido sem portão, dados sempre da ventu-data', () => {
    // Regressão de 23–24 dez 2026: sem sobreposição, o dispatch do Dawn Patrol
    // construía com o public/data congelado da main (23 nov).
    const r = evaluateDeploySource({
      mode: 'workflow_dispatch',
      mainSha: 'main123',
      dataSha: 'data456',
    });
    expect(r.status).toBe('manual');
    expect(r.codeSha).toBe('main123');
    expect(r.dataSha).toBe('data456');
    expect(r.overlayPaths).toEqual(['public/data']);
    expect(r.warn).toBe(false);
  });

  it('ventu-data não resolvida → recusa nos dois modos, nunca cai nos dados da main', () => {
    for (const mode of ['workflow_dispatch', 'workflow_run']) {
      const r = evaluateDeploySource({
        mode,
        mainSha: 'main123',
        dataSha: null,
        greenRun: run(),
        greenIsAncestor: true,
      });
      expect(r.status).toBe('fail');
      expect(r.dataSha).toBeNull();
      expect(r.overlayPaths).toEqual([]);
      expect(r.reason).toContain('ventu-data');
    }
  });

  it('fails loudly when there is no green run in the window', () => {
    const r = evaluateDeploySource({ mode: 'workflow_run', mainSha: 'main123', greenRun: null });
    expect(r.status).toBe('fail');
    expect(r.codeSha).toBeNull();
    expect(r.reason).toMatch(/nenhum run verde/);
  });

  it('fails when the green SHA is not an ancestor of main', () => {
    const r = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'main123',
      greenRun: run({ head_sha: 'deadbeef' }),
      greenIsAncestor: false,
    });
    expect(r.status).toBe('fail');
    expect(r.reason).toMatch(/não é antepassado/);
  });

  it('green code + fresh main data: publishes green SHA with main data overlaid', () => {
    const r = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'main123',
      greenRun: run({ head_sha: 'green456' }),
      greenIsAncestor: true,
      lagCommits: 4,
      lagHours: 3.5,
    });
    expect(r.status).toBe('ok');
    expect(r.codeSha).toBe('green456');
    expect(r.dataSha).toBe('main123');
    expect(r.overlayPaths).toEqual(['public/data']);
    expect(r.warn).toBe(false);
  });

  it('warns (but still publishes) when the code visibly lags main', () => {
    const byCommits = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'main123',
      greenRun: run({ head_sha: 'green456' }),
      greenIsAncestor: true,
      lagCommits: LAG_WARN_COMMITS_DEFAULT + 1,
      lagHours: 1,
    });
    expect(byCommits.status).toBe('ok');
    expect(byCommits.warn).toBe(true);
    expect(byCommits.warnReason).toMatch(/commits/);

    const byHours = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'main123',
      greenRun: run({ head_sha: 'green456' }),
      greenIsAncestor: true,
      lagCommits: 1,
      lagHours: LAG_WARN_HOURS_DEFAULT + 0.1,
    });
    expect(byHours.warn).toBe(true);
    expect(byHours.warnReason).toMatch(/h/);
  });
});

describe('deploySource — resumo', () => {
  it('always states code, data and lag — the lag must never be invisible', () => {
    const res = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'b'.repeat(40),
      greenRun: run({ head_sha: 'c'.repeat(40) }),
      greenIsAncestor: true,
      lagCommits: 30,
      lagHours: 60,
    });
    const md = formatDeploySummary(res, { greenRun: run({ head_sha: 'c'.repeat(40) }) });
    expect(md).toMatch(/c{9}/);
    expect(md).toMatch(/b{9}/);
    expect(md).toMatch(/30 commits \/ 60\.0 h/);
    expect(md).toMatch(/⚠️/);
    expect(md).toMatch(/public\/data/);
  });

  it('marks dry_run so a non-publishing run is unambiguous', () => {
    const res = evaluateDeploySource({ mode: 'workflow_dispatch', mainSha: 'main123' });
    expect(formatDeploySummary(res, { dryRun: true })).toMatch(/dry_run/);
  });

  it('nomeia o run que disparou o deploy e distingue-o da ponta da main', () => {
    const res = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'b'.repeat(40),
      greenRun: run({ head_sha: 'c'.repeat(40) }),
      greenIsAncestor: true,
      lagCommits: 0,
      lagHours: 0,
    });
    const md = formatDeploySummary(res, {
      greenRun: run({ head_sha: 'c'.repeat(40) }),
      // GITHUB_SHA: a ponta da main no gatilho — o SHA que o Actions mostra.
      actionsSha: 'e'.repeat(40),
      trigger: {
        workflow: 'CI',
        runNumber: 134,
        runId: 43778874742,
        conclusion: 'cancelled',
        event: 'push',
        headSha: 'd'.repeat(40),
        url: 'https://github.com/braindeadpt/VenTu/actions/runs/43778874742',
      },
    });
    expect(md).toContain('**disparado por:** CI #134 (push)');
    expect(md).toContain('43778874742');
    expect(md).toContain('cancelled');
    expect(md).toContain(`\`${'d'.repeat(9)}\``);
    // A etiqueta do run é GITHUB_SHA (ponta da main no gatilho), não o
    // head_sha do gatilho nem o main do checkout.
    expect(md).toContain(`**etiqueta do run:** \`${'e'.repeat(9)}\``);
    expect(md).toContain('ponta da main');
    // Sem gatilho (dispatch manual) o resumo continua explícito.
    expect(formatDeploySummary(res, {})).toContain('manual (workflow_dispatch)');
  });

  it('distingue o main do checkout quando avançou depois do gatilho (fila pages)', () => {
    // Gatilho com main em A, etiqueta Actions em A, checkout já em B:
    // o resumo não pode chamar «main no gatilho» ao commit B.
    const res = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'b'.repeat(40),
      greenRun: run({ head_sha: 'c'.repeat(40) }),
      greenIsAncestor: true,
      lagCommits: 0,
      lagHours: 0,
    });
    const trigger = {
      workflow: 'CI',
      runNumber: 135,
      runId: 43778874743,
      conclusion: 'success',
      event: 'push',
      headSha: 'a'.repeat(40),
      url: null,
    };
    const md = formatDeploySummary(res, { trigger, actionsSha: 'a'.repeat(40) });
    expect(md).not.toContain('etiqueta do run');
    expect(md).toContain(`**main no checkout:** \`${'b'.repeat(9)}\``);
    expect(md).not.toContain('main no gatilho');

    // Etiqueta e checkout no mesmo commit: nenhuma linha extra.
    const md2 = formatDeploySummary(res, {
      trigger: { ...trigger, headSha: 'b'.repeat(40) },
      actionsSha: 'b'.repeat(40),
    });
    expect(md2).not.toContain('etiqueta do run');
    expect(md2).not.toContain('main no checkout');
  });
});

describe('deploySource — saltar deploy sem mudanças', () => {
  const fp = computeDeployFingerprint({ codeTree: 't1', dataTree: 'd1', workflowBlob: 'w1' });

  it('impressão digital estável e sensível a código, dados e workflow', () => {
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(computeDeployFingerprint({ codeTree: 't1', dataTree: 'd1', workflowBlob: 'w1' })).toBe(fp);
    expect(computeDeployFingerprint({ codeTree: 't2', dataTree: 'd1', workflowBlob: 'w1' })).not.toBe(fp);
    expect(computeDeployFingerprint({ codeTree: 't1', dataTree: 'd2', workflowBlob: 'w1' })).not.toBe(fp);
    expect(computeDeployFingerprint({ codeTree: 't1', dataTree: 'd1', workflowBlob: 'w2' })).not.toBe(fp);
    expect(computeDeployFingerprint({ codeTree: null, dataTree: 'd1' })).toBeNull();
    expect(computeDeployFingerprint({ codeTree: 't1', dataTree: '' })).toBeNull();
  });

  it('workflow_run com a mesma impressão digital do live (recente) → salta', () => {
    const d = decideDeploySkip({
      mode: 'workflow_run',
      status: 'ok',
      fingerprint: fp,
      liveManifest: { fingerprint: fp, generatedAt: hoursAgo(1) },
      nowMs: NOW,
    });
    expect(d.skip).toBe(true);
  });

  it('workflow_dispatch nunca salta, mesmo igual ao live', () => {
    const d = decideDeploySkip({
      mode: 'workflow_dispatch',
      status: 'manual',
      fingerprint: fp,
      liveManifest: { fingerprint: fp, generatedAt: hoursAgo(1) },
      nowMs: NOW,
    });
    expect(d.skip).toBe(false);
  });

  it('impressão digital diferente, manifesto ausente ou inválido → publica', () => {
    const base = { mode: 'workflow_run', status: 'ok', fingerprint: fp, nowMs: NOW };
    expect(decideDeploySkip({ ...base, liveManifest: { fingerprint: 'outra', generatedAt: hoursAgo(1) } }).skip).toBe(false);
    expect(decideDeploySkip({ ...base, liveManifest: null }).skip).toBe(false);
    expect(decideDeploySkip({ ...base, liveManifest: { fingerprint: fp } }).skip).toBe(false);
    expect(decideDeploySkip({ ...base, fingerprint: null, liveManifest: { fingerprint: fp, generatedAt: hoursAgo(1) } }).skip).toBe(false);
  });

  it('manifesto do live igual mas com > 6 h → rebuild periódico', () => {
    expect(DEPLOY_SKIP_MAX_AGE_HOURS_DEFAULT).toBe(6);
    const d = decideDeploySkip({
      mode: 'workflow_run',
      status: 'ok',
      fingerprint: fp,
      liveManifest: { fingerprint: fp, generatedAt: hoursAgo(6.5) },
      nowMs: NOW,
    });
    expect(d.skip).toBe(false);
    expect(d.reason).toMatch(/rebuild periódico/);
  });

  it('estado fail nunca salta (o resolve falha com barulho)', () => {
    const d = decideDeploySkip({ mode: 'workflow_run', status: 'fail', fingerprint: fp, liveManifest: { fingerprint: fp, generatedAt: hoursAgo(1) }, nowMs: NOW });
    expect(d.skip).toBe(false);
  });

  it('manifesto escrito em out/ tem fingerprint, shas e generatedAt', () => {
    const m = JSON.parse(formatDeploySourceManifest({ fingerprint: fp, codeSha: 'c', dataSha: 'd', generatedAt: hoursAgo(0) }));
    expect(m).toEqual({ fingerprint: fp, codeSha: 'c', dataSha: 'd', generatedAt: hoursAgo(0) });
  });
});

describe('deploySource — prova de verde gravada no commit', () => {
  const node = (oid, state, createdAt = hoursAgo(2)) => ({
    oid,
    status: state ? { context: { state, createdAt, targetUrl: 'https://x/run' } } : null,
  });

  it('só os commits com estado SUCCESS contam, e servem de run verde', () => {
    const runs = greenRunsFromStatuses([
      node('a', null),
      { oid: 'b', status: { context: null } },
      node('c', 'FAILURE'),
      node('d', 'SUCCESS'),
      node('e', 'SUCCESS', hoursAgo(50)),
    ]);
    expect(runs.map((r) => r.head_sha)).toEqual(['d', 'e']);
    expect(pickGreenRun(runs, { nowMs: NOW }).head_sha).toBe('d');
  });

  it('resposta vazia ou ausente → nenhum verde', () => {
    expect(greenRunsFromStatuses(null)).toEqual([]);
    expect(greenRunsFromStatuses([])).toEqual([]);
  });

  it('o ci.yml grava o mesmo contexto, só na main e depois de todos os jobs', () => {
    const { readFileSync } = require('fs');
    const { join } = require('path');
    const ci = readFileSync(join(__dirname, '..', '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
    const jobs = [...ci.slice(ci.indexOf('\njobs:')).matchAll(/^ {2}([a-z0-9-]+):$/gm)].map((m) => m[1]);
    const block = ci.slice(ci.indexOf('\n  record-green:'));
    const needs = block.match(/needs: \[([^\]]+)\]/)[1].split(',').map((s) => s.trim());
    expect(needs.sort()).toEqual(jobs.filter((j) => j !== 'record-green').sort());
    expect(block).toContain(`context=${GREEN_STATUS_CONTEXT}`);
    expect(block).toContain("github.ref == 'refs/heads/main'");
    expect(block).toContain("github.event_name != 'pull_request'");
  });
});

describe('deploySource — sem verde: falhar, esperar ou lançar o CI', () => {
  const tip = (over) => ({ status: 'completed', conclusion: 'success', event: 'push', created_at: hoursAgo(1), ...over });
  const action = (runs) => decideCiKick(runs, NOW).action;

  it('sem runs (histórico apagado) ou só antigos → lança o CI', () => {
    expect(action([])).toBe('dispatch');
    expect(action([tip({ conclusion: 'failure', created_at: hoursAgo(25) })])).toBe('dispatch');
    expect(action([tip({ conclusion: 'cancelled' })])).toBe('dispatch');
  });

  it('CI a correr ou acabado de passar → espera, não lança outro', () => {
    expect(action([tip({ status: 'in_progress', conclusion: null })])).toBe('wait');
    expect(action([tip({ status: 'queued', conclusion: null }), tip({ conclusion: 'failure' })])).toBe('wait');
    expect(action([tip()])).toBe('wait');
  });

  it('CI vermelho recente ou API em baixo → falha com barulho', () => {
    expect(action([tip({ conclusion: 'failure' })])).toBe('fail');
    expect(action([tip({ conclusion: 'timed_out' })])).toBe('fail');
    expect(action(null)).toBe('fail');
  });

  it('runs de PR não contam como CI da main', () => {
    expect(action([tip({ event: 'pull_request', conclusion: 'failure' })])).toBe('dispatch');
  });
});

describe('deploy.yml — salto e Dawn Patrol', () => {
  const { readFileSync } = require('fs');
  const { join } = require('path');
  const wf = readFileSync(join(__dirname, '..', '..', '..', '.github', 'workflows', 'deploy.yml'), 'utf8');

  it('já não gera o Dawn Patrol no deploy (vem do dawn-patrol.yml pelo overlay)', () => {
    expect(wf).not.toMatch(/name: Generate Dawn Patrol/);
    expect(wf).not.toMatch(/node scripts\/dawn-patrol\.js/);
  });

  it('o título do run nomeia o gatilho — um skipped não herda o SHA da ponta da main', () => {
    const line = wf.split('\n').find((l) => l.startsWith('run-name:')) || '';
    expect(line).toMatch(/workflow_run\.head_sha/);
    expect(line).toMatch(/workflow_run\.conclusion/);
    expect(line).toMatch(/workflow_run\.run_number/);
  });

  it('o build escreve out/deploy-source.json e o deploy respeita o skip', () => {
    expect(wf).toMatch(/--write-manifest out\/deploy-source\.json/);
    expect(wf).toMatch(/skip: \$\{\{ steps\.source\.outputs\.skip \}\}/);
    expect(wf).toMatch(/needs\.build\.outputs\.skip != 'true'/);
    // \r?\n: o checkout Windows tem CRLF — o gate lógico é o mesmo.
    expect(wf).toMatch(/- name: Build\r?\n\s+if: steps\.source\.outputs\.skip != 'true'/);
  });
});

describe('deploySource — verde fora da janela com diff só de dados', () => {
  const staleRun = run({ created_at: hoursAgo(24 * 20) }); // 20 dias
  const staleBase = {
    mode: 'workflow_run',
    mainSha: 'main999',
    greenRun: staleRun,
    greenIsAncestor: true,
    greenAgeDays: 20,
    maxAgeDays: 7,
  };

  it('verde fora da janela + diff só public/data/ → aceite, com idade marcada', () => {
    const r = evaluateDeploySource({ ...staleBase, staleGreenDataOnly: true });
    expect(r.status).toBe('ok');
    expect(r.codeSha).toBe(staleRun.head_sha);
    expect(r.dataSha).toBe('main999');
    expect(r.staleDataOnly).toBe(true);
    expect(r.staleAgeDays).toBe(20);
    expect(r.reason).toContain('public/data/');
  });

  it('verde fora da janela + um ficheiro de código → recusado', () => {
    const r = evaluateDeploySource({
      ...staleBase,
      staleGreenDataOnly: false,
      staleNonDataPath: 'src/lib/x.ts',
    });
    expect(r.status).toBe('fail');
    expect(r.codeSha).toBeNull();
    expect(r.reason).toContain('src/lib/x.ts');
    expect(r.staleDataOnly).toBe(false);
  });

  it('verde fora da janela sem prova de diff → recusado (fail-safe)', () => {
    const r = evaluateDeploySource({ ...staleBase, staleGreenDataOnly: false });
    expect(r.status).toBe('fail');
    expect(r.reason).toContain('fora da janela');
  });

  it('verde dentro da janela sem alterações → comportamento actual', () => {
    const r = evaluateDeploySource({
      mode: 'workflow_run',
      mainSha: 'main999',
      greenRun: staleRun,
      greenIsAncestor: true,
      greenAgeDays: 2,
      maxAgeDays: 7,
    });
    expect(r.status).toBe('ok');
    expect(r.staleDataOnly).toBe(false);
    expect(r.staleAgeDays).toBeNull();
  });

  it('nenhum run verde → recusado como hoje', () => {
    const r = evaluateDeploySource({ mode: 'workflow_run', mainSha: 'm', greenRun: null });
    expect(r.status).toBe('fail');
    expect(r.reason).toContain('nenhum run verde');
  });

  it('verde velho mas aceite: resumo e manifesto mostram a idade em dias', () => {
    const r = evaluateDeploySource({ ...staleBase, staleGreenDataOnly: true });
    const md = formatDeploySummary(r, { greenRun: staleRun, generatedAt: 'G' });
    expect(md).toContain('fora da janela');
    expect(md).toContain('20.0 dias');
    const m = JSON.parse(
      formatDeploySourceManifest({ fingerprint: 'f', codeSha: 'c', dataSha: 'd', staleDataOnlyDays: r.staleAgeDays }),
    );
    expect(m.staleDataOnlyDays).toBe(20);
    const m2 = JSON.parse(formatDeploySourceManifest({ fingerprint: 'f', codeSha: 'c', dataSha: 'd' }));
    expect('staleDataOnlyDays' in m2).toBe(false);
  });
});
