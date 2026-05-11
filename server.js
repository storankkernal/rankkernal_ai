// server.js
// =====================================================================
// RANKERNAL AI - MCP Connector (v1.3.0)
//
// Fix history:
//   v1.0.0 - SSE-only, broke on Claude.ai Custom Connectors
//   v1.1.x - Streamable HTTP added but stateless: handshake worked,
//            session-bound calls failed
//   v1.2.0 - Stateful Streamable HTTP - canonical MCP SDK pattern
//   v1.3.0 - **Fixes "Couldn't reach the MCP server / ofid_..." error
//            by exposing OAuth 2.0 metadata stubs on the well-known
//            paths Claude.ai probes when adding a custom connector.**
//
// Why v1.3.0 was needed:
//   Claude.ai's Custom Connector flow probes
//     /.well-known/oauth-protected-resource     (RFC 9728)
//     /.well-known/oauth-authorization-server   (RFC 8414)
//   when you click "Connect". If those 404, Claude's OAuth flow handler
//   bails out with a generic "Couldn't reach the MCP server" error and
//   an "ofid_..." reference ID, even though /mcp itself works fine.
//   See https://github.com/anthropics/claude-ai-mcp/issues/126 (similar).
//
//   This server requires NO authentication, so the well-known endpoints
//   return spec-compliant metadata that explicitly declares "this is a
//   public MCP server, no OAuth needed." Claude.ai then proceeds
//   directly to /mcp without an OAuth dance.
// =====================================================================

import "dotenv/config";
import express from "express";
import cors from "cors";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  isInitializeRequest,
} from "@modelcontextprotocol/sdk/types.js";

import { analyzeSerp } from "./serp-analyzer.js";
import { classifyIntent } from "./intent-classifier.js";
import { crawlMany, buildGapMatrix } from "./competitor-crawler.js";
import { scoreOpportunity } from "./opportunity-scorer.js";
import {
  generateGeoStrategy,
  challengeStrategy,
  explainWhyTheyRank,
  technicalAuditSummary,
} from "./strategy-engine.js";
import {
  formatSerpReport,
  formatCompetitorReport,
  formatOpportunityReport,
  formatStrategyReport,
  formatTechnicalAuditReport,
  formatWhyTheyRankReport,
  formatFullAnalysisReport,
} from "./report-formatter.js";

const VERSION = "1.3.0";
const PORT = parseInt(process.env.PORT || "8080", 10);
const HOST = "0.0.0.0";

// ---------------------------------------------------------------------
// Tool input schemas (Zod)
// ---------------------------------------------------------------------
const KeywordCountrySchema = z.object({
  keyword: z.string().min(2),
  country: z.string().min(2).max(3).default("US"),
  language: z.string().optional(),
  limit: z.number().int().min(1).max(20).default(10),
});
const CompetitorAnalysisSchema = z.object({
  urls: z.array(z.string().url()).min(1).max(10),
});
const FullAnalysisSchema = z.object({
  keyword: z.string().min(2),
  country: z.string().min(2).max(3).default("US"),
  language: z.string().optional(),
  limit: z.number().int().min(1).max(10).default(5),
  competitor_urls: z.array(z.string().url()).max(10).optional(),
});
const OpportunitySchema = z.object({
  keyword: z.string().min(2),
  country: z.string().min(2).max(3).default("US"),
  language: z.string().optional(),
  competitor_urls: z.array(z.string().url()).max(10).optional(),
});
const GeoStrategySchema = z.object({
  keyword: z.string().min(2),
  country: z.string().min(2).max(3).default("US"),
  language: z.string().optional(),
  competitor_urls: z.array(z.string().url()).max(10).optional(),
});

