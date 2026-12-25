import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { effectiveTimeout, restoreBrokenJson, runSoftSource } from '../../run-soft-source.js';

/**
 * Invariante: uma fonte secundária em baixo nunca pára a previsão.
 * 15–22 dez 2026: a chave do IH foi recusada e 186 runs do update-data
 * falharam no passo das boias, sem publicar nada.
 */
const ROOT = path.join(__dirname, '..', '..', '..');
const workflow = fs
  .readFileSync(path.join(ROOT, '.github/workflows/update-data.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

describe('update-data.yml — só o essencial pode parar o pipeline', () => {
  const job = workflow.slice(
    workflow.indexOf('\n  update-conditions:'),
    workflow.indexOf('\n  sea-grid:'),
  );
  const steps = job
    .split(/\n {6}- name: /)
    .slice(1)
    .map((body) => ({ name: body.split('\n')[0].trim(), body }));

  // Acrescentar aqui é decidir que a falha deste passo deixa o site sem dados.
  const ESSENTIAL = [
    'Job clock',
    'Checkout',
    'Hydrate public/data (ventu-data)',
    'Schedule gate (Europe/Lisbon)',
    'Setup Node.js',
    'Install dependencies',
    'Update Conditions (Open-Meteo)',
    'Merge IPMA + Ecowitt observations',
    'Check data layers health (down/stale streak)',
    'Build spots index',
    'Upload fresh data artifact',
    'MTG budget gate',
  ];

  it('os passos essenciais existem todos (a lista não envelhece)', () => {
    const names = steps.map((s) => s.name);
    expect(ESSENTIAL.filter((n) => !names.includes(n))).toEqual([]);
  });

  it('todos os outros passos têm continue-on-error', () => {
    const blocking = steps
      .filter((s) => !ESSENTIAL.includes(s.name))
      .filter((s) => !/^ {8}continue-on-error: true$/m.test(s.body))
      .map((s) => s.name);
    expect(blocking).toEqual([]);
  });

  it('todas as fontes correm pelo run-soft-source (tempo limite + reposição)', () => {
    const direct = steps
      .filter((s) => !ESSENTIAL.includes(s.name) && s.name !== 'Print pipeline audit')
      .filter((s) => /node scripts\//.test(s.body))
      .filter((s) => !/node scripts\/run-soft-source\.js \d+ scripts\/\S+\.js/.test(s.body))
      .map((s) => s.name);
    expect(direct).toEqual([]);
    expect(job.match(/run-soft-source\.js \d+ /g).length).toBeGreaterThanOrEqual(19);
  });

  it('os scripts referidos existem', () => {
    const scripts = [...job.matchAll(/run-soft-source\.js \d+ (scripts\/\S+\.js)/g)].map((m) => m[1]);
    expect(scripts.filter((s) => !fs.existsSync(path.join(ROOT, s)))).toEqual([]);
  });

  it('o orçamento das fontes deixa pelo menos 15 min ao resto do job', () => {
    const budget = Number(job.match(/VENTU_SOURCES_DEADLINE=\$\(\(t0 \+ (\d+)\)\)/)[1]);
    const limit = Number(job.match(/\n {4}timeout-minutes: (\d+)/)[1]);
    expect(limit * 60 - budget).toBeGreaterThanOrEqual(15 * 60);
  });
});

describe('effectiveTimeout', () => {
  it('usa o menor entre o limite da fonte e o que resta do orçamento', () => {
    expect(effectiveTimeout(120, 1000, 100)).toBe(120);
    expect(effectiveTimeout(120, 1000, 970)).toBe(30);
    expect(effectiveTimeout(120, 1000, 1200)).toBeLessThan(0);
  });

  it('sem orçamento definido, fica o limite da fonte', () => {
    expect(effectiveTimeout(120, NaN, 100)).toBe(120);
  });
});

describe('runSoftSource', () => {
  let cwd;
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const read = (rel) => fs.readFileSync(path.join(cwd, rel), 'utf8');
  const source = (code) => {
    fs.writeFileSync(path.join(cwd, 'source.js'), `const fs = require('fs');\n${code}`);
    return { script: 'source.js', limitS: 20, cwd };
  };

  beforeEach(() => {
    vi.stubEnv('VENTU_SOURCES_DEADLINE', '');
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'soft-source-'));
    fs.mkdirSync(path.join(cwd, 'public/data'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'public/data/a.json'), '{"v":1}');
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    git('add', 'public/data');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('sucesso: fica o que a fonte escreveu, sem avisos', () => {
    const r = runSoftSource(source(`fs.writeFileSync('public/data/a.json', '{"v":2}');`));
    expect(r.status).toBe('ok');
    expect(read('public/data/a.json')).toBe('{"v":2}');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('falha com ficheiro cortado a meio: repõe o anterior e avisa', () => {
    const r = runSoftSource(source(`fs.writeFileSync('public/data/a.json', '{"v":'); process.exit(1);`));
    expect(r).toEqual({ status: 'failed', restored: ['public/data/a.json'] });
    expect(read('public/data/a.json')).toBe('{"v":1}');
    expect(console.warn.mock.calls[0][0]).toMatch(/^::warning::source: saiu com 1/);
  });

  it('falha com estado próprio gravado e válido: mantém-no', () => {
    const r = runSoftSource(source(`fs.writeFileSync('public/data/a.json', '{"status":"down"}'); process.exit(1);`));
    expect(r).toEqual({ status: 'failed', restored: [] });
    expect(read('public/data/a.json')).toBe('{"status":"down"}');
  });

  it('a falha de uma fonte não desfaz o que as anteriores refrescaram', () => {
    // Sem isto, o verify das boias a falhar repunha marés e avisos antigos.
    fs.writeFileSync(path.join(cwd, 'public/data/a.json'), '{"v":"fresco"}');
    fs.writeFileSync(path.join(cwd, 'public/data/novo.json'), '{"v":"fresco"}');
    const r = runSoftSource(source('process.exit(1);'));
    expect(r).toEqual({ status: 'failed', restored: [] });
    expect(read('public/data/a.json')).toBe('{"v":"fresco"}');
    expect(read('public/data/novo.json')).toBe('{"v":"fresco"}');
  });

  it('um ficheiro que não se consegue repor não impede os outros', () => {
    fs.writeFileSync(path.join(cwd, 'public/data/a.json'), '{');
    fs.writeFileSync(path.join(cwd, 'public/data/z.json'), '{');
    fs.writeFileSync(path.join(cwd, '.git/index.lock'), ''); // o checkout falha
    const r = restoreBrokenJson(cwd);
    expect(r).toEqual({ restored: ['public/data/z.json'], failed: ['public/data/a.json'] });
  });

  it('falha com ficheiros novos a meio: apaga-os (JSON ilegível e .tmp)', () => {
    const r = runSoftSource(
      source(`fs.writeFileSync('public/data/b.json', '{'); fs.writeFileSync('public/data/a.json.tmp', '{'); process.exit(1);`),
    );
    expect(r.restored.sort()).toEqual(['public/data/a.json.tmp', 'public/data/b.json']);
    expect(fs.readdirSync(path.join(cwd, 'public/data'))).toEqual(['a.json']);
  });

  it('fonte pendurada: é cortada no limite e o pipeline segue', () => {
    const started = Date.now();
    const r = runSoftSource({ ...source('setInterval(() => {}, 1000);'), limitS: 5 });
    expect(r.status).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  it('orçamento esgotado: salta a fonte sem a correr', () => {
    vi.stubEnv('VENTU_SOURCES_DEADLINE', String(Math.floor(Date.now() / 1000) - 1));
    const r = runSoftSource(source(`fs.writeFileSync('public/data/a.json', '{"v":2}');`));
    expect(r.status).toBe('skipped');
    expect(read('public/data/a.json')).toBe('{"v":1}');
  });
});
