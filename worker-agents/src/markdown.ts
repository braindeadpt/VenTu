import { createDocument } from '@mixmark-io/domino';
import TurndownService from 'turndown/lib/turndown.browser.es.js';
import { gfm } from 'turndown-plugin-gfm';
import { SITE_ORIGIN } from './config';

const AGENT_INSTRUCTIONS =
  'Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown.';
const AGENT_ENDPOINT = `${SITE_ORIGIN}/.well-known/search?q={query}`;
const AGENT_DOCUMENTATION = 'https://developers.cloudflare.com/ai-search/how-to/search-for-agents/';

interface DominoElement {
  parentNode: { removeChild(node: unknown): unknown } | null;
  textContent?: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
  appendChild(node: DominoElement): unknown;
  querySelector(selector: string): DominoElement | null;
  querySelectorAll(selector: string): ArrayLike<DominoElement>;
}

interface DominoDocument {
  body?: DominoElement | null;
  documentElement?: DominoElement | null;
  querySelector(selector: string): DominoElement | null;
  querySelectorAll(selector: string): ArrayLike<DominoElement>;
}

const NON_CONTENT_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'nav',
  'footer',
  'header',
  '[hidden]',
  '[aria-hidden="true"]',
] as const;

const turndown = new TurndownService({
  headingStyle: 'atx',
  hr: '---',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  fence: '```',
  emDelimiter: '*',
  strongDelimiter: '**',
  linkStyle: 'inlined',
});
turndown.use(gfm);

