// serp-analyzer.js
// =====================================================================
// RANKERNAL AI - SERP Analyzer
// Tries SERP sources in order until one works:
//   1. DuckDuckGo HTML  (free, no key, fails from datacenter IPs)
//   2. Tavily           (TAVILY_API_KEY)
//   3. Brave Search     (BRAVE_API_KEY)
//   4. Google PSE       (GOOGLE_API_KEY + GOOGLE_CSE_ID)
//
// Returns a unified shape regardless of which source provided the data:
// senior-grade signals like ranking pattern, content type distribution,
// GEO language fingerprint, domain diversity, and AI visibility cues.
// =====================================================================

import * as cheerio from "cheerio";

const DEFAULT_UA =
  process.env.CRAWLER_USER_AGENT ||
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const TIMEOUT_MS = parseInt(process.env.CRAWLER_TIMEOUT_MS || "12000", 10);

// DuckDuckGo "kl" region codes - country-language pairs.
const COUNTRY_TO_KL = {
  US: "us-en", UK: "uk-en", GB: "uk-en", CA: "ca-en", AU: "au-en", NZ: "nz-en",
  IE: "ie-en", IN: "in-en", ZA: "za-en", DE: "de-de", AT: "at-de", CH: "ch-de",
  FR: "fr-fr", BE: "be-fr", ES: "es-es", MX: "mx-es", AR: "ar-es", CO: "co-es",
  CL: "cl-es", IT: "it-it", PT: "pt-pt", BR: "br-pt", NL: "nl-nl", SE: "se-sv",
  NO: "no-no", DK: "dk-da", FI: "fi-fi", PL: "pl-pl", TR: "tr-tr", RU: "ru-ru",
  JP: "jp-jp", KR: "kr-kr", CN: "cn-zh", HK: "hk-tzh", TW: "tw-tzh",
  ID: "id-en", TH: "th-en", VN: "vn-en", MY: "my-en", SG: "sg-en", PH: "ph-en",
  AE: "xa-en", SA: "xa-ar", EG: "eg-ar", IL: "il-en",
};

export function resolveRegion({ country, language }) {
  if (!country) return { kl: "wt-wt", country: "WORLD", language: language || "en" };
  const upper = country.toUpperCase();
  const kl = COUNTRY_TO_KL[upper] || "wt-wt";
  const lang = language || (kl.includes("-") ? kl.split("-")[1] : "en");
  return { kl, country: upper, language: lang };
}

function safeHost(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

// =====================================================================
// SERP source #1 - DuckDuckGo HTML
// =====================================================================
async function fetchDuckDuckGoHTML(query, kl) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=${encodeURIComponent(kl)}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error(`DuckDuckGo HTML returned HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

// Decode DuckDuckGo's redirect URLs (e.g. /l/?uddg=https%3A%2F%2F...&rut=...)
function decodeDDGUrl(href) {
  if (!href) return null;
  try {
    if (href.startsWith("//")) href = "https:" + href;
    if (href.includes("uddg=")) {
      const u = new URL(href.startsWith("http") ? href : "https://duckduckgo.com" + href);
      const real = u.searchParams.get("uddg");
      if (real) return decodeURIComponent(real);
    }
    if (href.startsWith("http")) return href;
    return null;
  } catch {
    return null;
  }
}

function parseDDGHtml(html, limit = 10) {
  const $ = cheerio.load(html);
  const results = [];
  $(".result, .web-result").each((_i, el) => {
    if (results.length >= limit) return false;
    const $el = $(el);
    const titleEl = $el.find("a.result__a, a.result-link, h2 a").first();
    const title = (titleEl.text() || "").trim();
    const rawHref = titleEl.attr("href") || "";
    const url = decodeDDGUrl(rawHref);
    const snippet = (
      $el.find(".result__snippet, .result-snippet").first().text() || ""
    )
      .replace(/\s+/g, " ")
      .trim();
    if (title && url) {
      results.push({
        position: results.length + 1,
        title,
        url,
        snippet,
        domain: safeHost(url),
      });
    }
  });
  return results;
}

// =====================================================================
// SERP source #2 - Tavily (datacenter-friendly, requires TAVILY_API_KEY)
// =====================================================================
async function fetchTavily(query, country, limit) {
  if (!process.env.TAVILY_API_KEY) throw new Error("TAVILY_API_KEY not set");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: process.env.TAVILY_API_KEY,
        query,
        max_results: Math.min(20, Math.max(1, limit)),
        country: country ? country.toLowerCase() : undefined,
        search_depth: "basic",
      }),
    });
    if (!res.ok) throw new Error(`Tavily returned HTTP ${res.status}`);
    const data = await res.json();
    return (data.results || []).slice(0, limit).map((r, i) => ({
      position: i + 1,
      title: r.title || "",
      url: r.url || "",
      snippet: (r.content || "").replace(/\s+/g, " ").trim().slice(0, 600),
      domain: safeHost(r.url),
    }));
  } finally {
    clearTimeout(t);
  }
}

// =====================================================================
// SERP source #3 - Brave Search API (requires BRAVE_API_KEY)
// =====================================================================
async function fetchBrave(query, country, limit) {
  if (!process.env.BRAVE_API_KEY) throw new Error("BRAVE_API_KEY not set");
  const params = new URLSearchParams({
    q: query,
    count: String(Math.min(20, Math.max(1, limit))),
  });
  if (country) params.set("country", country.toLowerCase());
  const url = `https://api.search.brave.com/res/v1/web/search?${params.toString()}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": process.env.BRAVE_API_KEY,
      },
    });
    if (!res.ok) throw new Error(`Brave returned HTTP ${res.status}`);
    const data = await res.json();
    const items = data?.web?.results || [];
    return items.slice(0, limit).map((r, i) => ({
      position: i + 1,
      title: r.title || "",
      url: r.url || "",
      snippet: (r.description || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      domain: safeHost(r.url),
    }));
  } finally {
    clearTimeout(t);
  }
}

