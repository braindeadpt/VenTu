import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { guardAlertData } = require('../alertDataGuard.js');

const NOW = Date.parse('2026-12-25T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3_600_000).toISOString();
const data = (over = {}) => ({
  meta: { fullUpdatedAt: ago(2) },
  warnings: { fetchedAt: ago(1) },
  coastal: { fetchedAt: ago(1) },
  storms: { fetchedAt: ago(1) },
  ...over,
});

describe('guardAlertData', () => {
  it('dados frescos: nada é suspenso nem ignorado', () => {
    const d = data();
    expect(guardAlertData(d, NOW)).toEqual({
      suspendConditions: null,
      warnings: d.warnings,
      coastal: d.coastal,
      storms: d.storms,
      notes: [],
    });
  });

  it('condições com um mês (incidente de dezembro de 2026) → suspende', () => {
    const r = guardAlertData(data({ meta: { fullUpdatedAt: '2026-11-23T10:09:20Z' } }), NOW);
    expect(r.suspendConditions).toMatch(/condições com 769\.\d h/);
  });

  it('avisos do mar > 6 h → suspende as boas condições, mas mantém os avisos em vigor', () => {
    const warnings = { fetchedAt: ago(7) };
    const r = guardAlertData(data({ warnings }), NOW);
    expect(r.suspendConditions).toMatch(/avisos do mar com 7\.0 h/);
    expect(r.warnings).toBe(warnings);
  });

  it('avisos oficiais com mais de um dia são ignorados, com nota', () => {
    const old = { fetchedAt: ago(25) };
    const r = guardAlertData(data({ coastal: old, storms: old }), NOW);
    expect(r.coastal).toBeNull();
    expect(r.storms).toBeNull();
    expect(r.notes).toHaveLength(2);
    expect(r.suspendConditions).toBeNull();
  });

  it('ficheiros em falta ou sem data → suspende (na dúvida, não envia)', () => {
    expect(guardAlertData(data({ meta: null }), NOW).suspendConditions).toMatch(/idade desconhecida/);
    expect(guardAlertData(data({ warnings: null }), NOW).suspendConditions).toMatch(/avisos do mar/);
    expect(guardAlertData(data({ warnings: { fetchedAt: 'x' } }), NOW).suspendConditions).toBeTruthy();
  });
});

describe('evaluate-alerts.yml', () => {
  it('vai buscar os dados à ventu-data antes de avaliar', () => {
    const wf = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', '.github', 'workflows', 'evaluate-alerts.yml'),
      'utf8',
    );
    const hydrate = wf.indexOf('git checkout FETCH_HEAD -- public/data');
    expect(hydrate).toBeGreaterThan(0);
    expect(hydrate).toBeLessThan(wf.indexOf('npm run alerts:evaluate'));
  });
});
