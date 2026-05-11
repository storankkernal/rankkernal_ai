// competitor-crawler.js
// =====================================================================
// RANKERNAL AI - Competitor Crawler
// Fetches 1-10 competitor URLs in parallel and extracts senior-grade
// on-page signals: title/meta, heading hierarchy, schema (JSON-LD),
// hreflang, canonical, OpenGraph, internal/external link structure,
// CTA density, content depth (word count, reading time), media coverage,
// and a per-page weakness fingerprint used by the gap engine.
//
// Hardened against SSRF: refuses to fetch loopback/private/link-local
// IPs and non-http(s) schemes.
// =====================================================================

import * as cheerio from "cheerio";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

const DEFAULT_UA =
  process.env.CRAWLER_USER_AGENT ||
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const TIMEOUT_MS = parseInt(process.env.CRAWLER_TIMEOUT_MS || "12000", 10);
const MAX_BYTES = parseInt(process.env.CRAWLER_MAX_BYTES || "2500000", 10);

// =====================================================================
// SSRF guard - reject loopback, private, link-local, and IPv6 internals
// =====================================================================
function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === "127.0.0.1" || ip === "::1") return true;
  if (ip.startsWith("169.254.")) return true; // link-local (incl. cloud metadata 169.254.169.254)
  if (ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true; // IPv6 link/private
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const a = +m[1];
  const b = +m[2];
  if (a === 10) return true;                          // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true;   // 172.16.0.0/12
  if (a === 192 && b === 168) return true;            // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true;  // 100.64.0.0/10 (CGNAT)
  if (a === 0) return true;                           // 0.0.0.0/8
  if (a >= 224) return true;                          // multicast / reserved
  return false;
}

