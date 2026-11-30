# ventu-agents

Worker Cloudflare separado para agentes: endpoint MCP em `/mcp` e negociação de conteúdo HTML → Markdown nas páginas públicas de `ventu.surf`.

> **Não confundir com `worker/`** (`ventu-observations`). Este diretório é um Worker novo (`ventu-agents`) e não altera nem partilha o pipeline de observações.

## Arquitetura

`src/index.ts` é propositadamente muito pequeno e faz apenas classificação interna:

1. `/mcp` e `/mcp/server-card` → MCP;
2. `GET` de páginas sem extensão com `Accept: text/markdown` → conversão Markdown;
3. **tudo o resto → passthrough exato** (`return fetch(request)`), sem cópias nem reescrita.

O passthrough abrange `/data/*`, `/.well-known/*` (incluindo `assetlinks.json` do TWA Android), `/_next/*`, imagens, manifestos, ficheiros com extensão e qualquer método não idempotente. O Worker não inventa conteúdo e não transforma assets.

## MCP Streamable HTTP

Endpoint público planeado: `https://ventu.surf/mcp`.

- Métodos: `POST` para JSON-RPC, `GET` para health/info, `OPTIONS` para CORS.
- Respostas `POST`: um objeto JSON-RPC `application/json` por pedido (não SSE).
- `Origin` de browser é validado conforme o aviso de segurança do transporte: same-origin ou ausente passa; origens externas recebem `403` (clientes MCP normais não-browser não enviam `Origin`).
- `MCP-Protocol-Version` presente mas não suportado/malformado é rejeitado com HTTP `400`; ausência é tolerada porque o servidor é stateless e clientes simples/health checks não passam por uma sessão.
- Clientes conformes enviam uma mensagem JSON-RPC por POST; batches são tolerados como extensão leniente até 10 mensagens e pedidos compostos só por notificações devolvem `202` sem corpo. O corpo JSON está limitado a 64 KiB.
- Erros de protocolo usam JSON-RPC (`-32700`, `-32600`, `-32601`, `-32602`, `-32603`).
- Erros de domínio de ferramentas (por exemplo slug desconhecido mas bem formado) são `CallToolResult` com `isError: true`, conforme MCP.
- Versões negociadas: `2025-11-25` (preferida), `2025-06-18`, `2025-03-26`.
  - O ramo 2026 removeu o handshake `initialize` exigido neste trabalho e reorganizou o transporte; por isso a implementação é deliberadamente compatível com o eixo 2025 inicializável.
  - `GET` com `Accept: text/event-stream` devolve `405`: embora a revisão 2025-11-25 use GET para streams SSE, o requisito explícito do produto era um GET de health/info. Esta é uma limitação conhecida para clientes que exijam stream SSE.

### Tools v1

| Tool | Input | Fonte |
|---|---|---|
| `list_spots` | `{}` | `/data/spots-lite.json` (slug, nome PT/EN, região PT/EN, `lat`, `lon`) |
| `get_conditions` | `{ spot }` | `/data/conditions.json` (apenas o slug pedido) |
| `get_forecast` | `{ spot, days?: 1-10 }` | `/data/forecasts/<slug>.json` |
| `get_dawn_patrol` | `{}` | `/data/dawn-patrol.json` |
| `get_news` | `{}` | `/data/news.json` |

Outputs são `content: [{ type: "text", text: markdown }]`. `get_conditions` apresenta `notaV6` na escala pública `/10` e explica explicitamente que `null` é noite/falta de dados, não zero operacional.

Validação:

- `spot`: string obrigatória, máximo 80 chars, apenas `[a-z0-9-]` e sem `--`.
- `days`: inteiro; valores válidos são clampeados para `1..10`; tipos errados são `-32602`.
- Argumentos extras rejeitados (`additionalProperties` lógico, porque JSON Schema pode ser ignorado por clientes).

### Cache edge

`data.ts` usa Cache API com chaves determinísticas `https://cache.local/ventu-agents/data/v1/<url>`. TTLs por endpoint:

- `spots-lite`: 1h
- `conditions`: 5min
- `forecast`: 30min
- `dawn-patrol`/`news`: 1h