// ---------------------------------------------------------------------
// MCP Tools metadata
// ---------------------------------------------------------------------
const TOOLS = [
  {
    name: "rankernal_full_analysis",
    description:
      "End-to-end SEO intelligence: SERP scrape, intent classification, competitor crawl + gap matrix, opportunity score, technical audit, why-they-rank breakdown, GEO strategy with argumentative review.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string" },
        country: { type: "string", default: "US" },
        language: { type: "string" },
        limit: { type: "number", default: 5 },
        competitor_urls: { type: "array", items: { type: "string", format: "uri" } },
      },
      required: ["keyword"],
    },
  },
  {
    name: "rankernal_serp_analysis",
    description: "GEO-aware SERP analysis with content-type distribution, domain diversity, GEO language fingerprint, AI-visibility signals.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string" },
        country: { type: "string", default: "US" },
        language: { type: "string" },
        limit: { type: "number", default: 10 },
      },
      required: ["keyword"],
    },
  },
  {
    name: "rankernal_competitor_analysis",
    description: "Crawls 1-10 competitor URLs and builds gap matrix.",
    inputSchema: {
      type: "object",
      properties: { urls: { type: "array", items: { type: "string", format: "uri" } } },
      required: ["urls"],
    },
  },
  {
    name: "rankernal_opportunity_score",
    description: "0-100 opportunity score with senior-consultant reasoning.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string" },
        country: { type: "string", default: "US" },
        language: { type: "string" },
        competitor_urls: { type: "array", items: { type: "string", format: "uri" } },
      },
      required: ["keyword"],
    },
  },
  {
    name: "rankernal_geo_strategy",
    description: "GEO-aware execution plan with argumentative gate.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string" },
        country: { type: "string", default: "US" },
        language: { type: "string" },
        competitor_urls: { type: "array", items: { type: "string", format: "uri" } },
      },
      required: ["keyword"],
    },
  },
  {
    name: "rankernal_technical_audit",
    description: "SERP-relative technical SEO audit on supplied URLs.",
    inputSchema: {
      type: "object",
      properties: { urls: { type: "array", items: { type: "string", format: "uri" } } },
      required: ["urls"],
    },
  },
  {
    name: "rankernal_why_they_rank",
    description: "Per-competitor: ranking drivers + attack points.",
    inputSchema: {
      type: "object",
      properties: { urls: { type: "array", items: { type: "string", format: "uri" } } },
      required: ["urls"],
    },
  },
];

// ---------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------
async function runSerpAnalysis(input) {
  const { keyword, country, language, limit } = KeywordCountrySchema.parse(input);
  const serp = await analyzeSerp({ keyword, country, language, limit });
  return { data: serp, report: formatSerpReport(serp) };
}
async function runCompetitorAnalysis(input) {
  const { urls } = CompetitorAnalysisSchema.parse(input);
  const competitors = await crawlMany(urls);
  const gap = buildGapMatrix(competitors);
  return { data: { competitors, gap }, report: formatCompetitorReport(competitors, gap) };
}
async function runWhyTheyRank(input) {
  const { urls } = CompetitorAnalysisSchema.parse(input);
  const competitors = await crawlMany(urls);
  const why = explainWhyTheyRank({ competitors });
  return { data: { competitors, why }, report: formatWhyTheyRankReport(why) };
}
async function runTechnicalAudit(input) {
  const { urls } = CompetitorAnalysisSchema.parse(input);
  const competitors = await crawlMany(urls);
  const audit = technicalAuditSummary({ competitors });
  return { data: { competitors, audit }, report: formatTechnicalAuditReport(audit) };
}
async function runOpportunityScore(input) {
  const { keyword, country, language, competitor_urls } = OpportunitySchema.parse(input);
  const intent = classifyIntent(keyword);
  const serp = await analyzeSerp({ keyword, country, language, limit: 10 });
  const urls = competitor_urls?.length ? competitor_urls : serp.results.slice(0, 5).map((r) => r.url);
  const competitors = await crawlMany(urls);
  const gap = buildGapMatrix(competitors);
  const opportunity = scoreOpportunity({ serp, intent, gap });
  return {
    data: { intent, serp, competitors, gap, opportunity },
    report: formatOpportunityReport(opportunity),
  };
}
async function runGeoStrategy(input) {
  const { keyword, country, language, competitor_urls } = GeoStrategySchema.parse(input);
  const intent = classifyIntent(keyword);
  const serp = await analyzeSerp({ keyword, country, language, limit: 10 });
  const urls = competitor_urls?.length ? competitor_urls : serp.results.slice(0, 5).map((r) => r.url);
  const competitors = await crawlMany(urls);
  const gap = buildGapMatrix(competitors);
  const opportunity = scoreOpportunity({ serp, intent, gap });
  const challenge = challengeStrategy({ keyword, country, intent, opportunity, gap });
  const strategy = generateGeoStrategy({ keyword, country, language, intent, serp, gap, opportunity });
  return {
    data: { intent, serp, competitors, gap, opportunity, challenge, strategy },
    report: formatStrategyReport(strategy, challenge),
  };
}
async function runFullAnalysis(input) {
  const { keyword, country, language, limit, competitor_urls } = FullAnalysisSchema.parse(input);
  const intent = classifyIntent(keyword);
  const serp = await analyzeSerp({ keyword, country, language, limit: Math.max(limit, 5) });
  const urls = competitor_urls?.length
    ? competitor_urls
    : serp.results.slice(0, Math.min(limit, 5)).map((r) => r.url);
  const competitors = await crawlMany(urls);
  const gap = buildGapMatrix(competitors);
  const opportunity = scoreOpportunity({ serp, intent, gap });
  const challenge = challengeStrategy({ keyword, country, intent, opportunity, gap });
  const strategy = generateGeoStrategy({ keyword, country, language, intent, serp, gap, opportunity });
  const audit = technicalAuditSummary({ competitors });
  const why = explainWhyTheyRank({ competitors });
  const report = formatFullAnalysisReport({
    serp, intent, competitors, gap, opportunity, strategy, challenge, audit, why,
  });
  return {
    data: { intent, serp, competitors, gap, opportunity, challenge, strategy, audit, why },
    report,
  };
}

