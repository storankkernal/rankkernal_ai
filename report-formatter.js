// report-formatter.js
// =====================================================================
// RANKERNAL AI — Report Formatter
// Turns structured analysis output into a senior-consultant style
// markdown report. The MCP tools return both `data` (structured JSON
// for programmatic use) and `report` (human-readable markdown).
// =====================================================================

function bar(score, width = 20) {
  const filled = Math.max(0, Math.min(width, Math.round((score / 100) * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function fmtPct(n) {
  return `${n}%`;
}

export function formatSerpReport(serp) {
  const lines = [];
  lines.push(`# SERP ANALYSIS — "${serp.query}"`);
  lines.push(`**Region:** ${serp.region.country} (${serp.region.kl}) · **Fetched:** ${serp.fetched_at}`);
  lines.push("");
  lines.push("## Top results");
  for (const r of serp.results) {
    lines.push(`**${r.position}. ${r.title}**`);
    lines.push(`  ${r.domain} — \`${r.url}\``);
    lines.push(`  _${r.snippet.slice(0, 220)}${r.snippet.length > 220 ? "…" : ""}_`);
    lines.push(`  Type signals: ${(r.content_types || []).join(", ")}`);
    lines.push("");
  }
  lines.push("## SERP pattern");
  lines.push(`- Dominant format: **${serp.serp_pattern.dominant_format}**`);
  lines.push(`- Content-type distribution:`);
  for (const [k, v] of Object.entries(serp.serp_pattern.content_type_distribution)) {
    lines.push(`  - ${k}: ${v}`);
  }
  lines.push("");
  lines.push("## Domain diversity");
  lines.push(
    `- Unique domains: **${serp.domain_diversity.unique_domains}/${serp.domain_diversity.total_results}** · Concentration HHI: ${serp.domain_diversity.concentration_hhi}`
  );
  for (const d of serp.domain_diversity.top_domains) {
    lines.push(`  - ${d.domain} → ${d.count} slot(s)`);
  }
  lines.push("");
  lines.push("## GEO language fingerprint");
  lines.push(
    `- UK markers: ${serp.geo_language_fingerprint.uk_markers} · US markers: ${serp.geo_language_fingerprint.us_markers} · Lean: **${serp.geo_language_fingerprint.lean}**`
  );
  lines.push("");
  lines.push("## AI visibility signals");
  lines.push(`- Score: **${serp.ai_visibility_signals.score}/100**  ${bar(serp.ai_visibility_signals.score)}`);
  lines.push(`- Listicle results: ${serp.ai_visibility_signals.listicle_results}`);
  lines.push(`- Question titles: ${serp.ai_visibility_signals.question_titles}`);
  lines.push(`- Direct-answer snippets: ${serp.ai_visibility_signals.direct_answer_snippets}`);
  lines.push(`- _${serp.ai_visibility_signals.interpretation}_`);
  return lines.join("\n");
}

export function formatIntentReport(intent) {
  const lines = [];
  lines.push(`# INTENT CLASSIFICATION — "${intent.keyword}"`);
  lines.push(`**Primary intent:** ${intent.primary_intent.toUpperCase()} · **Confidence:** ${intent.confidence}%`);
  lines.push(`**Funnel stage:** ${intent.funnel_stage} · **Page archetype:** ${intent.recommended_page_archetype}`);
  lines.push("");
  lines.push("## Breakdown");
  for (const [k, v] of Object.entries(intent.breakdown)) {
    lines.push(`- ${k.padEnd(15)} ${bar(v)}  ${fmtPct(v)}`);
  }
  lines.push("");
  lines.push("## Modifiers");
  lines.push(
    Object.entries(intent.modifiers)
      .map(([k, v]) => `- ${k}: ${v ? "✅" : "—"}`)
      .join("\n")
  );
  lines.push("");
  lines.push("## Reasoning");
  lines.push(intent.reasoning);
  return lines.join("\n");
}

export function formatCompetitorReport(competitors, gap) {
  const lines = [];
  lines.push(`# COMPETITOR ANALYSIS`);
  lines.push("");
  for (const c of competitors) {
    if (!c.ok) {
      lines.push(`## ❌ ${c.url}`);
      lines.push(`Failed to crawl: ${c.error}`);
      lines.push("");
      continue;
    }
    lines.push(`## ${c.domain} — depth ${c.depth_score}/100  ${bar(c.depth_score)}`);
    lines.push(`URL: ${c.final_url}`);
    lines.push(`Title: "${c.meta.title}" (${(c.meta.title || "").length} chars)`);
    if (c.meta.meta_description)
      lines.push(`Meta: "${c.meta.meta_description.slice(0, 160)}"`);
    lines.push(
      `Words: **${c.content.word_count}** (${c.content.reading_time_min} min) · H1: ${c.headings_summary.h1.length} · H2: ${c.headings_summary.h2_count} · H3: ${c.headings_summary.h3_count}`
    );
    lines.push(
      `Schema: ${c.schemas.length ? c.schemas.map((s) => s.type).join(", ") : "none"} · hreflang: ${c.hreflang.length}`
    );
    lines.push(
      `Internal links: ${c.links.internal} · External: ${c.links.external} · Nofollow: ${c.links.nofollow}`
    );
    lines.push(
      `Images: ${c.media.images} (alt coverage ${c.media.alt_coverage_pct}%) · Videos: ${c.media.videos} · CTAs: ${c.cta_count}`
    );
    if (c.headings_summary.h2_sample.length > 0) {
      lines.push("Sample H2s:");
      for (const h of c.headings_summary.h2_sample.slice(0, 8)) lines.push(`  - ${h}`);
    }
    if (c.weaknesses.length > 0) {
      lines.push("**Weaknesses (attack points):**");
      for (const w of c.weaknesses) lines.push(`  - ${w}`);
    }
    lines.push("");
  }
  if (gap && !gap.error) {
    lines.push("## Gap matrix");
    lines.push(
      `- Sample: ${gap.competitors_analyzed} competitors · Avg words: ${gap.benchmarks.avg_word_count} · Avg H2: ${gap.benchmarks.avg_h2_count} · Avg depth: ${gap.benchmarks.avg_depth_score}/100`
    );
    if (Object.keys(gap.benchmarks.schema_adoption).length > 0) {
      lines.push("- Schema adoption across competitors:");
      for (const [k, v] of Object.entries(gap.benchmarks.schema_adoption))
        lines.push(`  - ${k}: ${v}`);
    }
    if (gap.common_topics.length > 0) {
      lines.push("- Common sub-topics (covered by ≥50% of competitors):");
      for (const t of gap.common_topics.slice(0, 15))
        lines.push(`  - ${t.topic} (${Math.round(t.coverage_ratio * 100)}% of competitors)`);
    }
    if (gap.weakest_competitor) lines.push(`- Weakest: ${gap.weakest_competitor}`);
    if (gap.strongest_competitor) lines.push(`- Strongest: ${gap.strongest_competitor}`);
  }
  return lines.join("\n");
}

export function formatOpportunityReport(op) {
  const lines = [];
  lines.push(`# OPPORTUNITY SCORE`);
  lines.push(`**Composite score: ${op.score}/100** — Verdict: **${op.verdict}**`);
  lines.push(bar(op.score, 30));
  lines.push("");
  lines.push("## Components");
  for (const [k, v] of Object.entries(op.components)) {
    lines.push(`- ${k.padEnd(25)} ${bar(v)}  ${v}/100`);
  }
  lines.push("");
  lines.push("## Senior-consultant reasoning");
  for (const r of op.reasoning) lines.push(`- ${r}`);
  lines.push("");
  lines.push(`Confidence in scoring: **${op.confidence}**`);
  return lines.join("\n");
}

export function formatStrategyReport(strategy, challenge) {
  const lines = [];
  lines.push(`# GEO SEO STRATEGY — "${strategy.target_keyword}"`);
  lines.push(`**Market:** ${strategy.region.country} (${strategy.region.language})`);
  lines.push("");
  if (challenge && challenge.has_blocking_objections) {
    lines.push("## ⚠️ Strategy gate — objections raised");
    for (const o of challenge.objections) lines.push(`- ❌ ${o}`);
    lines.push("");
    lines.push("**Counter-proposals:**");
    for (const c of challenge.counter_proposals) lines.push(`- 👉 ${c}`);
    lines.push("");
    lines.push("_The plan below is generated anyway, but address the objections first or it will under-perform._");
    lines.push("");
  }
  lines.push("## Page blueprint");
  const pb = strategy.page_blueprint;
  lines.push(`- Recommended title: **${pb.recommended_title}**`);
  lines.push(`- Meta description recipe: ${pb.meta_description_recipe}`);
  lines.push(`- Target word count: ${pb.target_word_count}`);
  lines.push(`- Target H2 count: ${pb.target_h2_count}`);
  lines.push(`- SERP-dominant format: ${pb.dominant_format_in_serp}`);
  lines.push(`- Schema stack: ${pb.schema_stack.join(" + ")}`);
  lines.push("");
  lines.push("## GEO targeting");
  for (const [k, v] of Object.entries(strategy.geo_targeting)) lines.push(`- ${k}: ${v}`);
  lines.push("");
  lines.push("## AI visibility optimisation");
  for (const [k, v] of Object.entries(strategy.ai_visibility_optimisation)) lines.push(`- **${k}**: ${v}`);
  lines.push("");
  lines.push("## Internal linking");
  lines.push(`- Source pages: ${strategy.interlinking.from_pages.join("; ")}`);
  lines.push(`- Anchor variations: ${strategy.interlinking.anchor_text_variations.join(", ")}`);
  lines.push(`- Rule: ${strategy.interlinking.rule}`);
  lines.push("");
  lines.push("## Execution plan");
  for (const phase of strategy.execution_plan) {
    lines.push(`### Phase ${phase.phase} — ${phase.title} (${phase.duration})`);
    for (const a of phase.actions) lines.push(`- ${a}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function formatTechnicalAuditReport(audit) {
  const lines = [];
  lines.push(`# TECHNICAL SEO AUDIT (SERP-relative)`);
  lines.push(`Sample size: ${audit.sample_size} competitor(s)`);
  lines.push("");
  lines.push("## SERP technical baseline (% of competitors passing)");
  for (const [k, v] of Object.entries(audit.serp_technical_baseline)) {
    lines.push(`- ${k.padEnd(35)} ${bar(v)}  ${fmtPct(v)}`);
  }
  lines.push("");
  lines.push("## Per-competitor technical state");
  for (const c of audit.per_competitor) {
    lines.push(`### ${c.url}`);
    lines.push(
      `- title: ${c.has_title ? "✅" : "❌"} (${c.title_length} chars) · meta: ${c.has_meta_description ? "✅" : "❌"} · canonical: ${c.has_canonical ? "✅" : "❌"} · OG: ${c.has_og ? "✅" : "❌"} · viewport: ${c.has_viewport ? "✅" : "❌"}`
    );
    lines.push(
      `- html lang: ${c.html_lang || "—"} · hreflang count: ${c.hreflang_count} · H1 count: ${c.h1_count} · schemas: ${c.schema_types.join(", ") || "none"}`
    );
    if (c.weaknesses.length) {
      lines.push("- weaknesses:");
      for (const w of c.weaknesses) lines.push(`  - ${w}`);
    }
  }
  lines.push("");
  lines.push("## Minimum bar to compete on this SERP");
  for (const x of audit.minimum_bar_to_compete) lines.push(`- ${x}`);
  return lines.join("\n");
}

export function formatWhyTheyRankReport(rows) {
  if (rows.error) return `# WHY THEY RANK\n\n${rows.error}`;
  const lines = [];
  lines.push(`# WHY THEY RANK`);
  for (const r of rows) {
    lines.push("");
    lines.push(`## ${r.domain} — depth ${r.depth_score}/100`);
    lines.push(r.competitor);
    lines.push("");
    lines.push("**Ranking drivers:**");
    for (const d of r.ranking_drivers) lines.push(`- ${d}`);
    if (r.attack_points.length) {
      lines.push("");
      lines.push("**Attack points (where to beat them):**");
      for (const a of r.attack_points) lines.push(`- ${a}`);
    }
    lines.push("");
    lines.push(`> ${r.one_line_verdict}`);
  }
  return lines.join("\n");
}

export function formatFullAnalysisReport({ serp, intent, competitors, gap, opportunity, strategy, challenge, audit, why }) {
  const sections = [];
  sections.push(`# RANKERNAL AI — FULL ANALYSIS`);
  sections.push(`**Keyword:** "${serp.query}" · **Market:** ${serp.region.country}`);
  sections.push(`**Generated:** ${new Date().toISOString()}`);
  sections.push("");
  sections.push("---");
  sections.push("");
  sections.push("## 1. Executive verdict");
  sections.push(`- Opportunity: **${opportunity.score}/100 — ${opportunity.verdict}**`);
  sections.push(`- Primary intent: **${intent.primary_intent}** (${intent.confidence}% confidence)`);
  sections.push(`- Funnel stage: ${intent.funnel_stage}`);
  sections.push(`- SERP dominant format: ${serp.serp_pattern.dominant_format}`);
  sections.push(`- AI visibility demand: ${serp.ai_visibility_signals.score}/100`);
  sections.push(`- GEO language lean: ${serp.geo_language_fingerprint.lean}`);
  sections.push("");
  sections.push("**Top reasoning:**");
  for (const r of opportunity.reasoning) sections.push(`- ${r}`);
  sections.push("");
  if (challenge && challenge.has_blocking_objections) {
    sections.push("## 2. Strategy gate — argumentative review");
    for (const o of challenge.objections) sections.push(`- ❌ ${o}`);
    sections.push("");
    sections.push("**Counter-proposals:**");
    for (const c of challenge.counter_proposals) sections.push(`- 👉 ${c}`);
    sections.push("");
  }
  sections.push("---");
  sections.push("");
  sections.push(formatIntentReport(intent));
  sections.push("\n---\n");
  sections.push(formatSerpReport(serp));
  sections.push("\n---\n");
  sections.push(formatCompetitorReport(competitors, gap));
  sections.push("\n---\n");
  sections.push(formatWhyTheyRankReport(why));
  sections.push("\n---\n");
  sections.push(formatTechnicalAuditReport(audit));
  sections.push("\n---\n");
  sections.push(formatOpportunityReport(opportunity));
  sections.push("\n---\n");
  sections.push(formatStrategyReport(strategy, challenge));
  return sections.join("\n");
}
