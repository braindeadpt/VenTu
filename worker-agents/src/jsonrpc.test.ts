import { describe, expect, it } from 'vitest';
import { parseJsonRpcMessage } from './jsonrpc';
import { acceptsMarkdown, isMarkdownPagePath } from './routing';

describe('parseJsonRpcMessage', () => {
  it('parses a request with string id and params', () => {
    expect(parseJsonRpcMessage({ jsonrpc: '2.0', id: 'abc', method: 'tools/list', params: {} })).toMatchObject({
      kind: 'request',
      id: 'abc',
      method: 'tools/list',
    });
  });

  it('parses a notification when id is absent', () => {
    expect(parseJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toMatchObject({
      kind: 'notification',
      method: 'notifications/initialized',
    });
  });

  it.each([
    [{ method: 'tools/list' }, 'jsonrpc'],
    [{ jsonrpc: '2.0', id: 1 }, 'method'],
    ['not-an-object', 'object'],
    [{ jsonrpc: '2.0', id: 1.5, method: 'x' }, 'id'],
  ])('rejects invalid input %#', (input, reasonPart) => {
    const parsed = parseJsonRpcMessage(input);
    expect(parsed.kind).toBe('invalid');
    if (parsed.kind === 'invalid') expect(parsed.reason).toContain(reasonPart);
  });
});

describe('acceptsMarkdown', () => {
  it('accepts text/markdown with and without parameters', () => {
    expect(acceptsMarkdown('text/markdown')).toBe(true);
    expect(acceptsMarkdown('text/html, text/markdown;q=0.8, */*;q=0.1')).toBe(true);
  });

  it('does not accept q=0, wildcard-only, or missing header', () => {
    expect(acceptsMarkdown('text/markdown;q=0')).toBe(false);
    expect(acceptsMarkdown('text/html, */*')).toBe(false);
    expect(acceptsMarkdown(null)).toBe(false);
  });
});

describe('isMarkdownPagePath', () => {
  it('accepts extensionless site pages', () => {
    expect(isMarkdownPagePath('/')).toBe(true);
    expect(isMarkdownPagePath('/pt/')).toBe(true);
    expect(isMarkdownPagePath('/pt/spots/carcavelos/')).toBe(true);
  });

  it('rejects data, well-known, next assets, files and mcp', () => {
    for (const path of [
      '/data/conditions.json',
      '/.well-known/assetlinks.json',
      '/.well-known/api-catalog',
      '/_next/static/chunk.js',
      '/sitemap.xml',
      '/manifest.json',
      '/mcp',
      '/mcp/server-card',
    ]) {
      expect(isMarkdownPagePath(path)).toBe(false);
    }
  });
});
