import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { jsonLdHtml } from '../jsonLd';
import { buildOrganizationJsonLd, buildSpotJsonLd } from '../seo';
import { getSpotBySlug } from '../spots';
import { locales } from '../i18n';

describe('jsonLdHtml (H1 — JSON-LD script breakout)', () => {
  it('neutralises a </script> breakout while staying valid JSON', () => {
    const payload = { headline: '</script><img src=x onerror=alert(1)>' };
    const html = jsonLdHtml(payload);

    expect(html).not.toContain('<');
    expect(html).not.toContain('>');
    // Still parses back to the original string — search engines keep working.
    expect(JSON.parse(html)).toEqual(payload);
  });

  it('escapes every HTML-significant character, including & and raw >', () => {
    const payload = { description: 'a & b < c > d "quoted" </script>' };
    const html = jsonLdHtml(payload);

    expect(html).not.toMatch(/[<>&]/);
    expect(JSON.parse(html)).toEqual(payload);
  });

  it('handles arrays (layout renders a JSON-LD array) and nested objects', () => {
    const payload = [
      { '@type': 'WebApplication', name: '</script><script>alert(2)</script>' },
      { '@type': 'Organization', name: 'VenTu & Friends' },
    ];
    const html = jsonLdHtml(payload);

    expect(html).not.toMatch(/[<>&]/);
    expect(JSON.parse(html)).toEqual(payload);
  });

  it('round-trips plain data unchanged apart from escaping', () => {
    expect(JSON.parse(jsonLdHtml({ ok: true, n: 42, s: 'Nazaré' }))).toEqual({
      ok: true,
      n: 42,
      s: 'Nazaré',
    });
  });
});

describe('buildOrganizationJsonLd — sinais canónicos da organização', () => {
  it('inclui identidade, descrição, contacto e logo raster quadrado', () => {
    const org = buildOrganizationJsonLd('pt');

    expect(org).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'VenTu',
      url: 'https://ventu.surf',
      logo: 'https://ventu.surf/icon-512.png',
      email: 'contacto@ventu.surf',
    });
    expect(org.description).toContain('Portugal');
    expect(org.description.length).toBeGreaterThan(40);
    expect(org.sameAs).toEqual(['https://github.com/braindeadpt/ventu']);
  });

  it('localiza a descrição nos cinco locales suportados', () => {
    const descriptions = locales.map((locale) => buildOrganizationJsonLd(locale).description);

    expect(new Set(descriptions).size).toBe(locales.length);
    for (const description of descriptions) {
      expect(description).toContain('Portugal');
    }
  });

  it('o logo declarado e gerado no build para o static export', () => {
    // icon-512.png e artefacto gerado por scripts/generate-favicons.mjs a partir
    // de public/apple-touch-icon.svg — nao e tracked nem existe antes do build.
    // A garantia honesta: a fonte existe E o gerador produz o ficheiro declarado.
    const logoPathname = new URL(buildOrganizationJsonLd('pt').logo).pathname.replace(/^\/+/, '');
    const sourceSvg = path.join(process.cwd(), 'public', 'apple-touch-icon.svg');
    const generator = fs.readFileSync(path.join(process.cwd(), 'scripts', 'generate-favicons.mjs'), 'utf8');

    expect(fs.existsSync(sourceSvg)).toBe(true);
    expect(generator).toContain(logoPathname);
  });
});

describe('buildSpotJsonLd — @type geográfico (#457)', () => {
  const base = {
    locale: 'pt' as const,
    spotName: 'Spot',
    regionName: 'Região',
  };
  const placeOf = (input: Parameters<typeof buildSpotJsonLd>[0]) =>
    (buildSpotJsonLd(input)['@graph'] as Record<string, unknown>[])[0];

  it('spot de costa é Beach + SportsActivityLocation', () => {
    expect(placeOf({ ...base, slug: 'guincho', spotType: 'surf' })['@type']).toEqual([
      'Beach',
      'SportsActivityLocation',
    ]);
  });

  it('marina costeira não é Beach (modalidade foil não implica praia)', () => {
    expect(
      placeOf({ ...base, slug: 'marina-afurada-foil', spotType: 'foil' })['@type'],
    ).toBe('SportsActivityLocation');
  });

  it('água interior nunca é Beach (cable parks, lagoas, albufeiras)', () => {
    expect(
      placeOf({ ...base, slug: 'alqueva', spotType: 'wakeboard', inlandWater: true })['@type'],
    ).toBe('SportsActivityLocation');
  });

  it('a flag aguaInterior chega do catálogo gerado (murtosa — kitesurf no cais)', () => {
    // Murtosa é kitesurf mas água interior: prova que a classificação é
    // geográfica (flag do catálogo) e não derivada da modalidade.
    expect(getSpotBySlug('murtosa')?.aguaInterior).toBe(true);
  });
});
