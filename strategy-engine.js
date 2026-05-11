// strategy-engine.js
// =====================================================================
// RANKERNAL AI - Strategy Engine
// Generates a GEO-aware execution plan AND an argumentative gate that
// rejects weak strategies with explicit reasoning. This is the layer
// that gives the connector its "senior consultant" voice.
// =====================================================================

import { resolveRegion } from "./serp-analyzer.js";

// Reject low-quality inputs BEFORE we burn cycles. Each rejection
// returns an actionable counter-proposal, never a blank "no".
export function challengeStrategy({ keyword, country, intent, opportunity, gap }) {
  const objections = [];
  const counter_proposals = [];

  if (!keyword || keyword.trim().length < 3) {
    objections.push("Keyword is too short / empty - there is no meaningful query to optimise for.");
    counter_proposals.push("Provide a keyword of 3+ characters or seed a topic for keyword expansion.");
  }

  // Single-word transactional or commercial keywords are almost always too broad.
  const wordCount = (keyword || "").trim().split(/\s+/).length;
  if (wordCount === 1 && intent && (intent.primary_intent === "commercial" || intent.primary_intent === "transactional")) {
    objections.push(
      `Single-word ${intent.primary_intent} keyword "${keyword}" is too broad. Average CPC and SERP authority will both be punishing - even ranking #1 will not convert efficiently.`
    );
    counter_proposals.push(
      `Cluster around modified long-tails (e.g. "${keyword} for [persona]", "${keyword} pricing", "${keyword} alternatives", "${keyword} in ${country || "your market"}").`
    );
  }

  if (intent && intent.confidence < 45) {
    objections.push(
      `Intent confidence is only ${intent.confidence}% - you are about to build a single page for two different audiences. It will rank for neither.`
    );
    counter_proposals.push(
      "Split the keyword into two intent-pure variants and produce one page per intent (informational hub + commercial landing)."
    );
  }

  if (opportunity && opportunity.score < 35) {
    objections.push(
      `Opportunity score ${opportunity.score}/100 - verdict "${opportunity.verdict}". Going direct would burn budget. Authority transfer or a pre-built topic cluster is required first.`
    );
    counter_proposals.push(
      "Build 4-6 supporting articles around adjacent informational queries (TOFU), interlink, then attack the head term."
    );
  }

  if (gap && gap.competitors_analyzed && gap.competitors_analyzed < 3) {
    objections.push(
      `Only ${gap.competitors_analyzed} competitor(s) successfully crawled. Strategic conclusions on this small a sample are not statistically defensible.`
    );
    counter_proposals.push("Re-run with at least 5 working competitor URLs (top-10 SERP results).");
  }

  return {
    has_blocking_objections: objections.length > 0,
    objections,
    counter_proposals,
  };
}

