import { describe, expect, it } from 'vitest';
import fixture from '../test-fixtures/page.html?raw';
import { buildFrontmatter, convertHtmlToMarkdown, extractJsonLd } from './markdown';

describe('HTML → Markdown conversion', () => {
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

  it('keeps main content inside a hidden React/Next streaming transport wrapper', () => {
    const html = `<!doctype html>
<html><body>
  <div hidden id="S:0"><main>
    <h1>Conteúdo real</h1>
    <div hidden>chrome interno escondido</div>
    <p>texto público</p>
  </main></div>
</body></html>`;

    const result = convertHtmlToMarkdown(html, 'https://ventu.surf/pt/');
    expect(result.markdown).toContain('# Conteúdo real');
    expect(result.markdown).toContain('texto público');
    expect(result.markdown).not.toContain('chrome interno escondido');
  });

  it('removes scripts and styles through the DOM parser, including malformed script end tags', () => {
    const newlineScriptEnd = '</script\nfoo>';
    const tabNewlineScriptEnd = '</script\t\n bar>';
    const html = `<!doctype html>
<html><body><main>
  <h1>Conteúdo seguro</h1>
  <script>alert(1)</script>
  <p>antes</p>
  <script>alert(2)${newlineScriptEnd}
  <p>depois</p>
  <script>alert(3)${tabNewlineScriptEnd}
  <style>.injected { color: red }</style>
  <p>fim</p>
</main></body></html>`;

    const result = convertHtmlToMarkdown(html, 'https://ventu.surf/pt/');
    expect(result.markdown).toContain('# Conteúdo seguro');
    expect(result.markdown).toContain('antes');
    expect(result.markdown).toContain('depois');
    expect(result.markdown).toContain('fim');
    expect(result.markdown).not.toContain('alert(1)');
    expect(result.markdown).not.toContain('alert(2)');
    expect(result.markdown).not.toContain('alert(3)');
    expect(result.markdown).not.toContain('.injected');
    expect(result.markdown).not.toContain('<script');
    expect(result.markdown).not.toContain('<style');
  });
});
