const FILE_EXTENSION_RE = /\.[a-z0-9]{1,16}$/i;

/** True only for extensionless page paths eligible for markdown negotiation. */
export function isMarkdownPagePath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  if (path.startsWith('/data/')) return false;
  if (path.startsWith('/.well-known/')) return false;
  if (path.startsWith('/_next/')) return false;
  if (path.startsWith('/api/')) return false;
  if (path === '/mcp' || path.startsWith('/mcp/')) return false;
  return !FILE_EXTENSION_RE.test(path);
}

/** Parses Accept enough to honor q=0 while following the requested "contains text/markdown" rule. */
export function acceptsMarkdown(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  for (const item of acceptHeader.split(',')) {
    const parts = item.split(';').map((part) => part.trim());
    if (parts[0]?.toLowerCase() !== 'text/markdown') continue;
    let q = 1;
    for (const parameter of parts.slice(1)) {
      const [key, value] = parameter.split('=').map((part) => part.trim());
      if (key.toLowerCase() === 'q') {
        const parsed = Number.parseFloat(value);
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (q > 0) return true;
  }
  return false;
}
