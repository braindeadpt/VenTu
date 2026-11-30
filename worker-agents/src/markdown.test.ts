import { describe, expect, it } from 'vitest';
import fixture from '../test-fixtures/page.html?raw';
import { buildFrontmatter, convertHtmlToMarkdown, extractJsonLd, extractMainSubtree } from './markdown';

describe('HTML → Markdown conversion', () => {
  it('extracts the balanced main subtree', () => {
    const subtree = extractMainSubtree(fixture);
    expect(subtree).toContain('<main id="main-content">');
    expect(subtree).not.toContain('<footer>');
    expect(subtree).not.toContain('<head>');
  });

  it('extracts JSON-LD without stripping it as a normal script', () => {
    expect(extractJsonLd(fixture)).toEqual([
      '{"@context":"https://schema.org","@type":"Beach","name":"Carcavelos"}',
    ]);
  });

  it('builds Cloudflare-shaped YAML frontmatter with the agent block', () => {
    const frontmatter = buildFrontmatter(fixture);
    expect(frontmatter).toMatch(/^---\nagent:\n/);
    expect(frontmatter).toContain('endpoint: "https://ventu.surf/.well-known/search?q={query}"');
    expect(frontmatter).toContain('method: "GET"');
    expect(frontmatter).toContain('description: "Condições de surf em Carcavelos."');
    expect(frontmatter).toContain('title: "Carcavelos — VenTu"');
    expect(frontmatter).toContain('image: "https://ventu.surf/og.png"');
    expect(frontmatter).toMatch(/---$/);
  });

  it('converts main content, strips chrome, preserves tables/links and appends JSON-LD', () => {
    const result = convertHtmlToMarkdown(fixture, 'https://ventu.surf/pt/spots/carcavelos/');
    expect(result.markdown).toContain('# Carcavelos');
    expect(result.markdown).toContain('**1.5 m**');
    expect(result.markdown).toContain('Score 8/10');
    expect(result.markdown).toContain('| Hora | Onda |');
    expect(result.markdown).toContain('| 10:00 | 1.5 m |');
    expect(result.markdown).toContain('[Ver spot](https://ventu.surf/pt/spots/carcavelos/)');
    expect(result.markdown).toContain('```json\n{"@context":"https://schema.org"');
    expect(result.markdown).not.toContain('Site navigation header');
    expect(result.markdown).not.toContain('Footer links');
    expect(result.markdown).not.toContain('secret hidden chrome');
    expect(result.markdown).not.toContain('window.tracking');
    expect(result.markdown).not.toContain('<svg');
  });
});
