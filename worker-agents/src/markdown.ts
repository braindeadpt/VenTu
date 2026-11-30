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
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): DominoElement | null;
  querySelectorAll(selector: string): ArrayLike<DominoElement>;
}

interface DominoDocument {
  body?: DominoElement | null;
  documentElement?: DominoElement | null;
  querySelector(selector: string): DominoElement | null;
}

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

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
  };
  return value.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (entity, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return named[lower] ?? entity;
  });
}

function parseAttributes(input: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input))) {
    attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Extracts the meta fields defined by Cloudflare Markdown for Agents. */
export function extractMetaFields(html: string): Record<'title' | 'description' | 'image', string | undefined> {
  const values: Record<string, string> = {};
  const metaRe = /<meta\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRe.exec(html))) {
    const attrs = parseAttributes(match[1]);
    const key = (attrs.name ?? attrs.property ?? '').toLowerCase();
    const content = collapse(attrs.content ?? '');
    if (!content) continue;
    if (!(key in values)) values[key] = content;
  }

  return {
    title: values.title ?? values['og:title'],
    description: values.description ?? values['og:description'],
    image: values['og:image'],
  };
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
export function buildFrontmatter(html: string): string {
  const meta = extractMetaFields(html);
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

/** Extracts JSON-LD script bodies before all scripts are stripped. */
export function extractJsonLd(html: string): string[] {
  const blocks: string[] = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(html))) {
    const attrs = parseAttributes(match[1]);
    if ((attrs.type ?? '').toLowerCase() !== 'application/ld+json') continue;
    const body = match[2].trim();
    if (body) blocks.push(body);
  }
  return blocks;
}

function stripScriptsAndStyles(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
}

/** Returns the first balanced <main> subtree when one exists. */
export function extractMainSubtree(html: string): string {
  const open = /<main\b[^>]*>/i.exec(html);
  if (!open) return html;

  const tagRe = /<(\/?)main\b[^>]*>/gi;
  tagRe.lastIndex = open.index + open[0].length;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html))) {
    if (match[1]) depth -= 1;
    else depth += 1;
    if (depth === 0) {
      return html.slice(open.index, match.index + match[0].length);
    }
  }
  return html.slice(open.index);
}

function removeAll(root: DominoElement, selector: string): void {
  const nodes = Array.from(root.querySelectorAll(selector));
  for (const node of nodes) {
    node.parentNode?.removeChild(node);
  }
}

function extractBaseHref(html: string, pageUrl: string): string {
  const match = /<base\b([^>]*)>/i.exec(html);
  if (!match) return pageUrl;
  const href = parseAttributes(match[1]).href;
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
  const jsonLd = extractJsonLd(html);
  const baseUrl = extractBaseHref(html, pageUrl);
  const withoutScripts = stripScriptsAndStyles(html);
  const subtree = extractMainSubtree(withoutScripts);
  const document = createDocument(subtree, true) as DominoDocument;
  const main = document.querySelector('main');
  const root = main ?? document.body ?? document.documentElement;
  if (!root) {
    return { markdown: '', frontmatter: buildFrontmatter(html), jsonLd, bodyMarkdown: '' };
  }

  // Remove non-content chrome in the DOM (the regex pass above is only a
  // size/CPU optimization; this is the semantic cleanup required by the spec).
  removeAll(root, 'script');
  removeAll(root, 'style');
  removeAll(root, 'nav');
  removeAll(root, 'footer');
  removeAll(root, 'header');
  removeAll(root, '[hidden]');
  removeAll(root, '[aria-hidden="true"]');
  removeAll(root, 'noscript');
  removeAll(root, 'template');
  removeAll(root, 'svg');
  resolveRelativeUrls(root, baseUrl);

  const bodyMarkdown = cleanWhitespace(turndown.turndown(root));
  const frontmatter = buildFrontmatter(html);
  let markdown = `${frontmatter}\n\n${bodyMarkdown.trimEnd()}\n`;
  if (jsonLd.length) {
    markdown += `\n\`\`\`json\n${jsonLd.join('\n')}\n\`\`\`\n`;
  }

  return { markdown, frontmatter, jsonLd, bodyMarkdown };
}
