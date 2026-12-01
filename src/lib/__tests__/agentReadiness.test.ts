import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/RootLocaleRedirect', () => ({ default: () => null }));

import RootPage from '@/app/page';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const WELL_KNOWN_DIR = path.join(PUBLIC_DIR, '.well-known');

describe('Agent Readiness static artifacts', () => {
  it('a raiz / renderiza contacto, About e Organization JSON-LD em HTML estático', () => {
    const html = renderToStaticMarkup(createElement(RootPage));

    // agentsready.dev e crawlers simples leem `/` sem executar o redirect de
    // locale — estes sinais não podem voltar a ficar fechados num <noscript>.
    expect(html).toContain('href="mailto:contacto@ventu.surf"');
    expect(html).toContain('contacto@ventu.surf</a>');
    expect(html).toContain('Contacto:');
    expect(html).toMatch(/href="\/pt\/about\/?"/);
    expect(html).toContain('>Sobre</a>');
    expect(html).toContain('type="application/ld+json"');
    expect(html).toContain('"@type":"Organization"');
    expect(html).not.toContain('<noscript>');

    for (const locale of ['pt', 'en', 'es', 'de', 'fr']) {
      expect(html).toMatch(new RegExp(`href="/${locale}/?"`));
    }
  });

  it('public/.well-known/api-catalog é JSON RFC 9727 válido apontando para ventu.surf', () => {
    const filePath = path.join(WELL_KNOWN_DIR, 'api-catalog');
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw) as {
      linkset?: Array<{
        anchor?: string;
        'service-desc'?: Array<{ href?: string; type?: string }>;
        'service-doc'?: Array<{ href?: string; type?: string }>;
      }>;
    };

    expect(Array.isArray(data.linkset)).toBe(true);
    expect(data.linkset!.length).toBeGreaterThan(0);

    const entry = data.linkset![0];
    expect(entry.anchor).toBe('https://ventu.surf/data/');

    expect(Array.isArray(entry['service-desc'])).toBe(true);
    expect(entry['service-desc']![0]).toEqual({
      href: 'https://ventu.surf/docs/openapi.json',
      type: 'application/openapi+json',
    });

    expect(Array.isArray(entry['service-doc'])).toBe(true);
    expect(entry['service-doc']![0]).toEqual({
      href: 'https://ventu.surf/en/fontes/',
      type: 'text/html',
    });

    for (const url of [
      entry.anchor,
      ...(entry['service-desc'] ?? []).map((l) => l.href),
      ...(entry['service-doc'] ?? []).map((l) => l.href),
    ]) {
      expect(url).toMatch(/^https:\/\/ventu\.surf\//);
    }
  });

  it('public/docs/openapi.json é OpenAPI 3.1 válido com os feeds públicos reais do VenTu', () => {
    const filePath = path.join(PUBLIC_DIR, 'docs', 'openapi.json');
    const raw = fs.readFileSync(filePath, 'utf8');
    const spec = JSON.parse(raw) as {
      openapi?: string;
      info?: {
        title?: string;
        version?: string;
        description?: string;
        license?: { name?: string; identifier?: string; url?: string };
        contact?: { email?: string };
      };
      servers?: Array<{ url?: string }>;
      paths?: Record<string, unknown>;
      components?: {
        schemas?: {
          SpotIndexEntry?: {
            properties?: { difficulty?: { enum?: string[] } };
          };
        };
      };
    };

    expect(spec.openapi).toMatch(/^3\.1\./);
    expect(spec.info?.title).toBeTruthy();
    expect(spec.info?.version).toBeTruthy();
    expect(spec.info?.description).toBeTruthy();
    expect(spec.info?.license?.name).toBe('MIT');
    expect(spec.info?.contact?.email).toBe('contacto@ventu.surf');

    // OAS 3.1: license.identifier e license.url são mutuamente exclusivos.
    const license = spec.info?.license ?? {};
    expect([license.identifier, license.url].filter(Boolean)).toHaveLength(1);

    expect(Array.isArray(spec.servers)).toBe(true);
    expect(spec.servers?.some((s) => s.url === 'https://ventu.surf')).toBe(true);

    const paths = spec.paths ?? {};
    for (const requiredPath of [
      '/data/conditions.json',
      '/data/spots-lite.json',
      '/data/dawn-patrol.json',
      '/data/map-hours.json',
      '/data/forecasts/{spot}.json',
      '/.well-known/search',
    ]) {
      expect(paths).toHaveProperty(requiredPath);
    }

    // O enum de difficulty tem de cobrir todos os valores que o feed real publica
    // (ex.: "expert" na Nazaré, "all" em Castelo de Bode) — senão clientes que
    // validem a resposta contra o schema rejeitam o catálogo completo.
    const declared = spec.components?.schemas?.SpotIndexEntry?.properties?.difficulty?.enum ?? [];
    expect(declared.length).toBeGreaterThan(0);
    const spotsIndex = JSON.parse(
      fs.readFileSync(path.join(PUBLIC_DIR, 'data', 'spots-index.json'), 'utf8'),
    ) as { spots?: Array<{ difficulty?: string }> };
    const published = new Set((spotsIndex.spots ?? []).map((s) => s.difficulty).filter(Boolean));
    expect(published.size).toBeGreaterThan(0);
    for (const value of published) {
      expect(declared).toContain(value);
    }
  });

  it('public/.well-known/agent-skills/index.json segue v0.2.0 e o SHA-256 bate exatamente com SKILL.md (LF)', () => {
    const indexPath = path.join(WELL_KNOWN_DIR, 'agent-skills', 'index.json');
    const skillPath = path.join(WELL_KNOWN_DIR, 'agent-skills', 'ventu-conditions', 'SKILL.md');

    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as {
      $schema?: string;
      skills?: Array<{
        name?: string;
        type?: string;
        description?: string;
        url?: string;
        digest?: string;
      }>;
    };

    expect(index.$schema).toBe('https://schemas.agentskills.io/discovery/0.2.0/schema.json');
    expect(Array.isArray(index.skills)).toBe(true);

    const skill = index.skills?.find((s) => s.name === 'ventu-conditions');
    expect(skill).toBeDefined();
    expect(skill?.type).toBe('skill-md');
    expect(skill?.description).toBeTruthy();
    expect(skill?.url).toBe(
      'https://ventu.surf/.well-known/agent-skills/ventu-conditions/SKILL.md',
    );
    expect(skill?.digest).toMatch(/^sha256:[a-f0-9]{64}$/);

    const skillBytes = fs.readFileSync(skillPath);
    // Exige LF puro (sem CRLF) para que o digest em produção (Linux/GitHub Pages) seja idêntico.
    expect(skillBytes.includes(0x0d)).toBe(false);

    const skillText = skillBytes.toString('utf8');
    expect(skillText).toMatch(/^---\nname: ventu-conditions\n/);

    const actualSha256 = crypto.createHash('sha256').update(skillBytes).digest('hex');
    expect(skill?.digest).toBe(`sha256:${actualSha256}`);
  });

  it('public/.well-known/assetlinks.json permanece intacto (TWA Play App Signing)', () => {
    const filePath = path.join(WELL_KNOWN_DIR, 'assetlinks.json');
    const statements = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<{
      target?: {
        namespace?: string;
        package_name?: string;
        sha256_cert_fingerprints?: string[];
      };
    }>;

    expect(Array.isArray(statements)).toBe(true);
    expect(statements.length).toBeGreaterThan(0);

    const target = statements[0]?.target;
    expect(target?.namespace).toBe('android_app');
    expect(target?.package_name).toBe('surf.ventu.twa');
    expect(target?.sha256_cert_fingerprints).toHaveLength(2);
    for (const fp of target?.sha256_cert_fingerprints ?? []) {
      expect(fp).toMatch(/^([A-F0-9]{2}:){31}[A-F0-9]{2}$/);
    }
  });
});