const TOOL_DISPATCH = {
  rankernal_full_analysis: runFullAnalysis,
  rankernal_serp_analysis: runSerpAnalysis,
  rankernal_competitor_analysis: runCompetitorAnalysis,
  rankernal_opportunity_score: runOpportunityScore,
  rankernal_geo_strategy: runGeoStrategy,
  rankernal_technical_audit: runTechnicalAudit,
  rankernal_why_they_rank: runWhyTheyRank,
};

// ---------------------------------------------------------------------
// MCP Server factory
// ---------------------------------------------------------------------
function createMcpServer() {
  const server = new Server(
    { name: "rankernal-ai", version: VERSION },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments || {};
    const fn = TOOL_DISPATCH[name];
    if (!fn) return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
    try {
      const { data, report } = await fn(args);
      return {
        content: [
          { type: "text", text: report },
          { type: "text", text: "```json\n" + JSON.stringify(data, null, 2) + "\n```" },
        ],
      };
    } catch (err) {
      const msg = err?.issues
        ? `Validation error: ${JSON.stringify(err.issues, null, 2)}`
        : err?.message || String(err);
      console.error(`[tool:${name}] failed:`, msg);
      return { isError: true, content: [{ type: "text", text: `Tool "${name}" failed: ${msg}` }] };
    }
  });
  return server;
}

// =====================================================================
// Express app
// =====================================================================
const app = express();
app.set("trust proxy", true);

// Log every incoming request - so we can see exactly what Claude.ai
// probes. Lightweight, no body log.
app.use((req, _res, next) => {
  console.log(`[req] ${req.method} ${req.url}  ua="${(req.headers["user-agent"] || "").slice(0, 80)}"`);
  next();
});

app.use(
  cors({
    origin: "*",
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Mcp-Session-Id", "mcp-session-id",
      "Authorization",
      "Accept",
      "Last-Event-ID",
      "Mcp-Protocol-Version",
    ],
    exposedHeaders: ["Mcp-Session-Id", "mcp-session-id", "WWW-Authenticate"],
    maxAge: 86400,
  })
);
app.options("*", cors());

const jsonForMcp = express.json({ limit: "4mb" });

const mcpTransports = new Map();
const sseSessions = new Map();

