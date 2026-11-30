import { describe, expect, it } from 'vitest';
import { handleMcp } from './mcp';

const ENV = { DATA_ORIGIN: 'https://ventu.test' };

function rpc(body: unknown): Request {
  return new Request('https://ventu.surf/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('MCP Streamable HTTP endpoint', () => {
  it('initialize answers serverInfo, tools capability and negotiated protocol version', async () => {
    const response = await handleMcp(
      rpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
      }),
      ENV,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const body = (await response.json()) as { result?: Record<string, unknown>; error?: unknown };
    expect(body.error).toBeUndefined();
    expect(body.result).toMatchObject({
      protocolVersion: '2025-03-26',
      serverInfo: { name: 'ventu', version: '1.0.0' },
    });
    expect(body.result?.capabilities).toHaveProperty('tools');
  });

  it('tools/list exposes exactly the five v1 tools', async () => {
    const response = await handleMcp(rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), ENV);
    const body = (await response.json()) as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((tool) => tool.name)).toEqual([
      'list_spots',
      'get_conditions',
      'get_forecast',
      'get_dawn_patrol',
      'get_news',
    ]);
  });

  it('schema-invalid tools/call arguments become JSON-RPC -32602', async () => {
    const response = await handleMcp(
      rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_conditions', arguments: {} } }),
      ENV,
    );
    const body = (await response.json()) as { error?: { code: number; message: string } };
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain('spot');
  });

  it('rejects an unsupported MCP-Protocol-Version header with HTTP 400', async () => {
    const request = rpc({ jsonrpc: '2.0', id: 77, method: 'ping' });
    request.headers.set('MCP-Protocol-Version', '1900-01-01');
    const response = await handleMcp(request, ENV);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { data?: { supported?: string[] } } };
    expect(body.error?.data?.supported).toContain('2025-11-25');
  });

  it('notifications are accepted with 202 and no body', async () => {
    const response = await handleMcp(rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }), ENV);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });

  it('malformed JSON is a JSON-RPC parse error with HTTP 400', async () => {
    const response = await handleMcp(
      new Request('https://ventu.surf/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-json',
      }),
      ENV,
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { code: number } };
    expect(body.error?.code).toBe(-32700);
  });

  it('GET returns public health/info and OPTIONS answers preflight', async () => {
    const get = await handleMcp(new Request('https://ventu.surf/mcp'), ENV);
    expect(get.status).toBe(200);
    expect((await get.json()) as { ok: boolean }).toMatchObject({ ok: true, service: 'ventu-agents' });

    const options = await handleMcp(new Request('https://ventu.surf/mcp', { method: 'OPTIONS' }), ENV);
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe('*');
    expect(options.headers.get('access-control-allow-headers')).toContain('MCP-Protocol-Version');
  });

  it('rejects cross-origin browser requests but accepts same-origin/browserless clients', async () => {
    const cross = await handleMcp(
      new Request('https://ventu.surf/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 90, method: 'ping' }),
      }),
      ENV,
    );
    expect(cross.status).toBe(403);

    const same = await handleMcp(
      new Request('https://ventu.surf/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://ventu.surf' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 91, method: 'ping' }),
      }),
      ENV,
    );
    expect(same.status).toBe(200);
  });

  it('GET with SSE Accept is 405 because v1 is JSON-response only', async () => {
    const response = await handleMcp(
      new Request('https://ventu.surf/mcp', { headers: { Accept: 'text/event-stream' } }),
      ENV,
    );
    expect(response.status).toBe(405);
  });

  it('serves the canonical SEP-2127 server card under /mcp/server-card', async () => {
    const response = await handleMcp(new Request('https://ventu.surf/mcp/server-card'), ENV);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/mcp-server-card+json');
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.name).toBe('surf.ventu/conditions');
    expect(body).not.toHaveProperty('serverInfo');
    expect(body).not.toHaveProperty('capabilities');
  });

  it('rejects oversized JSON-RPC bodies before parsing them', async () => {
    const response = await handleMcp(
      new Request('https://ventu.surf/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: `{"padding":"${'x'.repeat(70 * 1024)}"}`,
      }),
      ENV,
    );
    expect(response.status).toBe(413);
    const body = (await response.json()) as { error?: { code: number; message: string } };
    expect(body.error?.code).toBe(-32600);
    expect(body.error?.message).toContain('64 KiB');
  });

  it('bounds JSON-RPC batch size before executing tool work', async () => {
    const batch = Array.from({ length: 11 }, (_, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method: 'ping',
    }));
    const response = await handleMcp(rpc(batch), ENV);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { code: number; message: string } };
    expect(body.error?.code).toBe(-32600);
    expect(body.error?.message).toContain('batch exceeds 10 messages');
  });
});