// Build the actual execution plan once challenges are addressed.
export function generateGeoStrategy({ keyword, country, language, intent, serp, gap, opportunity }) {
  const region = resolveRegion({ country, language });

  // 1. Title & meta strategy
  const benchmarkLength = gap?.benchmarks?.avg_word_count || 1500;
  const targetWordCount = Math.max(1500, Math.round(benchmarkLength * 1.4));
  const targetH2 = Math.max(8, (gap?.benchmarks?.avg_h2_count || 6) + 3);
  const dominantFormat = serp?.serp_pattern?.dominant_format || "article";

  const titleArchetypes = {
    listicle: `${pickNumber(keyword)} ${capitalise(keyword)} (${new Date().getFullYear()} ${region.country} Edition)`,
    guide: `${capitalise(keyword)}: The Complete ${region.country} Guide (${new Date().getFullYear()})`,
    comparison: `${capitalise(keyword)} Compared - Which Wins in ${region.country}?`,
    review: `${capitalise(keyword)} - Honest ${region.country} Review`,
    commercial: `${capitalise(keyword)}: Pricing, Plans & ROI for ${region.country} Buyers`,
    article: `${capitalise(keyword)} - Everything You Need to Know (${region.country})`,
  };
  const recommendedTitle = titleArchetypes[dominantFormat] || titleArchetypes.article;

  // 2. Schema stack
  const schemaStack = ["Article", "BreadcrumbList"];
  if (intent?.modifiers?.question) schemaStack.push("FAQPage");
  if (dominantFormat === "guide") schemaStack.push("HowTo");
  if (dominantFormat === "review") schemaStack.push("Review");
  if (intent?.primary_intent === "transactional") schemaStack.push("Product", "Offer");
  if (intent?.modifiers?.local) schemaStack.push("LocalBusiness");

  // 3. Internal linking plan
  const interlinking = buildInterlinkingPlan(keyword, intent);

  // 4. GEO targeting
  const geoTargeting = {
    primary_market: region.country,
    primary_language: region.language,
    serp_language_lean: serp?.geo_language_fingerprint?.lean || "neutral",
    hreflang_required: !!country && country !== "WORLD",
    currency_localization:
      intent?.primary_intent === "transactional"
        ? `Show prices in local currency for ${region.country}.`
        : "Currency localisation not critical for this intent.",
    spelling_rules:
      serp?.geo_language_fingerprint?.lean === "uk-english"
        ? "Use UK spelling (optimisation, organisation, behaviour). US spelling will hurt local trust."
        : serp?.geo_language_fingerprint?.lean === "us-english"
        ? "Use US spelling (optimization, organization, behavior). Avoid UK variants."
        : "Pick one spelling system and stay consistent - do not mix.",
  };

  // 5. AI answer optimisation
  const aiOptimisation = {
    opening_paragraph_format:
      "Lead with a 40-60 word direct answer to the query in plain language. AI Overviews and featured snippets prefer this format.",
    structured_qa_block: "Add an 8-12 question FAQ block with FAQPage schema, written as natural questions a human would type.",
    citations:
      "Cite at least 3 primary sources (industry reports, official docs, original studies). LLMs upweight content with verifiable references.",
    entity_mentions:
      "Mention the top 5-7 entities co-occurring on competitor pages (brands, products, locations) for topical completeness.",
  };

  // 6. Execution plan
  const execution_plan = [
    {
      phase: 1,
      title: "Foundation",
      duration: "Week 1",
      actions: [
        `Lock canonical URL pattern for the page (${region.country} variant).`,
        `Set <html lang="${region.language}"> and add hreflang cluster for adjacent markets.`,
        `Implement ${schemaStack.join(" + ")} JSON-LD before publishing.`,
        "Configure breadcrumb navigation matching the URL hierarchy.",
      ],
    },
    {
      phase: 2,
      title: "Content",
      duration: "Weeks 1-2",
      actions: [
        `Write to ~${targetWordCount} words with at least ${targetH2} H2 sections.`,
        `Lead with a 40-60 word AI-snippet-friendly answer.`,
        `Cover the ${gap?.common_topics?.length || 0} common competitor sub-topics, then add 3-5 the SERP does NOT cover (gap fill).`,
        "Add 1 original chart or proprietary data point - this is what makes you citable.",
        intent?.modifiers?.local
          ? "Include local NAP (Name, Address, Phone), service area, and 3+ local reviews."
          : "Skip local schema - query is not geo-modified.",
      ],
    },
    {
      phase: 3,
      title: "Conversion architecture",
      duration: "Week 2",
      actions:
        intent?.primary_intent === "transactional"
          ? [
              "Sticky CTA above the fold + repeated every ~600 words.",
              "Trust block (logos, reviews, guarantees) within first viewport.",
              "Pricing table with clear CTA per tier.",
              "Exit-intent secondary capture (newsletter / lead magnet).",
            ]
          : intent?.primary_intent === "commercial"
          ? [
              "Comparison table near the top with verdict column.",
              "'Our pick' callout box for the strongest option.",
              "Affiliate / outbound CTAs only after the verdict - never above it.",
            ]
          : [
              "End-of-article lead magnet (checklist, template).",
              "Related-articles widget pointing to two MOFU pages.",
              "Newsletter capture in the conclusion.",
            ],
    },
    {
      phase: 4,
      title: "Internal authority",
      duration: "Weeks 2-3",
      actions: [
        `Interlink from ${interlinking.from_pages.length} supporting pages with anchor variations: ${interlinking.anchor_text_variations.join(", ")}.`,
        "Add the new page to the relevant hub / pillar.",
        "Update XML sitemap and submit via Search Console.",
      ],
    },
    {
      phase: 5,
      title: "Off-page + monitoring",
      duration: "Weeks 3-8",
      actions: [
        "Digital PR pitch around the original data point - target 5 quality referring domains.",
        "Track position daily for the head term, weekly for the cluster.",
        `Re-evaluate at week 6: if page hasn't broken page 2, audit intent match (current opportunity score: ${opportunity?.score ?? "n/a"}/100).`,
      ],
    },
  ];

  return {
    region,
    target_keyword: keyword,
    intent_summary: intent
      ? { primary: intent.primary_intent, confidence: intent.confidence, funnel: intent.funnel_stage }
      : null,
    page_blueprint: {
      recommended_title: recommendedTitle,
      meta_description_recipe:
        "150-160 chars, include primary keyword in first 60, end with action verb (Learn / Compare / Get).",
      target_word_count: targetWordCount,
      target_h2_count: targetH2,
      dominant_format_in_serp: dominantFormat,
      schema_stack: schemaStack,
    },
    geo_targeting: geoTargeting,
    ai_visibility_optimisation: aiOptimisation,
    interlinking,
    execution_plan,
  };
}