async function fetchHtml(url) {
  // Validate URL shape
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, status: 0, error: "Invalid URL", finalUrl: url };
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    return { ok: false, status: 0, error: `Refusing non-http(s) scheme: ${parsed.protocol}`, finalUrl: url };
  }

  // Resolve and reject private/loopback ranges (SSRF guard)
  try {
    const host = parsed.hostname;
    const ip = isIP(host) ? host : (await lookup(host)).address;
    if (isPrivateIp(ip)) {
      return { ok: false, status: 0, error: `Refusing to fetch private/loopback IP (${ip})`, finalUrl: url };
    }
  } catch (e) {
    return { ok: false, status: 0, error: `DNS resolution failed: ${e.message}`, finalUrl: url };
  }

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}`, finalUrl: res.url };
    }
    const ctype = res.headers.get("content-type") || "";
    if (!/text\/html|application\/xhtml/.test(ctype)) {
      return {
        ok: false,
        status: res.status,
        error: `Non-HTML content-type: ${ctype}`,
        finalUrl: res.url,
      };
    }
    // Cap body size to avoid huge pages exhausting memory.
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let received = 0;
    let html = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      html += decoder.decode(value, { stream: true });
      if (received >= MAX_BYTES) break;
    }
    html += decoder.decode();
    return { ok: true, status: res.status, html, finalUrl: res.url };
  } catch (e) {
    return { ok: false, status: 0, error: e.message || String(e), finalUrl: url };
  } finally {
    clearTimeout(t);
  }
}

function safeHost(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function readingTimeMinutes(words) {
  return Math.max(1, Math.round(words / 220));
}

function extractSchemas($) {
  const schemas = [];
  $('script[type="application/ld+json"]').each((_i, el) => {
    const txt = $(el).contents().text().trim();
    if (!txt) return;
    try {
      const parsed = JSON.parse(txt);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of arr) {
        if (obj && typeof obj === "object") {
          const type =
            obj["@type"] ||
            (obj["@graph"] && obj["@graph"][0] && obj["@graph"][0]["@type"]) ||
            "Unknown";
          schemas.push({
            type: Array.isArray(type) ? type.join(",") : String(type),
          });
        }
      }
    } catch {
      schemas.push({ type: "INVALID_JSON_LD" });
    }
  });
  return schemas;
}

function extractHeadings($) {
  const out = { h1: [], h2: [], h3: [], h4: [] };
  for (const tag of ["h1", "h2", "h3", "h4"]) {
    $(tag).each((_i, el) => {
      const txt = $(el).text().replace(/\s+/g, " ").trim();
      if (txt) out[tag].push(txt);
    });
  }
  return out;
}

function extractHreflang($) {
  const items = [];
  $('link[rel="alternate"][hreflang]').each((_i, el) => {
    items.push({
      hreflang: $(el).attr("hreflang"),
      href: $(el).attr("href"),
    });
  });
  return items;
}

function extractCTAs($) {
  const ctaPattern =
    /\b(buy|shop|add to cart|get started|sign ?up|sign ?in|register|book|order|subscribe|download|try (it )?free|start (free )?trial|request (a )?demo|contact (us|sales)|get (a )?quote|learn more)\b/i;
  const items = [];
  $("a, button").each((_i, el) => {
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (!text || text.length > 80) return;
    if (ctaPattern.test(text)) {
      items.push({
        text,
        tag: el.tagName,
        href: $(el).attr("href") || null,
      });
    }
  });
  // De-dupe
  const seen = new Set();
  return items.filter((x) => {
    const k = `${x.tag}|${x.text.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function extractLinks($, baseHost) {
  let internal = 0;
  let external = 0;
  let nofollow = 0;
  $("a[href]").each((_i, el) => {
    const href = $(el).attr("href") || "";
    const rel = ($(el).attr("rel") || "").toLowerCase();
    if (rel.includes("nofollow")) nofollow++;
    if (href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return;
    if (href.startsWith("/")) {
      internal++;
      return;
    }
    const host = safeHost(href);
    if (!host) return;
    if (baseHost && host === baseHost) internal++;
    else external++;
  });
  return { internal, external, nofollow };
}

function extractMedia($) {
  let images = 0;
  let imagesWithAlt = 0;
  $("img").each((_i, el) => {
    images++;
    const alt = ($(el).attr("alt") || "").trim();
    if (alt) imagesWithAlt++;
  });
  const videos = $("video, iframe[src*='youtube'], iframe[src*='vimeo']").length;
  return {
    images,
    images_with_alt: imagesWithAlt,
    alt_coverage_pct: images === 0 ? 100 : Math.round((imagesWithAlt / images) * 100),
    videos,
  };
}

function extractContent($) {
  $("script, style, noscript, svg, nav, footer, header, form, aside").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const words = text ? text.split(/\s+/).length : 0;
  return { word_count: words, reading_time_min: readingTimeMinutes(words) };
}

function extractMeta($) {
  const get = (sel, attr = "content") => ($(sel).attr(attr) || "").trim();
  return {
    title: ($("title").first().text() || "").trim(),
    meta_description: get('meta[name="description"]'),
    meta_robots: get('meta[name="robots"]'),
    canonical: get('link[rel="canonical"]', "href"),
    og: {
      title: get('meta[property="og:title"]'),
      description: get('meta[property="og:description"]'),
      type: get('meta[property="og:type"]'),
      image: get('meta[property="og:image"]'),
    },
    twitter: {
      card: get('meta[name="twitter:card"]'),
      title: get('meta[name="twitter:title"]'),
    },
    viewport: get('meta[name="viewport"]'),
    lang: ($("html").attr("lang") || "").trim(),
  };
}

function detectWeaknesses(page) {
  const weak = [];
  if (!page.meta.title) weak.push("Missing <title>.");
  else if (page.meta.title.length < 25)
    weak.push(`Thin title (${page.meta.title.length} chars) - under-using SERP real estate.`);
  else if (page.meta.title.length > 65)
    weak.push(`Title likely truncates in SERP (${page.meta.title.length} chars).`);
  if (!page.meta.meta_description) weak.push("Missing meta description - SERP CTR left to chance.");
  else if (page.meta.meta_description.length < 80)
    weak.push("Thin meta description (<80 chars).");
  if (!page.meta.canonical) weak.push("No canonical URL - duplicate-content risk.");
  if (!page.meta.viewport) weak.push("No viewport meta - mobile rendering risk.");
  if (page.headings.h1.length === 0) weak.push("No H1 - primary topic signal missing.");
  if (page.headings.h1.length > 1)
    weak.push(`Multiple H1 tags (${page.headings.h1.length}) - diluted topical focus.`);
  if (page.headings.h2.length < 3 && page.content.word_count > 800)
    weak.push("Long content but very few H2s - poor scannability and weak topical structure.");
  if (page.content.word_count < 400)
    weak.push(`Thin content (${page.content.word_count} words) - vulnerable to depth attack.`);
  if (page.schemas.length === 0)
    weak.push("No JSON-LD schema - no structured data for AI Overviews / rich results.");
  if (page.hreflang.length === 0)
    weak.push("No hreflang - no GEO targeting signal for international SERPs.");
  if (page.media.images > 0 && page.media.alt_coverage_pct < 70)
    weak.push(`Low alt-text coverage (${page.media.alt_coverage_pct}%) - accessibility + image SEO miss.`);
  if (page.ctas.length === 0)
    weak.push("No detectable CTAs - conversion architecture missing.");
  if (page.links.external > page.links.internal * 2 && page.links.internal < 10)
    weak.push("External links dominate - leaks authority instead of cycling it internally.");
  return weak;
}

function depthScore(page) {
  let s = 0;
  s += Math.min(40, Math.floor(page.content.word_count / 75));
  s += Math.min(20, page.headings.h2.length * 2);
  s += Math.min(15, page.headings.h3.length);
  s += Math.min(10, page.schemas.length * 5);
  s += Math.min(10, Math.floor(page.media.images / 2));
  s += Math.min(5, page.media.videos * 5);
  return Math.min(100, s);
}

export async function crawlCompetitor(url) {
  const baseHost = safeHost(url);
  const fetched = await fetchHtml(url);
  if (!fetched.ok) {
    return {
      url,
      ok: false,
      error: fetched.error,
      status: fetched.status,
    };
  }
  const $ = cheerio.load(fetched.html);
  const meta = extractMeta($);
  const headings = extractHeadings($);
  const schemas = extractSchemas($);
  const hreflang = extractHreflang($);
  const ctas = extractCTAs($);
  const links = extractLinks($, baseHost);
  const media = extractMedia($);
  const content = extractContent($);
  const page = { meta, headings, schemas, hreflang, ctas, links, media, content };
  const weaknesses = detectWeaknesses(page);
  const depth_score = depthScore(page);

  return {
    url,
    final_url: fetched.finalUrl,
    ok: true,
    domain: baseHost,
    meta,
    headings_summary: {
      h1: headings.h1,
      h2_count: headings.h2.length,
      h3_count: headings.h3.length,
      h4_count: headings.h4.length,
      h2_sample: headings.h2.slice(0, 12),
    },
    schemas,
    hreflang,
    ctas: ctas.slice(0, 25),
    cta_count: ctas.length,
    links,
    media,
    content,
    depth_score,
    weaknesses,
  };
}

export async function crawlMany(urls) {
  if (!Array.isArray(urls) || urls.length === 0) {
    throw new Error("crawlMany: 'urls' must be a non-empty array");
  }
  if (urls.length > 10) urls = urls.slice(0, 10);
  // Run in parallel - each URL is independent.
  const results = await Promise.all(
    urls.map((u) => crawlCompetitor(u).catch((e) => ({ url: u, ok: false, error: e.message })))
  );
  return results;
}

// =====================================================================
// Gap analysis across competitors
// =====================================================================
export function buildGapMatrix(competitors) {
  const ok = competitors.filter((c) => c.ok);
  if (ok.length === 0) return { error: "No competitors crawled successfully." };

  const allH2 = ok.flatMap((c) => c.headings_summary.h2_sample.map((h) => h.toLowerCase()));
  const freq = {};
  for (const h of allH2) {
    const norm = h.replace(/[^a-z0-9 ]/g, "").trim();
    if (norm.length < 4) continue;
    freq[norm] = (freq[norm] || 0) + 1;
  }
  const commonTopics = Object.entries(freq)
    .filter(([, n]) => n >= Math.max(2, Math.floor(ok.length / 2)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([topic, count]) => ({ topic, covered_by: count, coverage_ratio: +(count / ok.length).toFixed(2) }));

  const schemaUsage = {};
  for (const c of ok) for (const s of c.schemas) schemaUsage[s.type] = (schemaUsage[s.type] || 0) + 1;

  const avgWords = Math.round(ok.reduce((a, c) => a + c.content.word_count, 0) / ok.length);
  const avgDepth = Math.round(ok.reduce((a, c) => a + c.depth_score, 0) / ok.length);
  const avgH2 = Math.round(ok.reduce((a, c) => a + c.headings_summary.h2_count, 0) / ok.length);

  return {
    competitors_analyzed: ok.length,
    benchmarks: {
      avg_word_count: avgWords,
      avg_h2_count: avgH2,
      avg_depth_score: avgDepth,
      schema_adoption: schemaUsage,
    },
    common_topics: commonTopics,
    weakest_competitor: ok.slice().sort((a, b) => a.depth_score - b.depth_score)[0]?.url,
    strongest_competitor: ok.slice().sort((a, b) => b.depth_score - a.depth_score)[0]?.url,
  };
}