// =====================================================================
// SERP source #4 - Google Programmable Search (GOOGLE_API_KEY + GOOGLE_CSE_ID)
// =====================================================================
async function fetchGooglePSE(query, country, limit) {
  if (!process.env.GOOGLE_API_KEY || !process.env.GOOGLE_CSE_ID) {
    throw new Error("GOOGLE_API_KEY or GOOGLE_CSE_ID not set");
  }
  const params = new URLSearchParams({
    key: process.env.GOOGLE_API_KEY,
    cx: process.env.GOOGLE_CSE_ID,
    q: query,
    num: String(Math.min(10, Math.max(1, limit))),
  });
  if (country) params.set("gl", country.toLowerCase());
  const url = `https://www.googleapis.com/customsearch/v1?${params.toString()}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Google PSE returned HTTP ${res.status}`);
    const data = await res.json();
    const items = data.items || [];
    return items.slice(0, limit).map((r, i) => ({
      position: i + 1,
      title: r.title || "",
      url: r.link || "",
      snippet: (r.snippet || "").replace(/\s+/g, " ").trim(),
      domain: safeHost(r.link),
    }));
  } finally {
    clearTimeout(t);
  }
}

// =====================================================================
// Multi-source SERP fetch with graceful fallback
// =====================================================================
async function fetchSerp({ query, region, limit }) {
  const errors = [];

  // 1. DuckDuckGo HTML
  try {
    const html = await fetchDuckDuckGoHTML(query, region.kl);
    const results = parseDDGHtml(html, Math.min(20, Math.max(1, limit)));
    if (results.length > 0) return { source: "duckduckgo-html", results };
    errors.push("duckduckgo-html: 0 results parsed");
  } catch (e) {
    errors.push(`duckduckgo-html: ${e.message}`);
  }

  // 2. Tavily
  try {
    const results = await fetchTavily(query, region.country, limit);
    if (results.length > 0) return { source: "tavily", results };
    errors.push("tavily: 0 results");
  } catch (e) {
    errors.push(`tavily: ${e.message}`);
  }

  // 3. Brave
  try {
    const results = await fetchBrave(query, region.country, limit);
    if (results.length > 0) return { source: "brave", results };
    errors.push("brave: 0 results");
  } catch (e) {
    errors.push(`brave: ${e.message}`);
  }

  // 4. Google PSE
  try {
    const results = await fetchGooglePSE(query, region.country, limit);
    if (results.length > 0) return { source: "google-pse", results };
    errors.push("google-pse: 0 results");
  } catch (e) {
    errors.push(`google-pse: ${e.message}`);
  }

  throw new Error(
    `All SERP sources failed:\n  - ${errors.join("\n  - ")}\n\n` +
      "Hint: DuckDuckGo HTML often returns 403 from datacenter IPs (Railway/Render). " +
      "Set TAVILY_API_KEY (free tier at https://tavily.com), BRAVE_API_KEY, or " +
      "GOOGLE_API_KEY+GOOGLE_CSE_ID. Alternatively, pass `competitor_urls` explicitly to skip SERP scraping."
  );
}

// =====================================================================
// SERP Pattern Analysis - content type distribution
// =====================================================================
function classifyResultType({ title, snippet, url }) {
  const t = `${title} ${snippet}`.toLowerCase();
  const u = (url || "").toLowerCase();
  const types = [];

  if (/\b(20\d{2})\b/.test(title) || /\bbest\b|\btop \d+/.test(t)) types.push("listicle");
  if (/how to|step[- ]by[- ]step|tutorial|guide|complete guide/.test(t)) types.push("guide");
  if (/\bvs\b|comparison|compared|alternatives?\b/.test(t)) types.push("comparison");
  if (/review|hands[- ]on|tested|verdict/.test(t)) types.push("review");
  if (/price|pricing|cost|cheap|deal|discount|coupon/.test(t)) types.push("commercial");
  if (/\bfaq\b|questions?|q&a/.test(t)) types.push("faq");
  if (/\bcase study\b|whitepaper|report\b/.test(t)) types.push("study");
  if (/wikipedia\.org|britannica\.com/.test(u)) types.push("encyclopedia");
  if (/youtube\.com|vimeo\.com/.test(u)) types.push("video");
  if (/reddit\.com|quora\.com|stackexchange\.com|stackoverflow\.com/.test(u)) types.push("forum");
  if (/news|cnn\.com|bbc\.|reuters\.com|nytimes\.com|theguardian\.com/.test(u)) types.push("news");
  if (/\.gov(\.|\/)|\.edu(\.|\/)/.test(u)) types.push("authority");
  if (types.length === 0) types.push("article");
  return types;
}