Isto é cache por colo/PoP, não replicação global. Em cada miss faz self-fetch HTTP a `DATA_ORIGIN` (`https://ventu.surf`) e só cacheia `200` JSON parseável. Respostas inválidas propagam um erro limpo sem cachear falha transitória.

## HTML → Markdown

Ativado apenas quando:

- método `GET` (`HEAD` continua passthrough exato);
- path é página sem extensão e não está nas zonas excluídas;
- `Accept` contém `text/markdown` com `q != 0` (`*/*` sozinho não chega).

Fluxo:

1. Faz fetch da página pública preservando path, query, método e headers não sensíveis. O host é canonicalizado para `DATA_ORIGIN`; em produção é exatamente o mesmo host e em `wrangler dev` evita recursão em `127.0.0.1`. `Cookie`, `Authorization` e `Proxy-Authorization` são removidos porque a origem é estática/pública e a representação convertida é cacheável por URL+Accept.
2. Não converte se não for `200` ou `text/html`, nem se a origem marcar a resposta como `private`/`no-store`, emitir `Set-Cookie`, ou variar por qualquer header que não `Accept-Encoding`.
3. Limite de segurança: 1,5 MiB de HTML (resposta normal da home ~700 KiB).
4. Parseia o documento uma vez com Domino e seleciona `<main>` real. Se não existir, usa body/documento; `<main>` transportado em carriers `hidden` do streaming do Next/React é içado antes da limpeza.
5. Remove como nós DOM `script`, `style`, `nav`, `header`, `footer`, `svg`, `[hidden]`, `noscript`, template e elementos ARIA-hidden.
6. Extrai JSON-LD antes da remoção e acrescenta todos os blocos num único fenced block ` ```json` no fim.
7. Converte com Turndown + GFM sobre DOM real fornecido por `@mixmark-io/domino` (workerd não tem `DOMParser`).
8. Resolve URLs relativos contra a URL pública (`https://ventu.surf/...`), mesmo em dev.
9. Responde `text/markdown; charset=utf-8`, `Vary` inclui `Accept`, sem `ETag`/`Last-Modified`/`Content-Length` herdados do HTML.

### YAML frontmatter

A forma segue o contrato documentado pela Cloudflare:

```yaml
---
agent:
  instructions: "Use this search API ..."
  endpoint: "https://ventu.surf/.well-known/search?q={query}"
  method: "GET"
  documentation: "https://developers.cloudflare.com/ai-search/how-to/search-for-agents/"
description: "..."
title: "..."
image: "..."
---
```

`title` vem de `<meta name="title">` com fallback para `og:title`; `description` vem de `<meta name="description">` com fallback para `og:description`; `image` vem de `og:image`. Campos ausentes são omitidos. Valores YAML estão entre aspas duplas escapadas porque podem conter `:` ou `#`.

**Limitação importante:** `/.well-known/search` depende de Cloudflare Search for Agents estar ativo na zona. O Worker não implementa esse endpoint. O bloco `agent:` é incluído porque o requisito era seguir a spec Markdown for Agents, mas é uma declaração ineficaz até a feature existir/estar habilitada na zona.

### Tokens e headers removidos pela Cloudflare

`x-markdown-tokens` e `x-original-tokens` **não** são emitidos. A documentação/changelog atual da Cloudflare indica que estes headers foram removidos em 2026-10-09; implementá-los seria inventar uma API já retirada.

### Cache Markdown

Chave: `https://cache.local/ventu-agents/markdown?v=2&u=<url>&a=<Accept normalizado>`. TTL default 600s (`MARKDOWN_CACHE_TTL_SECONDS`). A resposta cacheada é devolvida sem headers sintéticos de debug para se manter indistinguível da resposta fresca.

## Descoberta

