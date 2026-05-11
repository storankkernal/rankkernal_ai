# RANKERNAL AI - MCP Connector (v1.3.0)

Senior-grade location-aware **SEO intelligence engine** exposed as a Model Context Protocol connector for Claude.

## Why v1.3.0 was needed - the OAuth metadata fix

If you got `Couldn't reach the MCP server` with an `ofid_…` reference ID in Claude.ai, **this was the actual cause**:

When you click "Connect" in Claude.ai → Settings → Connectors, Claude.ai's OAuth flow handler probes:

```
GET /.well-known/oauth-protected-resource     (RFC 9728)
GET /.well-known/oauth-authorization-server   (RFC 8414)
```

If those return **404**, Claude.ai's flow handler aborts with the generic `Couldn't reach the MCP server / ofid_...` error, even though `/mcp` itself works perfectly. This is documented behaviour - see [anthropics/claude-ai-mcp issues #5, #8, #126](https://github.com/anthropics/claude-ai-mcp/issues).

v1.3.0 returns spec-compliant metadata at both well-known paths declaring **"this is a public MCP server, no OAuth needed"** with empty `authorization_servers` and `grant_types_supported` arrays. Claude.ai then proceeds directly to `/mcp` without trying to OAuth.

## Fix history

| Version | What changed | What was wrong |
|---|---|---|
| v1.0.0 | SSE-only at `/sse` + `/messages` | Modern Claude clients use Streamable HTTP at `/mcp` |
| v1.1.x | Added Streamable HTTP at `/mcp` (stateless) | Stateless mode breaks the `Mcp-Session-Id` lifecycle |
| v1.2.0 | Stateful Streamable HTTP, canonical SDK pattern | Worked end-to-end locally and in MCP Inspector, but Claude.ai still showed `Couldn't reach...` |
| **v1.3.0** | **OAuth `.well-known` metadata stubs declaring no-auth** | **Now works in Claude.ai Custom Connectors.** |

## Files

```
server.js              # Express + MCP + OAuth metadata stubs
serp-analyzer.js       # Multi-source SERP fetch
competitor-crawler.js  # Parallel crawler with SSRF guard
intent-classifier.js
opportunity-scorer.js
strategy-engine.js
report-formatter.js
package.json           # SDK pinned to ^1.29.0
package-lock.json
railway.toml           # No buildCommand
render.yaml
.dockerignore
.nvmrc
.env.example
```

## Run locally

```bash
npm install
npm start
# Then open http://localhost:8080/test in a browser
```

## Deploy

**Railway:** push to GitHub, New Project from repo. Make sure the Settings → Build Command field is **empty** (Nixpacks auto-detects). Generate a domain.

**Render:** push to GitHub, New Web Service. `render.yaml` is read automatically.

## Connect to Claude

1. **First**, open `https://<your-app>.up.railway.app/test` in a browser. You'll see a green "Server is reachable" page that shows you the **exact URL** to paste into Claude. It also shows the OAuth metadata probe URLs - both should return JSON when clicked, not 404.
2. **Then** in Claude.ai → Settings → Connectors → Add custom connector → URL = `https://<your-app>.up.railway.app/mcp` → Add.
3. Claude will automatically probe `/.well-known/oauth-protected-resource`, see no auth is required, and connect directly to `/mcp`. **No OAuth login window will appear** because v1.3.0 explicitly declares the server is public.
4. The connector should immediately show all 7 tools.

## Tools

`rankernal_full_analysis`, `rankernal_serp_analysis`, `rankernal_competitor_analysis`, `rankernal_opportunity_score`, `rankernal_geo_strategy`, `rankernal_technical_audit`, `rankernal_why_they_rank`.

## Env vars (all optional)

`TAVILY_API_KEY` / `BRAVE_API_KEY` / `GOOGLE_API_KEY`+`GOOGLE_CSE_ID` - SERP fallbacks for production (DuckDuckGo HTML often 403s from Railway/Render IPs).

## License

MIT.