function distribution(arr) {
  const map = {};
  for (const v of arr) map[v] = (map[v] || 0) + 1;
  return map;
}

// GEO language fingerprint - UK vs US terminology hits in SERP text
function geoLanguageFingerprint(serp) {
  const blob = serp
    .map((r) => `${r.title} ${r.snippet}`)
    .join(" ")
    .toLowerCase();
  const ukMarkers = [
    "colour", "favourite", "organisation", "centre", "optimisation",
    "behaviour", "analyse", "petrol", "lorry", "flat ", "pavement",
  ];
  const usMarkers = [
    "color", "favorite", "organization", "center", "optimization",
    "behavior", "analyze", "gasoline", "truck", "apartment ", "sidewalk",
  ];
  const uk = ukMarkers.reduce((n, w) => n + (blob.includes(w) ? 1 : 0), 0);
  const us = usMarkers.reduce((n, w) => n + (blob.includes(w) ? 1 : 0), 0);
  let lean = "neutral";
  if (uk > us + 1) lean = "uk-english";
  else if (us > uk + 1) lean = "us-english";
  return { uk_markers: uk, us_markers: us, lean };
}

function domainDiversity(serp) {
  const counts = {};
  for (const r of serp) counts[r.domain] = (counts[r.domain] || 0) + 1;
  const unique = Object.keys(counts).length;
  const total = serp.length || 1;
  const hhi = Object.values(counts)
    .map((c) => Math.pow(c / total, 2))
    .reduce((a, b) => a + b, 0); // Herfindahl index
  return {
    unique_domains: unique,
    total_results: total,
    diversity_ratio: +(unique / total).toFixed(2),
    concentration_hhi: +hhi.toFixed(3),
    top_domains: Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([domain, count]) => ({ domain, count })),
  };
}

function aiVisibilitySignals(serp) {
  let listicles = 0;
  let questions = 0;
  let answersInSnippet = 0;
  for (const r of serp) {
    const t = `${r.title} ${r.snippet}`;
    if (/\b\d{1,2}\s+(best|top|ways|tips|reasons|examples)\b/i.test(t)) listicles++;
    if (/\?/.test(r.title)) questions++;
    if (/\bis\b|\bare\b|\bmeans\b|\brefers to\b|\bdefinition\b/i.test(r.snippet)) answersInSnippet++;
  }
  const score = Math.min(
    100,
    Math.round((listicles * 8 + questions * 12 + answersInSnippet * 6) / Math.max(1, serp.length / 10))
  );
  return {
    score,
    listicle_results: listicles,
    question_titles: questions,
    direct_answer_snippets: answersInSnippet,
    interpretation:
      score >= 70
        ? "SERP heavily rewards AI-friendly answer formats (lists, Q&A, definitions)."
        : score >= 40
        ? "Mixed SERP - AI Overviews can be triggered, but classic articles still rank."
        : "SERP is dominated by long-form / brand pages. AI Overviews unlikely to dominate.",
  };
}

// =====================================================================
// Public API
// =====================================================================
export async function analyzeSerp({ keyword, country = "US", language, limit = 10 }) {
  if (!keyword || typeof keyword !== "string") {
    throw new Error("analyzeSerp: 'keyword' is required");
  }
  const region = resolveRegion({ country, language });

  const { source, results } = await fetchSerp({ query: keyword, region, limit });

  if (!results.length) {
    throw new Error(
      `SERP scrape returned no results from ${source}. Try a different keyword or set a SERP API key.`
    );
  }

  const types = results.map((r) => ({ ...r, content_types: classifyResultType(r) }));
  const flatTypes = types.flatMap((r) => r.content_types);
  const typeDist = distribution(flatTypes);

  return {
    query: keyword,
    region,
    fetched_at: new Date().toISOString(),
    source,
    results: types,
    serp_pattern: {
      content_type_distribution: typeDist,
      dominant_format: Object.entries(typeDist).sort((a, b) => b[1] - a[1])[0]?.[0] || "article",
    },
    domain_diversity: domainDiversity(results),
    geo_language_fingerprint: geoLanguageFingerprint(results),
    ai_visibility_signals: aiVisibilitySignals(results),
  };
}