// ---------------------------------------------------------------------
// Helper: derive public base URL from request (Railway/Render set
// X-Forwarded-Proto and X-Forwarded-Host correctly).
// ---------------------------------------------------------------------
function publicBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}`;
}

// =====================================================================
// OAuth 2.0 metadata endpoints - this is the v1.3.0 fix.
//
// Claude.ai's Custom Connector flow probes these well-known paths when
// you click "Connect". A 404 here causes the OAuth flow handler to
// abort with "Couldn't reach the MCP server / ofid_..." even though
// /mcp works perfectly.
//
// Since this MCP server is fully PUBLIC (no auth required), we return
// minimal RFC-compliant metadata indicating that fact, so Claude.ai
// proceeds to /mcp directly without trying to OAuth.
// =====================================================================

// RFC 9728 - OAuth 2.0 Protected Resource Metadata.
// Empty `authorization_servers` array means "this resource accepts no
// OAuth tokens" - i.e. it's a public resource.
app.get("/.well-known/oauth-protected-resource", (req, res) => {
  const base = publicBaseUrl(req);
  res.json({
    resource: `${base}/mcp`,
    authorization_servers: [],
    scopes_supported: [],
    bearer_methods_supported: [],
    resource_documentation: `${base}/test`,
  });
});

// Some clients probe a sub-path variant:
app.get("/.well-known/oauth-protected-resource/mcp", (req, res) => {
  const base = publicBaseUrl(req);
  res.json({
    resource: `${base}/mcp`,
    authorization_servers: [],
    scopes_supported: [],
    bearer_methods_supported: [],
    resource_documentation: `${base}/test`,
  });
});

// RFC 8414 - OAuth 2.0 Authorization Server Metadata.
// We are NOT an authorization server, but some clients still probe
// this. Return minimal metadata so the probe gets a clean 200 with a
// valid response shape rather than a 404 that may confuse the flow.
// `grant_types_supported: []` makes it explicit that no flows exist.
app.get("/.well-known/oauth-authorization-server", (req, res) => {
  const base = publicBaseUrl(req);
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/.well-known/no-oauth`,
    token_endpoint: `${base}/.well-known/no-oauth`,
    grant_types_supported: [],
    response_types_supported: [],
    code_challenge_methods_supported: [],
    scopes_supported: [],
  });
});

// Stub endpoint that any OAuth attempt would land on. Always 400.
app.all("/.well-known/no-oauth", (_req, res) => {
  res.status(400).json({
    error: "invalid_request",
    error_description:
      "This MCP server is public. No OAuth authentication is required. POST directly to /mcp.",
  });
});

// MCP discovery hint at well-known too (some clients check here).
app.get("/.well-known/mcp", (req, res) => {
  const base = publicBaseUrl(req);
  res.json({
    mcp_endpoint: `${base}/mcp`,
    transport: "streamable-http",
    auth: "none",
    version: VERSION,
  });
});

// ---------------------------------------------------------------------
// Public routes
// ---------------------------------------------------------------------
app.get("/", (req, res) => {
  const base = publicBaseUrl(req);
  res.type("text/plain").send(
    `RANKERNAL AI MCP CONNECTOR (v${VERSION}) - LIVE\n\n` +
      `Paste this URL into Claude.ai -> Settings -> Connectors -> Add custom connector:\n` +
      `${base}/mcp\n\n` +
      `Diagnostics:\n` +
      `  ${base}/test          (HTML self-test)\n` +
      `  ${base}/health        (JSON status)\n` +
      `  ${base}/mcp-info      (tool catalogue)\n`
  );
});

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "rankernal-ai",
    version: VERSION,
    transports: ["streamable-http", "sse-legacy"],
    mode: "stateful",
    auth: "none",
    active_mcp_sessions: mcpTransports.size,
    active_sse_sessions: sseSessions.size,
    timestamp: new Date().toISOString(),
  });
});

app.get("/mcp-info", (_req, res) => {
  res.json({
    name: "rankernal-ai",
    version: VERSION,
    transport: "streamable-http",
    mode: "stateful",
    auth: "none",
    endpoints: { mcp: "/mcp", sse_legacy: "/sse", messages_legacy: "/messages" },
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
  });
});