- `/mcp/server-card` — SEP-2127 canónico, media type `application/mcp-server-card+json`. O `$schema` usa a URL canónica reservada pela especificação; no momento da implementação essa URL ainda devolvia 404 no host estático (a publicação está pendente upstream), mas o documento valida contra o `schema.json` oficial do repositório `modelcontextprotocol/ext-server-card`.
- `/.well-known/mcp/server-card.json` — artefacto estático pedido para compatibilidade legacy/SEP-1649. É propositadamente híbrido: campos flat SEP-2127 + `serverInfo`/`transport`/`capabilities` para scanners antigos. É necessário manter os dois sincronizados ao mudar versão/protocolo.
- `/.well-known/api-catalog` — linkset RFC 9727 com anchor `https://ventu.surf/mcp`, `service-desc` para o server card e `service-doc` para `/en/fontes/`.
- `/.well-known/ai-catalog.json` — AI Catalog moderno da especificação Server Card, apontando para o card canónico `/mcp/server-card`.
- `/.well-known/assetlinks.json` permanece intocável e passthrough.

## Configuração

`wrangler.toml`:

```toml
name = "ventu-agents"
main = "src/index.ts"
compatibility_date = "2026-06-01"
workers_dev = false

# Staged activation examples (must stay top-level, before [vars]):
# routes = [
#   { pattern = "ventu.surf/mcp*", zone_name = "ventu.surf" }
# ]
# routes = [
#   { pattern = "ventu.surf/*", zone_name = "ventu.surf" }
# ]

[vars]
DATA_ORIGIN = "https://ventu.surf"
MARKDOWN_CACHE_TTL_SECONDS = "600"
```

`workers_dev = false` evita exposição acidental em `*.workers.dev`. O plano definitivo precisa de `ventu.surf/*` porque Markdown é content negotiation nas próprias páginas; uma rota apenas `ventu.surf/mcp` não vê `/pt/` nem `/en/`.

## Ordem de ativação e rollback

1. Deploy do Worker sem routes não altera tráfego.
2. Ativar primeiro `ventu.surf/mcp*` no dashboard e validar MCP + server card.
3. Só depois ativar `ventu.surf/*`.
4. Rollback: remover/desativar a route `ventu.surf/*` no dashboard. O tráfego volta imediatamente ao GitHub Pages; não é preciso novo deploy.
5. Se a route MCP estiver boa mas a conversão falhar, manter `/mcp*` e remover apenas `/*`.

## Riscos operacionais

- **Passthrough:** mesmo passthrough consome invocações de Worker em todas as rotas. No free plan o limite é 100.000 requests/dia. Páginas HTML são poucas, mas assets e bots podem aumentar muito o volume.
- **HTML grande:** home ~700 KiB; conversão é deliberadamente limitada a 1,5 MiB. O documento é parseado uma vez com Domino (sem sanitização por regex) e só o `<main>` limpo é passado ao Turndown.
- **CPU/bundle:** Turndown/domino correm em workerd; validado com `wrangler dev`, mas deve ser medido no dashboard após ativação. `wrangler deploy --dry-run` reporta ~628 KiB total / ~117 KiB gzip.
- **Cache por colo:** eficaz para tráfego repetido, não garante dedupe global.
- **Self-fetch:** fetch same-zone não reentra no mesmo Worker route nas condições normais da Cloudflare. Não criar hostnames alternativos que também correspondam à route.
- **Coordenadas em produção:** `spots-lite.json` só passa a ter `lat`/`lon` quando este PR/site data deploy estiver live. Durante a janela de rollout `list_spots` faz fallback a `spots-index.json`; só mostra `—` se ambos os feeds falharem para um spot.
- **Search for Agents:** bloco `agent:` não torna `/.well-known/search` real sem a feature Cloudflare ativa.

## Desenvolvimento

```powershell
cd worker-agents
npm ci
npm run typecheck
npm test
npx wrangler dev --port 8787
```

Smoke tests:

```powershell
curl.exe -X POST http://127.0.0.1:8787/mcp `
  -H "Content-Type: application/json" `
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'

curl.exe http://127.0.0.1:8787/pt/ -H "Accept: text/markdown" -o page.md
```

`DATA_ORIGIN` pode ser alterado em `.dev.vars` local para testar outra origem estática, mas o valor de produção deve continuar `https://ventu.surf`.

## Deploy (manual, fora deste PR)

Não fazer deploy automático a partir desta branch. Quando aprovado:

```powershell
cd worker-agents
npx wrangler deploy
```

Depois configurar routes no dashboard na ordem acima.