function parseHtml(html: string): DominoDocument {
  return createDocument(html, true) as DominoDocument;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function extractMetaFieldsFromDocument(
  document: DominoDocument,
): Record<'title' | 'description' | 'image', string | undefined> {
  const values: Record<string, string> = {};
  for (const meta of Array.from(document.querySelectorAll('meta'))) {
    const key = (meta.getAttribute('name') ?? meta.getAttribute('property') ?? '').toLowerCase();
    const content = collapse(meta.getAttribute('content') ?? '');
    if (!key || !content) continue;
    if (!(key in values)) values[key] = content;
  }

  return {
    title: values.title ?? values['og:title'],
    description: values.description ?? values['og:description'],
    image: values['og:image'],
  };
}

/** Extracts the meta fields defined by Cloudflare Markdown for Agents. */
export function extractMetaFields(html: string): Record<'title' | 'description' | 'image', string | undefined> {
  return extractMetaFieldsFromDocument(parseHtml(html));
}

function yamlString(value: string): string {
  // JSON string syntax is valid YAML double-quoted scalar syntax for these
  // one-line values and handles quotes, backslashes and control characters.
  return JSON.stringify(collapse(value));
}

/**
 * Builds the Cloudflare-compatible YAML frontmatter. The agent block is always
 * emitted because this worker itself provides the discovery representation;
 * title/description/image follow the documented meta-tag fallbacks.
 */
function buildFrontmatterFromDocument(document: DominoDocument): string {
  const meta = extractMetaFieldsFromDocument(document);
  const lines = ['---', 'agent:'];
  lines.push(`  instructions: ${yamlString(AGENT_INSTRUCTIONS)}`);
  lines.push(`  endpoint: ${yamlString(AGENT_ENDPOINT)}`);
  lines.push('  method: "GET"');
  lines.push(`  documentation: ${yamlString(AGENT_DOCUMENTATION)}`);
  if (meta.description) lines.push(`description: ${yamlString(meta.description)}`);
  if (meta.title) lines.push(`title: ${yamlString(meta.title)}`);
  if (meta.image) lines.push(`image: ${yamlString(meta.image)}`);
  lines.push('---');
  return lines.join('\n');
}

export function buildFrontmatter(html: string): string {
  return buildFrontmatterFromDocument(parseHtml(html));
}

function extractJsonLdFromDocument(document: DominoDocument): string[] {
  const blocks: string[] = [];
  for (const script of Array.from(document.querySelectorAll('script'))) {
    const type = collapse(script.getAttribute('type') ?? '').toLowerCase();
    if (type !== 'application/ld+json') continue;
    const body = (script.textContent ?? '').trim();
    if (body) blocks.push(body);
  }
  return blocks;
}

/** Extracts JSON-LD script bodies before all scripts are removed from the DOM. */
export function extractJsonLd(html: string): string[] {
  return extractJsonLdFromDocument(parseHtml(html));
}

function removeAll(root: DominoDocument | DominoElement, selector: string): void {
  const nodes = Array.from(root.querySelectorAll(selector));
  for (const node of nodes) node.remove();
}

/**
 * React/Next streaming places the real streamed subtree in a hidden carrier
 * such as <div hidden id="S:0">; runtime scripts later move it into the visible
 * document. Hoist only main elements from those framework carriers before the
 * semantic hidden-content cleanup, or static exports would lose their actual
 * page body. Ordinary hidden content is still removed below.
 */
function hoistStreamingCarrierMains(document: DominoDocument): void {
  const body = document.body;
  if (!body) return;
  for (const carrier of Array.from(document.querySelectorAll('div[hidden]'))) {
    const id = carrier.getAttribute('id') ?? '';
    if (!id.startsWith('S:')) continue;
    for (const main of Array.from(carrier.querySelectorAll('main'))) {
      main.parentNode?.removeChild(main);
      body.appendChild(main);
    }
  }
}

function extractBaseHref(document: DominoDocument, pageUrl: string): string {
  const base = document.querySelector('base');
  const href = base?.getAttribute('href');
  if (!href) return pageUrl;
  try {
    return new URL(href, pageUrl).href;
  } catch {
    return pageUrl;
  }
}

function resolveRelativeUrls(root: DominoElement, baseUrl: string): void {
  const resolve = (value: string | null): string | null => {
    if (!value || value.trim() === '') return value;
    try {
      return new URL(value, baseUrl).href;
    } catch {
      return value;
    }
  };

  for (const element of Array.from(root.querySelectorAll('a[href]'))) {
    const resolved = resolve(element.getAttribute('href'));
    if (resolved) element.setAttribute('href', resolved);
  }
  for (const element of Array.from(root.querySelectorAll('img[src]'))) {
    const resolved = resolve(element.getAttribute('src'));
    if (resolved) element.setAttribute('src', resolved);
  }
}

function cleanWhitespace(markdown: string): string {
  return `${markdown.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export interface MarkdownConversion {
  markdown: string;
  frontmatter: string;
  jsonLd: string[];
  bodyMarkdown: string;
}

/** Converts one HTML page to the Markdown-for-Agents-compatible document. */
export function convertHtmlToMarkdown(html: string, pageUrl: string): MarkdownConversion {
  // Domino is a real HTML parser, so raw-text edge cases such as whitespace or
  // attributes in a closing </script> tag are tokenized according to the HTML
  // algorithm. Security cleanup is exclusively DOM node removal below; no
  // regular expression is used to sanitize untrusted markup.
  const document = parseHtml(html);
  const jsonLd = extractJsonLdFromDocument(document);
  const baseUrl = extractBaseHref(document, pageUrl);
  const frontmatter = buildFrontmatterFromDocument(document);

  hoistStreamingCarrierMains(document);
  for (const selector of NON_CONTENT_SELECTORS) removeAll(document, selector);

  const main = document.querySelector('main');
  const root = main ?? document.body ?? document.documentElement;
  if (!root) {
    return { markdown: '', frontmatter, jsonLd, bodyMarkdown: '' };
  }

  resolveRelativeUrls(root, baseUrl);

  const bodyMarkdown = cleanWhitespace(turndown.turndown(root));
  let markdown = `${frontmatter}\n\n${bodyMarkdown.trimEnd()}\n`;
  if (jsonLd.length) {
    markdown += `\n\`\`\`json\n${jsonLd.join('\n')}\n\`\`\`\n`;
  }

  return { markdown, frontmatter, jsonLd, bodyMarkdown };
}