// =====================================================================
// PRIMARY TRANSPORT - Streamable HTTP at /mcp (STATEFUL)
// =====================================================================
app.post("/mcp", jsonForMcp, async (req, res) => {
  try {
    const sessionId = req.headers["mcp-session-id"];
    let transport;

    if (sessionId && mcpTransports.has(sessionId)) {
      transport = mcpTransports.get(sessionId);
    } else if (!sessionId && isInitializeRequest(req.body)) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          console.log(`[mcp] session initialized: ${sid}`);
          mcpTransports.set(sid, transport);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) {
          console.log(`[mcp] session closed: ${transport.sessionId}`);
          mcpTransports.delete(transport.sessionId);
        }
      };
      const server = createMcpServer();
      await server.connect(transport);
    } else {
      console.warn(
        `[mcp] rejected: sessionId=${sessionId || "none"} method=${req.body?.method || "?"} isInit=${isInitializeRequest(req.body)}`
      );
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: No valid session ID provided. Send an initialize request first." },
        id: req.body?.id ?? null,
      });
      return;
    }

    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[POST /mcp] error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: err?.message || "Internal error" },
        id: null,
      });
    }
  }
});

app.get("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"];
  if (!sessionId || !mcpTransports.has(sessionId)) {
    return res.status(400).send("Invalid or missing Mcp-Session-Id header");
  }
  try {
    await mcpTransports.get(sessionId).handleRequest(req, res);
  } catch (err) {
    console.error("[GET /mcp] error:", err);
    if (!res.headersSent) res.status(500).end("internal error");
  }
});

app.delete("/mcp", async (req, res) => {
  const sessionId = req.headers["mcp-session-id"];
  if (!sessionId || !mcpTransports.has(sessionId)) {
    return res.status(400).send("Invalid or missing Mcp-Session-Id header");
  }
  try {
    await mcpTransports.get(sessionId).handleRequest(req, res);
  } catch (err) {
    console.error("[DELETE /mcp] error:", err);
    if (!res.headersSent) res.status(500).end("internal error");
  }
});

// =====================================================================
// LEGACY TRANSPORT - SSE
// =====================================================================
app.get("/sse", async (_req, res) => {
  try {
    const transport = new SSEServerTransport("/messages", res);
    const server = createMcpServer();
    sseSessions.set(transport.sessionId, { transport, server });
    res.on("close", () => {
      sseSessions.delete(transport.sessionId);
      Promise.resolve(server.close()).catch(() => {});
    });
    await server.connect(transport);
  } catch (err) {
    console.error("[/sse] error:", err);
    if (!res.headersSent) res.status(500).end("SSE connection failed");
  }
});

app.post("/messages", async (req, res) => {
  const sessionId = req.query.sessionId;
  if (!sessionId || typeof sessionId !== "string") {
    return res.status(400).json({ error: "Missing sessionId query parameter" });
  }
  const entry = sseSessions.get(sessionId);
  if (!entry) return res.status(404).json({ error: "Unknown or expired session" });
  try {
    await entry.transport.handlePostMessage(req, res);
  } catch (err) {
    console.error("[/messages] error:", err);
    if (!res.headersSent) res.status(500).json({ error: err.message || "internal error" });
  }
});

