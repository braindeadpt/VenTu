import type { Env } from './config';
import { handleMcp, isMcpPath } from './mcp';
import { handleMarkdownRequest } from './markdownResponse';
import { acceptsMarkdown, isMarkdownPagePath } from './routing';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (isMcpPath(url.pathname)) {
      return handleMcp(request, env, ctx);
    }

    if (
      request.method === 'GET' &&
      acceptsMarkdown(request.headers.get('accept')) &&
      isMarkdownPagePath(url.pathname)
    ) {
      return handleMarkdownRequest(request, env, ctx);
    }

    // Deliberately exact passthrough: this worker fronts the whole production
    // zone, and every non-agent request (including TWA assetlinks) must be
    // indistinguishable from the origin response.
    return fetch(request);
  },
} satisfies ExportedHandler<Env>;
