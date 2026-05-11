// opportunity-scorer.js
// =====================================================================
// RANKERNAL AI — Opportunity Scorer
// Combines SERP signals + competitor benchmarks + intent clarity into
// a single 0–100 opportunity score with senior-level reasoning. The
// score answers: "How hard is it for a well-resourced site to break
// into the top 10 on this query, in this country, today?"
// =====================================================================

export function scoreOpportunity({ serp, intent, gap }) {
  if (!serp) throw new Error("scoreOpportunity: 'serp' is required");
  if (!intent) throw new Error("scoreOpportunity: 'intent' is required");

  // Component scores — each on 0–100 scale, higher = more opportunity.
  const components = {};

  // 1. Domain diversity — fragmented SERPs are easier to enter.
  const dr = serp.domain_diversity?.diversity_ratio ?? 0.5;
  components.serp_fragmentation = Math.round(dr * 100);

  // 2. AI visibility headroom — if SERP is begging for answer formats
  //    and few results actually deliver them, that's white space.
  const aivs = serp.ai_visibility_signals?.score ?? 0;
  // If AI visibility opportunities are HIGH but answers are FEW, we have headroom.
  const directAnswers = serp.ai_visibility_signals?.direct_answer_snippets ?? 0;
  const headroom = Math.max(0, aivs - directAnswers * 5);
  components.ai_answer_headroom = Math.min(100, Math.round(headroom));

  // 3. Content depth gap — low avg depth among competitors = depth attack works.
  const avgDepth = gap?.benchmarks?.avg_depth_score ?? 50;
  components.depth_attack_surface = Math.min(100, Math.max(0, 100 - avgDepth));

  // 4. Schema gap — fewer competitors with schema = quick rich-result win.
  const schemaTypes = Object.keys(gap?.benchmarks?.schema_adoption || {}).length;
  components.schema_gap = Math.min(100, Math.max(0, 100 - schemaTypes * 12));

  // 5. Intent clarity — the clearer the intent, the easier to engineer the page.
  components.intent_clarity = intent.confidence ?? 50;

  // 6. SERP authority concentration penalty — if .gov/.edu/wikipedia dominate
  //    OR a single domain holds 4+ slots, the SERP is hostile to newcomers.
  const topDomains = serp.domain_diversity?.top_domains || [];
  const singleDomainSlots = topDomains[0]?.count ?? 1;
  const authorityResults = (serp.results || []).filter((r) =>
    (r.content_types || []).some((t) => t === "authority" || t === "encyclopedia")
  ).length;
  let authorityPenalty = 0;
  authorityPenalty += singleDomainSlots >= 4 ? 35 : singleDomainSlots * 5;
  authorityPenalty += authorityResults * 8;
  components.authority_resistance = Math.min(100, Math.max(0, 100 - authorityPenalty));

  // Weighted aggregate.
  const weights = {
    serp_fragmentation: 0.18,
    ai_answer_headroom: 0.16,
    depth_attack_surface: 0.22,
    schema_gap: 0.12,
    intent_clarity: 0.12,
    authority_resistance: 0.2,
  };
  let composite = 0;
  for (const k of Object.keys(weights)) composite += components[k] * weights[k];
  composite = Math.round(composite);

  // Verdict + reasoning
  let verdict = "AVOID";
  if (composite >= 75) verdict = "ATTACK NOW";
  else if (composite >= 60) verdict = "HIGH PRIORITY";
  else if (composite >= 45) verdict = "WORKABLE";
  else if (composite >= 30) verdict = "MARGINAL";

  const reasoning = [];
  if (components.depth_attack_surface >= 70) {
    reasoning.push(
      `Competitor average depth is only ${avgDepth}/100 — a 2,500+ word, deeply structured asset will out-rank everything currently top-10.`
    );
  } else if (components.depth_attack_surface <= 25) {
    reasoning.push(
      `Competitors are already dense (avg depth ${avgDepth}/100). Depth-only plays will not win — you must differentiate on data, original research, or UX.`
    );
  }
  if (components.serp_fragmentation >= 80) {
    reasoning.push("SERP is highly fragmented — no single domain owns the query, top-10 entry is realistic.");
  } else if (components.serp_fragmentation <= 35) {
    reasoning.push(
      `SERP is concentrated (top domain holds ${singleDomainSlots} slots). Direct entry will be slow without authority transfer.`
    );
  }
  if (components.schema_gap >= 70) {
    reasoning.push(
      `Only ${schemaTypes} schema type(s) detected across the SERP. Implement Article + FAQ + HowTo + Breadcrumb to leapfrog into rich results.`
    );
  }
  if (components.ai_answer_headroom >= 60) {
    reasoning.push(
      `SERP shows ${aivs}/100 AI-visibility demand but only ${directAnswers} clean direct-answer snippets — open lane for an AI-optimised page.`
    );
  }
  if (components.authority_resistance <= 40) {
    reasoning.push(
      `Authority resistance is high (.gov/.edu/Wikipedia + concentrated domains). Plan a topic cluster + digital PR play before going head-to-head.`
    );
  }
  if (components.intent_clarity < 50) {
    reasoning.push(
      "Intent is fuzzy — a single page will struggle. Split the keyword into intent-pure clusters before producing content."
    );
  }

  return {
    score: composite,
    verdict,
    components,
    reasoning,
    confidence:
      Object.values(components).filter((v) => v > 0).length >= 5 ? "high" : "medium",
  };
}