function buildInterlinkingPlan(keyword, intent) {
  const k = keyword.toLowerCase();
  const variants = [
    k,
    `${k} guide`,
    `learn about ${k}`,
    `${k} explained`,
  ];
  if (intent?.primary_intent === "commercial") variants.push(`best ${k}`, `${k} compared`);
  if (intent?.primary_intent === "transactional") variants.push(`${k} pricing`, `buy ${k}`);
  return {
    from_pages: [
      "Pillar / hub page covering the parent topic",
      "2 most relevant TOFU informational articles",
      "1 case study or customer story (if available)",
      "Homepage (if topical relevance >= 60%)",
    ],
    anchor_text_variations: Array.from(new Set(variants)),
    rule: "Maximum 1 exact-match anchor per source page. Vary with partial-match and branded anchors.",
  };
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Deterministic listicle number derived from the keyword. Same keyword
// always produces the same number, so reports are reproducible (no
// Math.random() drift between runs of the same input).
function pickNumber(seed = "") {
  const opts = [7, 9, 11, 13, 15];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = ((h * 31) + seed.charCodeAt(i)) | 0;
  return opts[Math.abs(h) % opts.length];
}

// =====================================================================
// Why-they-rank explainer
// =====================================================================
export function explainWhyTheyRank({ serp, competitors }) {
  const ok = (competitors || []).filter((c) => c.ok);
  if (ok.length === 0) {
    return { error: "No successfully crawled competitors to explain." };
  }

  return ok.map((c, _idx) => {
    const reasons = [];
    if (c.content.word_count >= 1800) reasons.push(`Deep content (${c.content.word_count} words).`);
    if (c.headings_summary.h2_count >= 8)
      reasons.push(`Strong topical structure (${c.headings_summary.h2_count} H2 sections).`);
    if (c.schemas.length > 0)
      reasons.push(`Structured data (${c.schemas.map((s) => s.type).join(", ")}) - eligible for rich results.`);
    if (c.hreflang.length > 0) reasons.push(`Hreflang implemented (${c.hreflang.length} variants) - clean GEO targeting.`);
    if (c.media.images >= 5 && c.media.alt_coverage_pct >= 80)
      reasons.push(`${c.media.images} images with ${c.media.alt_coverage_pct}% alt coverage - image SEO + accessibility.`);
    if (c.media.videos > 0) reasons.push(`Embedded video - boosts dwell time.`);
    if (c.cta_count >= 3 && (c.meta.title.length || 0) > 0)
      reasons.push(`Clear conversion architecture (${c.cta_count} CTAs).`);
    if (c.links.internal >= 15) reasons.push(`Strong internal linking (${c.links.internal} internal links).`);
    if (c.depth_score >= 70) reasons.push(`Composite depth score ${c.depth_score}/100 - top-tier on-page execution.`);
    if (reasons.length === 0)
      reasons.push("No standout on-page reasons - likely ranking on domain authority and backlinks (off-page).");

    const attack_points = c.weaknesses.slice(0, 5);
    return {
      competitor: c.url,
      domain: c.domain,
      depth_score: c.depth_score,
      ranking_drivers: reasons,
      attack_points,
      one_line_verdict:
        c.depth_score >= 70
          ? "Strong page - beat with a deeper, more structured, more cited asset."
          : c.depth_score >= 50
          ? "Average page - a focused, well-schema'd piece will displace it."
          : "Weak page - easy displacement target. Prioritise."
    };
  });
}

// =====================================================================
// Technical SEO audit roll-up across competitors
// =====================================================================
export function technicalAuditSummary({ competitors }) {
  const ok = (competitors || []).filter((c) => c.ok);
  if (ok.length === 0) return { error: "No competitors crawled." };

  const checks = ok.map((c) => ({
    url: c.url,
    has_title: !!c.meta.title,
    title_length: c.meta.title?.length || 0,
    has_meta_description: !!c.meta.meta_description,
    has_canonical: !!c.meta.canonical,
    has_og: !!c.meta.og.title,
    has_viewport: !!c.meta.viewport,
    html_lang: c.meta.lang || null,
    schema_types: c.schemas.map((s) => s.type),
    hreflang_count: c.hreflang.length,
    h1_count: c.headings_summary.h1.length,
    weaknesses: c.weaknesses,
    depth_score: c.depth_score,
  }));

  const adoption = (predicate) => Math.round((checks.filter(predicate).length / checks.length) * 100);

  return {
    sample_size: checks.length,
    serp_technical_baseline: {
      title_present_pct: adoption((c) => c.has_title),
      meta_description_present_pct: adoption((c) => c.has_meta_description),
      canonical_present_pct: adoption((c) => c.has_canonical),
      og_present_pct: adoption((c) => c.has_og),
      viewport_present_pct: adoption((c) => c.has_viewport),
      hreflang_present_pct: adoption((c) => c.hreflang_count > 0),
      schema_present_pct: adoption((c) => c.schema_types.length > 0),
      single_h1_compliance_pct: adoption((c) => c.h1_count === 1),
    },
    per_competitor: checks,
    minimum_bar_to_compete: [
      "Single, descriptive H1 (50-60 chars).",
      "Title 50-60 chars, primary keyword in first 35.",
      "Meta description 140-160 chars, action-oriented end.",
      "Canonical URL set explicitly.",
      "OG tags + Twitter card for social SERPs.",
      "Article + BreadcrumbList JSON-LD as the absolute minimum schema stack.",
      "hreflang cluster if targeting >1 country.",
      "Mobile viewport meta + <html lang> matching the SERP language.",
    ],
  };
}