// =====================================================================
// /test - browser self-test page
// =====================================================================
app.get("/test", (req, res) => {
  const base = publicBaseUrl(req);
  res.type("text/html").send(`<!doctype html>
<html><head><meta charset="utf-8"><title>RANKERNAL AI - Self Test (v${VERSION})</title>
<style>body{font-family:system-ui,sans-serif;max-width:820px;margin:40px auto;padding:0 20px;line-height:1.55}
code{background:#f4f4f5;padding:2px 6px;border-radius:4px}
pre{background:#0b0b0c;color:#e6e6e6;padding:14px;border-radius:8px;overflow-x:auto;font-size:13px;white-space:pre-wrap;word-break:break-all}
.ok{color:#16a34a;font-weight:600}.muted{color:#666;font-size:.9em}h1{margin-bottom:.2em}
.url{font-size:18px;font-weight:700;background:#f4f4f5;padding:10px 14px;border-radius:6px;display:inline-block;margin:6px 0}</style></head><body>
<h1>RANKERNAL AI - Self Test</h1>
<p class="muted">v${VERSION} - ${new Date().toISOString()}</p>
<p class="ok">&#10003; Server is reachable. TLS works. Node is alive.</p>

<h2>Connect from Claude</h2>
<p>Paste <strong>this exact URL</strong> into Claude.ai &rarr; Settings &rarr; Connectors &rarr; Add custom connector:</p>
<div class="url">${base}/mcp</div>
<p>Then click <strong>Add</strong>. Claude will automatically probe OAuth metadata
and proceed to <code>/mcp</code>. v1.3.0 explicitly tells Claude no auth is required,
so no login flow appears.</p>

<h2>OAuth metadata probe (Claude.ai does this automatically)</h2>
<pre>${base}/.well-known/oauth-protected-resource
${base}/.well-known/oauth-authorization-server</pre>
<p>If those return 404, Claude shows "Couldn't reach the MCP server / ofid_..."
This server returns RFC-compliant metadata declaring no auth is required.
Open them in a browser to verify - both must return JSON.</p>

<h2>Verify the MCP endpoint speaks the protocol</h2>
<pre>curl -i -X POST ${base}/mcp \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json, text/event-stream' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'</pre>
<p>Expected: HTTP 200, an <code>Mcp-Session-Id</code> response header, and a body containing <code>"serverInfo":{"name":"rankernal-ai"}</code>.</p>

<h2>Status</h2>
<ul>
<li><a href="/health">/health</a></li>
<li><a href="/mcp-info">/mcp-info</a></li>
<li><a href="/.well-known/oauth-protected-resource">/.well-known/oauth-protected-resource</a></li>
<li><a href="/.well-known/oauth-authorization-server">/.well-known/oauth-authorization-server</a></li>
<li>Active MCP sessions: ${mcpTransports.size}</li>
<li>Tools: ${TOOLS.length}</li>
</ul>

<h2>If Claude still fails</h2>
<ol>
<li>Confirm the URL ends in <code>/mcp</code>. Not <code>/sse</code>. Not just root.</li>
<li>Confirm your Claude plan is paid (Pro / Max / Team / Enterprise). Custom Connectors not on Free.</li>
<li>Run the curl above. It must return 200, not 404 or 502.</li>
<li>Verify with MCP Inspector:
<pre>npx @modelcontextprotocol/inspector</pre>
Set Transport: Streamable HTTP, URL: <code>${base}/mcp</code>. If Inspector lists 7 tools, the server is correct.</li>
</ol>
</body></html>`);
});

// ---------------------------------------------------------------------
// 404 fallthrough - log so we can see anything unexpected Claude probes
// ---------------------------------------------------------------------
app.use((req, res) => {
  console.warn(`[404] ${req.method} ${req.url}`);
  res.status(404).json({
    error: `Not found: ${req.method} ${req.path}`,
    hint: "MCP endpoint is POST /mcp. Visit /test in a browser to verify.",
  });
});

// ---------------------------------------------------------------------
// Process safety nets
// ---------------------------------------------------------------------
process.on("unhandledRejection", (r) => console.error("[unhandledRejection]", r));
process.on("uncaughtException", (e) => console.error("[uncaughtException]", e));

// ---------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------
app.listen(PORT, HOST, () => {
  console.log("=================================================");
  console.log(`  RANKERNAL AI - MCP connector (v${VERSION})`);
  console.log(`  Listening on ${HOST}:${PORT}`);
  console.log(`  /health, /mcp-info, /test`);
  console.log(`  /.well-known/oauth-protected-resource     [v1.3.0 fix]`);
  console.log(`  /.well-known/oauth-authorization-server   [v1.3.0 fix]`);
  console.log(`  /mcp     [POST/GET/DELETE]  (stateful Streamable HTTP)`);
  console.log(`  /sse + /messages            (legacy)`);
  console.log(`  Tools:   ${TOOLS.length}`);
  console.log("=================================================");
});

function shutdown(signal) {
  console.log(`\n${signal} - closing ${mcpTransports.size} MCP / ${sseSessions.size} SSE...`);
  for (const t of mcpTransports.values()) Promise.resolve(t.close?.()).catch(() => {});
  for (const { server } of sseSessions.values()) Promise.resolve(server.close()).catch(() => {});
  mcpTransports.clear();
  sseSessions.clear();
  setTimeout(() => process.exit(0), 250).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
