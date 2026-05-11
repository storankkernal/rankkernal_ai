// intent-classifier.js
// =====================================================================
// RANKERNAL AI — Search Intent Classifier
// Heuristic, deterministic intent decomposition. Returns a primary
// intent plus a confidence-weighted breakdown across the four classes
// (informational, commercial, transactional, navigational) plus
// modifiers (local, comparison, problem, brand) used downstream.
// =====================================================================

const PATTERNS = {
  informational: [
    /\bhow to\b/i,
    /\bwhat is\b/i,
    /\bwhat are\b/i,
    /\bwhy\b/i,
    /\bwhen\b/i,
    /\bwhere\b/i,
    /\bguide\b/i,
    /\btutorial\b/i,
    /\bexamples?\b/i,
    /\btips\b/i,
    /\bideas?\b/i,
    /\bdefinition\b/i,
    /\bmeaning\b/i,
    /\bvs\b/i,
    /\bdifference\b/i,
    /\bexplained\b/i,
  ],
  commercial: [
    /\bbest\b/i,
    /\btop \d+\b/i,
    /\breview(s)?\b/i,
    /\bcomparison\b/i,
    /\balternatives?\b/i,
    /\brecommend(ed)?\b/i,
    /\brated\b/i,
    /\bvs\b/i,
    /\bworth it\b/i,
    /\bfor (small|big|enterprise)\b/i,
  ],
  transactional: [
    /\bbuy\b/i,
    /\bprice\b/i,
    /\bpricing\b/i,
    /\bcost\b/i,
    /\bcheap(est)?\b/i,
    /\bdiscount\b/i,
    /\bdeal(s)?\b/i,
    /\bcoupon\b/i,
    /\bpromo\b/i,
    /\border\b/i,
    /\bshop\b/i,
    /\bsubscribe\b/i,
    /\bsignup\b/i,
    /\bdownload\b/i,
    /\bfree trial\b/i,
    /\bdemo\b/i,
    /\bquote\b/i,
    /\bbook\b/i,
    /\bhire\b/i,
  ],
  navigational: [
    /\blogin\b/i,
    /\bsign in\b/i,
    /\bdashboard\b/i,
    /\bofficial site\b/i,
    /\bwebsite\b/i,
    /\bcontact\b/i,
    /\baddress\b/i,
    /\bphone\b/i,
  ],
};

const MODIFIERS = {
  local: [
    /\bnear me\b/i,
    /\bin [a-z][a-z]+(,? [a-z]{2})?\b/i,
    /\b(london|new york|los angeles|paris|berlin|madrid|sydney|toronto|dubai)\b/i,
  ],
  comparison: [/\bvs\b/i, /\bversus\b/i, /\bcompared\b/i, /\bdifference between\b/i],
  problem: [/\bnot working\b/i, /\bbroken\b/i, /\berror\b/i, /\bfix\b/i, /\btroubleshoot\b/i],
  question: [/\?$/, /^(how|what|why|when|where|which|can|should|do|does|is|are)\b/i],
  brand_indicator: [/[A-Z][a-z]+\s+(io|ai|app|hq|inc|ltd|llc)\b/i],
};

function score(keyword, list) {
  let hits = 0;
  for (const r of list) if (r.test(keyword)) hits++;
  return hits;
}

function normaliseScores(raw) {
  const total = Object.values(raw).reduce((a, b) => a + b, 0);
  if (total === 0) {
    return { informational: 50, commercial: 20, transactional: 20, navigational: 10 };
  }
  const out = {};
  for (const k of Object.keys(raw)) out[k] = Math.round((raw[k] / total) * 100);
  // fix rounding drift
  const drift = 100 - Object.values(out).reduce((a, b) => a + b, 0);
  if (drift !== 0) {
    const top = Object.entries(out).sort((a, b) => b[1] - a[1])[0][0];
    out[top] += drift;
  }
  return out;
}

export function classifyIntent(keyword) {
  if (!keyword || typeof keyword !== "string") {
    throw new Error("classifyIntent: 'keyword' must be a string");
  }
  const k = keyword.trim();

  const raw = {
    informational: score(k, PATTERNS.informational),
    commercial: score(k, PATTERNS.commercial),
    transactional: score(k, PATTERNS.transactional),
    navigational: score(k, PATTERNS.navigational),
  };

  // Heuristic boosters when no obvious markers are present.
  if (raw.informational + raw.commercial + raw.transactional + raw.navigational === 0) {
    if (k.split(/\s+/).length >= 4) raw.informational += 1;
    else raw.commercial += 1;
  }

  const breakdown = normaliseScores(raw);
  const primary = Object.entries(breakdown).sort((a, b) => b[1] - a[1])[0][0];
  const confidence = breakdown[primary];

  const modifiers = {
    local: MODIFIERS.local.some((r) => r.test(k)),
    comparison: MODIFIERS.comparison.some((r) => r.test(k)),
    problem: MODIFIERS.problem.some((r) => r.test(k)),
    question: MODIFIERS.question.some((r) => r.test(k)),
    likely_brand_term: MODIFIERS.brand_indicator.some((r) => r.test(k)),
  };

  // Funnel mapping
  let funnel = "MOFU";
  if (primary === "informational") funnel = "TOFU";
  if (primary === "commercial") funnel = "MOFU";
  if (primary === "transactional") funnel = "BOFU";
  if (primary === "navigational") funnel = "BRAND";

  // Recommended page archetype
  let page_archetype = "long-form article";
  if (primary === "transactional") page_archetype = "product/landing page with strong CTA";
  else if (primary === "commercial") page_archetype = "comparison / 'best of' listicle with verdict";
  else if (modifiers.question) page_archetype = "Q&A page with FAQ schema";
  else if (modifiers.local) page_archetype = "local landing page with NAP + reviews";

  return {
    keyword: k,
    primary_intent: primary,
    confidence,
    breakdown,
    modifiers,
    funnel_stage: funnel,
    recommended_page_archetype: page_archetype,
    reasoning: buildReasoning(k, primary, breakdown, modifiers),
  };
}

function buildReasoning(k, primary, breakdown, mods) {
  const lines = [];
  lines.push(
    `Primary intent classified as "${primary}" with ${breakdown[primary]}% weight against the other three classes.`
  );
  const sorted = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  if (sorted[0][1] - sorted[1][1] < 15) {
    lines.push(
      `WARNING — weak separation between top intents (${sorted[0][0]}: ${sorted[0][1]}% vs ${sorted[1][0]}: ${sorted[1][1]}%). Treat this as a hybrid query and split the page into two distinct sections.`
    );
  }
  if (mods.local) lines.push("Local modifier detected — geo landing page with NAP and reviews is mandatory.");
  if (mods.comparison) lines.push("Comparison modifier detected — a verdict / comparison table is non-negotiable.");
  if (mods.problem) lines.push("Problem-solving modifier detected — lead with the fix above the fold.");
  if (mods.question) lines.push("Question phrasing detected — open with a 40–60 word direct answer for AI Overviews / featured snippets.");
  return lines.join(" ");
}
