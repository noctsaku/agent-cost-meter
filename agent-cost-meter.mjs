#!/usr/bin/env node
// Agent Cost Meter — a cost receipt per task, not another totals dashboard.
//
//   agent-cost start --label "Fix login loop"     snapshot branch + HEAD
//   ... work with your coding agent ...
//   agent-cost finish                             attribute log usage to the
//                                                 task, append a receipt to
//                                                 .agent-cost/ledger.jsonl
//   agent-cost receipt --pr                       PR-ready markdown block
//   agent-cost check --budget 5.00                exit 1 when over budget
//   agent-cost scan --file session.jsonl          one-off receipt for a log
//   agent-cost demo | rates
//
// Sources (v1): Claude Code JSONL (~/.claude/projects) and Codex JSONL
// (~/.codex/sessions). 100% local: no network, no telemetry, no account.
// Every dollar figure is an estimate at API-equivalent list price — on a
// subscription plan it is not a bill. Zero dependencies (Node >= 18); the
// browser demo embeds the exact core below.

// === AGENT COST CORE START ===

const ESTIMATE_LABEL = "estimated (API-equivalent list price; not a subscription bill)";
const ANTHROPIC_PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENAI_PRICING_URL = "https://developers.openai.com/api/docs/pricing";

// Bundled rate card: USD per million tokens, checked 2026-12-21 against the
// provider pricing pages above. A model with no sourced entry here is shown
// as "unpriced" — never $0, never a guessed rate. Override locally with
// .agent-cost/rates.json (same shape; an override entry replaces the
// bundled one for that model).
const RATE_CARD = {
  version: "2026-12-21",
  models: {
    // Anthropic — cacheRead is per-model (5% of input on Opus/Sonnet 5.5,
    // 2.5% on Fable 5.2, 10% on the rest); writes are 1.25x (5m) / 2x (1h).
    "claude-fable-5-2": { provider: "anthropic", input: 8, output: 40, cacheRead: 0.2, cacheWrite5m: 10, cacheWrite1h: 16, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-opus-5-5": { provider: "anthropic", input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-sonnet-5-5": { provider: "anthropic", input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5, cacheWrite1h: 4, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-haiku-5-5": {
      provider: "anthropic", input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite5m: 0.125, cacheWrite1h: 0.2,
      longContext: { threshold: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite5m: 0.625, cacheWrite1h: 1 },
      source: ANTHROPIC_PRICING_URL, effective: "2026-12-21",
    },
    "claude-opus-5": { provider: "anthropic", input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-opus-4-8": { provider: "anthropic", input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-opus-4-7": { provider: "anthropic", input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-opus-4-6": { provider: "anthropic", input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-opus-4-5": { provider: "anthropic", input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25, cacheWrite1h: 10, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-sonnet-5": { provider: "anthropic", input: 2, output: 10, cacheRead: 0.2, cacheWrite5m: 2.5, cacheWrite1h: 4, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-sonnet-4-6": { provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75, cacheWrite1h: 6, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    "claude-haiku-4-5": { provider: "anthropic", input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2, source: ANTHROPIC_PRICING_URL, effective: "2026-12-21" },
    // OpenAI — cached input is a subset of input_tokens and has its own
    // rate; there is no separate cache-write premium in the sourced card,
    // so Codex cache-write tokens stay inside input at the input rate.
    "gpt-5.5": { provider: "openai", input: 5, output: 30, cacheRead: 0.5, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.4": { provider: "openai", input: 2.5, output: 15, cacheRead: 0.25, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.4-mini": { provider: "openai", input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.4-nano": { provider: "openai", input: 0.2, output: 1.25, cacheRead: 0.02, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.3-codex": { provider: "openai", input: 1.75, output: 14, cacheRead: 0.175, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.2": { provider: "openai", input: 1.75, output: 14, cacheRead: 0.175, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.2-codex": { provider: "openai", input: 1.75, output: 14, cacheRead: 0.175, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.1": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.1-codex": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.1-codex-max": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5.1-codex-mini": { provider: "openai", input: 0.25, output: 2, cacheRead: 0.025, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5-codex": { provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5-mini": { provider: "openai", input: 0.25, output: 2, cacheRead: 0.025, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
    "gpt-5-nano": { provider: "openai", input: 0.05, output: 0.4, cacheRead: 0.005, cacheWrite5m: null, cacheWrite1h: null, source: OPENAI_PRICING_URL, effective: "2026-12-21" },
  },
};

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizeModelId(model) {
  let id = String(model || "").trim().toLowerCase();
  if (id.includes("/")) id = id.split("/").pop();
  return id;
}

// Exact match, then date-suffix-stripped match (claude-opus-4-5-20251101
// prices as claude-opus-4-5). Returns null when nothing sourced matches.
function findRate(model, rates) {
  const card = rates && rates.models ? rates.models : RATE_CARD.models;
  const id = normalizeModelId(model);
  if (!id) return null;
  if (card[id]) return { id, rate: card[id] };
  const stripped = id.replace(/-\d{8}$/, "").replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (stripped !== id && card[stripped]) return { id: stripped, rate: card[stripped] };
  return null;
}

function mergeRates(base, override) {
  const merged = { version: (base && base.version) || RATE_CARD.version, models: Object.assign({}, (base || RATE_CARD).models) };
  if (override && override.models) {
    for (const [k, v] of Object.entries(override.models)) merged.models[normalizeModelId(k)] = v;
  }
  return merged;
}

function eventTokens(e) {
  return e.inputTokens + e.outputTokens + e.cacheReadTokens + e.cacheWrite5mTokens + e.cacheWrite1hTokens + (e.cacheWriteInputTokens || 0);
}

function promptTokens(e) {
  return e.inputTokens + e.cacheReadTokens + e.cacheWrite5mTokens + e.cacheWrite1hTokens + (e.cacheWriteInputTokens || 0);
}

// Price one normalized event. Token classes with no sourced rate are
// counted as unpriced — never silently $0, never a guessed rate.
function priceEvent(e, rates) {
  const notes = [];
  const found = findRate(e.model, rates);
  if (!found) {
    return { cost: 0, priced: false, unpricedTokens: eventTokens(e), notes: [`No sourced rate for model "${e.model || "unknown"}" — tokens counted, cost unpriced. Add it to .agent-cost/rates.json to price it.`] };
  }
  let rate = found.rate;
  if (rate.longContext && promptTokens(e) > rate.longContext.threshold) {
    rate = Object.assign({}, rate, rate.longContext);
    notes.push(`Long-context tier applied for ${found.id} (prompt over ${rate.longContext ? rate.longContext.threshold : ""} tokens).`);
  }
  let cost = 0;
  let unpricedTokens = 0;
  const add = (tokens, perMillion, label) => {
    if (!tokens) return;
    if (perMillion == null || !Number.isFinite(Number(perMillion))) {
      unpricedTokens += tokens;
      notes.push(`No sourced ${label} rate for ${found.id} — those tokens are unpriced.`);
      return;
    }
    cost += (tokens * Number(perMillion)) / 1e6;
  };
  add(e.inputTokens, rate.input, "input");
  add(e.outputTokens, rate.output, "output");
  add(e.cacheReadTokens, rate.cacheRead, "cache-read");
  add(e.cacheWrite5mTokens, rate.cacheWrite5m, "5-minute cache-write");
  add(e.cacheWrite1hTokens, rate.cacheWrite1h, "1-hour cache-write");
  // Codex cache-write tokens are part of input_tokens and OpenAI publishes
  // no separate write premium in the sourced card: input rate, stated.
  add(e.cacheWriteInputTokens || 0, rate.input, "input");
  if (e.splitKnown === false && e.cacheWrite5mTokens > 0) {
    notes.push("Cache-write 5m/1h split unavailable in this log line; priced at the 5-minute rate.");
  }
  if (e.speed && String(e.speed).toLowerCase() !== "standard") {
    notes.push(`Turn ran at speed "${e.speed}"; priced at standard rates (fast-mode premium is not modeled).`);
  }
  return { cost, priced: unpricedTokens === 0, unpricedTokens, notes };
}

// ---------- JSONL parsing (tolerant: truncated lines are skipped+counted) ----------

function parseLines(text) {
  const records = [];
  let skipped = 0;
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      records.push(JSON.parse(t));
    } catch {
      skipped++;
    }
  }
  return { records, skipped };
}

function tsOf(v) {
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// Claude Code: one JSONL line per content block, every line of a response
// repeating the same usage — dedupe by message.id, keeping the largest
// (final) usage record. Sidechain lines (isSidechain, or files under a
// subagents/ directory) are subagent turns: attributed to the parent task,
// share shown separately. output_tokens already includes thinking; Claude
// reports no separate reasoning bucket.
function parseClaudeLog(text, opts) {
  const sidechainFile = Boolean(opts && opts.sidechainFile);
  const { records, skipped } = parseLines(text);
  const byId = new Map();
  let duplicatesDropped = 0;
  records.forEach((rec, i) => {
    if (!rec || rec.type !== "assistant" || !rec.message || !rec.message.usage) return;
    const u = rec.message.usage;
    const cc = u.cache_creation || {};
    const hasSplit = cc.ephemeral_5m_input_tokens != null || cc.ephemeral_1h_input_tokens != null;
    const totalWrite = num(u.cache_creation_input_tokens);
    let w5 = 0;
    let w1 = 0;
    let splitKnown = true;
    if (hasSplit) {
      w5 = num(cc.ephemeral_5m_input_tokens);
      w1 = num(cc.ephemeral_1h_input_tokens);
      const remainder = totalWrite - (w5 + w1);
      if (remainder > 0) w5 += remainder;
    } else {
      w5 = totalWrite;
      splitKnown = totalWrite === 0;
    }
    const ev = {
      id: rec.message.id || rec.requestId || `claude-line-${i}`,
      ts: tsOf(rec.timestamp),
      model: rec.message.model || "unknown",
      source: "claude",
      inputTokens: num(u.input_tokens),
      outputTokens: num(u.output_tokens),
      cacheReadTokens: num(u.cache_read_input_tokens),
      cacheWrite5mTokens: w5,
      cacheWrite1hTokens: w1,
      cacheWriteInputTokens: 0,
      reasoningTokens: 0,
      sidechain: rec.isSidechain === true || sidechainFile,
      splitKnown,
      speed: u.speed || null,
    };
    const prev = byId.get(ev.id);
    if (prev) {
      duplicatesDropped++;
      if (eventTokens(ev) >= eventTokens(prev)) byId.set(ev.id, ev);
    } else {
      byId.set(ev.id, ev);
    }
  });
  const events = [...byId.values()].sort((a, b) => (a.ts == null ? Infinity : a.ts) - (b.ts == null ? Infinity : b.ts));
  return { events, skipped, duplicatesDropped, source: "claude" };
}

function codexEvent(u, model, ts, i) {
  const inputTotal = num(u.input_tokens);
  const cached = num(u.cached_input_tokens);
  const write = num(u.cache_write_input_tokens);
  return {
    id: `codex-${i}`,
    ts,
    model: model || "unknown",
    source: "codex",
    // Codex input_tokens INCLUDES cached and cache-write tokens; the fresh
    // remainder is what pays the input rate.
    inputTokens: Math.max(0, inputTotal - cached - write),
    outputTokens: num(u.output_tokens),
    cacheReadTokens: cached,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    cacheWriteInputTokens: write,
    // Reasoning is a subset of output_tokens — shown for insight, never
    // billed twice.
    reasoningTokens: num(u.reasoning_output_tokens != null ? u.reasoning_output_tokens : u.reasoning_tokens),
    sidechain: false,
    splitKnown: true,
    speed: null,
  };
}

function sameTotals(a, b) {
  if (!a || !b) return false;
  return num(a.input_tokens) === num(b.input_tokens) && num(a.cached_input_tokens) === num(b.cached_input_tokens) &&
    num(a.output_tokens) === num(b.output_tokens) && num(a.total_tokens) === num(b.total_tokens);
}

function deltaUsage(total, prev) {
  const d = (k) => Math.max(0, num(total[k]) - num(prev ? prev[k] : 0));
  return {
    input_tokens: d("input_tokens"),
    cached_input_tokens: d("cached_input_tokens"),
    cache_write_input_tokens: d("cache_write_input_tokens"),
    output_tokens: d("output_tokens"),
    reasoning_output_tokens: d("reasoning_output_tokens"),
  };
}

// Codex: usage lives in event_msg/token_count records. last_token_usage is
// the per-call figure; total_token_usage is cumulative (differenced when
// last is absent). Repeated token_count lines with unchanged totals are
// rate-limit updates, not new calls; token_usage_record duplicates
// token_count and is ignored. The model comes from the latest turn_context.
// turn.completed usage (codex exec --json shape) is used only when a file
// has no token_count records, so the two shapes never double-count.
function parseCodexLog(text) {
  const { records, skipped } = parseLines(text);
  const events = [];
  const turnCompleted = [];
  let model = null;
  let prevTotal = null;
  let repeatsSkipped = 0;
  let sawTokenCount = false;
  records.forEach((rec, i) => {
    if (!rec) return;
    if (rec.type === "turn_context" && rec.payload && rec.payload.model) model = rec.payload.model;
    if (rec.type === "session_meta" && rec.payload && rec.payload.model) model = rec.payload.model;
    if (rec.type === "event_msg" && rec.payload && rec.payload.type === "token_count") {
      sawTokenCount = true;
      const info = rec.payload.info;
      if (!info) { repeatsSkipped++; return; }
      const total = info.total_token_usage || null;
      const last = info.last_token_usage || null;
      if (total && prevTotal && sameTotals(total, prevTotal)) { repeatsSkipped++; return; }
      let usage = null;
      if (last && (num(last.input_tokens) || num(last.output_tokens))) usage = last;
      else if (total) usage = deltaUsage(total, prevTotal);
      if (total) prevTotal = total;
      if (!usage) { repeatsSkipped++; return; }
      const ev = codexEvent(usage, model, tsOf(rec.timestamp), i);
      if (eventTokens(ev) === 0) { repeatsSkipped++; return; }
      events.push(ev);
      return;
    }
    if (rec.type === "turn.completed" && rec.usage) {
      turnCompleted.push(codexEvent(rec.usage, rec.model || model, tsOf(rec.timestamp), i));
    }
  });
  const out = sawTokenCount ? events : turnCompleted;
  out.sort((a, b) => (a.ts == null ? Infinity : a.ts) - (b.ts == null ? Infinity : b.ts));
  return { events: out, skipped, duplicatesDropped: repeatsSkipped, source: "codex" };
}

function detectSource(text) {
  const { records } = parseLines(String(text || "").slice(0, 200000));
  for (const rec of records.slice(0, 200)) {
    if (!rec) continue;
    if (rec.type === "assistant" && rec.message && rec.message.usage) return "claude";
    if (rec.type === "event_msg" || rec.type === "session_meta" || rec.type === "turn.completed" || rec.type === "turn_context") return "codex";
  }
  return "unknown";
}

function parseLog(text, source, opts) {
  const src = !source || source === "auto" ? detectSource(text) : source;
  if (src === "claude") return parseClaudeLog(text, opts);
  if (src === "codex") return parseCodexLog(text);
  return { events: [], skipped: 0, duplicatesDropped: 0, source: "unknown" };
}

// ---------- receipt ----------

function formatUSD(v) {
  if (!Number.isFinite(v) || v === 0) return "$0.00";
  return v < 0.01 ? "$" + v.toFixed(4) : "$" + v.toFixed(2);
}

function fmtInt(n) {
  return Math.round(n).toLocaleString("en-US");
}

function buildReceipt(input) {
  const events = (input.events || []).slice().sort((a, b) => (a.ts == null ? Infinity : a.ts) - (b.ts == null ? Infinity : b.ts));
  const rates = input.rates || RATE_CARD;
  const byModel = {};
  const notes = [];
  let totalCost = 0;
  let unpricedTokens = 0;
  let subTokens = 0;
  let subCost = 0;
  let cacheReadTotal = 0;
  let promptTotal = 0;
  let longest = null;
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheWriteInputTokens: 0, reasoningTokens: 0, tokens: 0 };

  for (const e of events) {
    const p = priceEvent(e, rates);
    for (const n of p.notes) if (!notes.includes(n)) notes.push(n);
    totalCost += p.cost;
    unpricedTokens += p.unpricedTokens;
    const key = e.model || "unknown";
    if (!byModel[key]) byModel[key] = { model: key, turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheWriteInputTokens: 0, reasoningTokens: 0, tokens: 0, cost: 0, unpricedTokens: 0 };
    const m = byModel[key];
    m.turns++;
    m.inputTokens += e.inputTokens;
    m.outputTokens += e.outputTokens;
    m.cacheReadTokens += e.cacheReadTokens;
    m.cacheWrite5mTokens += e.cacheWrite5mTokens;
    m.cacheWrite1hTokens += e.cacheWrite1hTokens;
    m.cacheWriteInputTokens += e.cacheWriteInputTokens || 0;
    m.reasoningTokens += e.reasoningTokens || 0;
    m.tokens += eventTokens(e);
    m.cost += p.cost;
    m.unpricedTokens += p.unpricedTokens;
    totals.inputTokens += e.inputTokens;
    totals.outputTokens += e.outputTokens;
    totals.cacheReadTokens += e.cacheReadTokens;
    totals.cacheWrite5mTokens += e.cacheWrite5mTokens;
    totals.cacheWrite1hTokens += e.cacheWrite1hTokens;
    totals.cacheWriteInputTokens += e.cacheWriteInputTokens || 0;
    totals.reasoningTokens += e.reasoningTokens || 0;
    totals.tokens += eventTokens(e);
    cacheReadTotal += e.cacheReadTokens;
    promptTotal += promptTokens(e);
    if (e.sidechain) { subTokens += eventTokens(e); subCost += p.cost; }
    const score = p.cost > 0 ? p.cost : 0;
    if (!longest || score > longest.cost || (score === longest.cost && eventTokens(e) > longest.tokens)) {
      longest = { model: key, ts: e.ts ? new Date(e.ts).toISOString() : null, cost: p.cost, tokens: eventTokens(e), sidechain: Boolean(e.sidechain) };
    }
  }

  if (input.skippedLines) notes.push(`${input.skippedLines} log line(s) could not be parsed (truncated or corrupt) and were skipped.`);
  if (input.duplicatesDropped) notes.push(`${input.duplicatesDropped} duplicate/repeated log record(s) were counted once, not per line.`);
  if (events.length === 0) notes.push("No agent usage was found in the task window. If the agent ran, check the log directory flags (--claude-dir / --codex-dir).");

  const git = input.git || { branch: null, startHead: null, endHead: null, commits: [], filesChanged: null, note: null };
  const tsList = events.map((e) => e.ts).filter((t) => t != null);
  return {
    version: 1,
    kind: "agent-cost-receipt",
    task: {
      label: (input.task && input.task.label) || "Untitled task",
      issue: (input.task && input.task.issue) || null,
      pr: (input.task && input.task.pr) || null,
      startedAt: (input.task && input.task.startedAt) || null,
      finishedAt: (input.task && input.task.finishedAt) || null,
    },
    window: {
      firstTurnAt: tsList.length ? new Date(Math.min(...tsList)).toISOString() : null,
      lastTurnAt: tsList.length ? new Date(Math.max(...tsList)).toISOString() : null,
    },
    turns: events.length,
    totals,
    byModel: Object.values(byModel).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
    estimatedCostUsd: totalCost,
    unpricedTokens,
    fullyPriced: unpricedTokens === 0,
    estimateLabel: ESTIMATE_LABEL,
    subagent: {
      tokens: subTokens,
      cost: subCost,
      tokenSharePct: totals.tokens ? (subTokens / totals.tokens) * 100 : 0,
      costSharePct: totalCost ? (subCost / totalCost) * 100 : 0,
    },
    cacheReadSharePct: promptTotal ? (cacheReadTotal / promptTotal) * 100 : 0,
    longestTurn: longest,
    git,
    notes,
    ratesVersion: rates.version || RATE_CARD.version,
  };
}

function checkBudget(receipt, budget) {
  const b = Number(budget);
  const estimated = receipt.estimatedCostUsd || 0;
  const pass = Number.isFinite(b) && estimated <= b;
  return {
    budget: b,
    estimated,
    pass,
    overBy: pass ? 0 : estimated - b,
    fullyPriced: receipt.fullyPriced !== false,
    unpricedTokens: receipt.unpricedTokens || 0,
    message: pass
      ? `Within budget: ${formatUSD(estimated)} of ${formatUSD(b)} (${ESTIMATE_LABEL}).`
      : `Over budget: ${formatUSD(estimated)} exceeds ${formatUSD(b)} by ${formatUSD(estimated - b)} (${ESTIMATE_LABEL}).`,
  };
}

function formatReceiptText(r) {
  const lines = [];
  lines.push(`🧾 Agent cost receipt — ${r.task.label}`);
  if (r.git.branch) lines.push(`Branch: ${r.git.branch}${r.git.startHead ? `  (${String(r.git.startHead).slice(0, 7)} → ${String(r.git.endHead || "").slice(0, 7)})` : ""}`);
  lines.push(`Turns: ${r.turns}  ·  Tokens: ${fmtInt(r.totals.tokens)} (in ${fmtInt(r.totals.inputTokens)} / out ${fmtInt(r.totals.outputTokens)} / cache-read ${fmtInt(r.totals.cacheReadTokens)} / cache-write ${fmtInt(r.totals.cacheWrite5mTokens + r.totals.cacheWrite1hTokens + r.totals.cacheWriteInputTokens)})`);
  for (const m of r.byModel) {
    lines.push(`  ${m.model}: ${m.turns} turn(s), ${fmtInt(m.tokens)} tokens — ${m.unpricedTokens ? "unpriced (" + fmtInt(m.unpricedTokens) + " tokens)" : formatUSD(m.cost)}`);
  }
  lines.push(`Estimated cost: ${formatUSD(r.estimatedCostUsd)} — ${ESTIMATE_LABEL}.`);
  if (!r.fullyPriced) lines.push(`⚠️ ${fmtInt(r.unpricedTokens)} token(s) had no sourced rate and are not included in the estimate.`);
  lines.push(`Subagent share: ${r.subagent.costSharePct.toFixed(1)}% of estimated cost (${r.subagent.tokenSharePct.toFixed(1)}% of tokens). Cache-read share of prompt: ${r.cacheReadSharePct.toFixed(1)}%.`);
  if (r.longestTurn) lines.push(`Longest turn: ${r.longestTurn.model}, ${formatUSD(r.longestTurn.cost)} (${fmtInt(r.longestTurn.tokens)} tokens)${r.longestTurn.sidechain ? ", subagent" : ""}.`);
  if (r.git.commits && r.git.commits.length) {
    lines.push(`Commits in window: ${r.git.commits.length}${r.git.filesChanged != null ? `, files changed: ${r.git.filesChanged}` : ""}.`);
    for (const c of r.git.commits.slice(0, 10)) lines.push(`  ${c.sha} ${c.subject}`);
  } else if (r.git.note) {
    lines.push(r.git.note);
  } else {
    lines.push("No commits were made in this window.");
  }
  for (const n of r.notes) lines.push(`Note: ${n}`);
  return lines.join("\n");
}

function formatPRBlock(r) {
  const lines = [];
  lines.push("### 🧾 Agent cost receipt");
  lines.push("");
  lines.push(`**Task:** ${r.task.label}${r.task.issue ? ` (issue #${r.task.issue})` : ""}${r.git.branch ? ` · **Branch:** \`${r.git.branch}\`` : ""}`);
  lines.push("");
  lines.push("| Model | Turns | Input | Output | Cache read | Cache write | Est. cost |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const m of r.byModel) {
    lines.push(`| ${m.model} | ${m.turns} | ${fmtInt(m.inputTokens)} | ${fmtInt(m.outputTokens)} | ${fmtInt(m.cacheReadTokens)} | ${fmtInt(m.cacheWrite5mTokens + m.cacheWrite1hTokens + m.cacheWriteInputTokens)} | ${m.unpricedTokens && m.cost === 0 ? "unpriced" : formatUSD(m.cost)} |`);
  }
  lines.push("");
  lines.push(`**Estimated cost: ${formatUSD(r.estimatedCostUsd)}** — ${ESTIMATE_LABEL}.`);
  lines.push(`- Subagent share: ${r.subagent.costSharePct.toFixed(1)}% of estimated cost (${r.subagent.tokenSharePct.toFixed(1)}% of tokens)`);
  lines.push(`- Cache-read share of prompt tokens: ${r.cacheReadSharePct.toFixed(1)}%`);
  if (r.longestTurn) lines.push(`- Longest turn: ${r.longestTurn.model}, ${formatUSD(r.longestTurn.cost)} (${fmtInt(r.longestTurn.tokens)} tokens)`);
  if (r.git.commits && r.git.commits.length) lines.push(`- Commits in window: ${r.git.commits.length}${r.git.filesChanged != null ? ` · Files changed: ${r.git.filesChanged}` : ""}`);
  else lines.push("- No commits were made in this window.");
  if (!r.fullyPriced) lines.push(`- ⚠️ ${fmtInt(r.unpricedTokens)} token(s) had no sourced rate and are excluded from the estimate.`);
  lines.push("");
  lines.push(`<sub>Generated locally by [Agent Cost Meter](https://github.com/noctsaku/agent-cost-meter) · rate card ${r.ratesVersion} · receipts store numbers only, never prompt text.</sub>`);
  return lines.join("\n");
}

// Built-in samples for the demo + CLI. Numbers only — no real prompt text.
const SAMPLE_CLAUDE = [
  { type: "assistant", timestamp: "2026-12-21T10:00:00.000Z", sessionId: "sample", requestId: "req_1", message: { id: "msg_1", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 } }, content: [{ type: "text", text: "sample" }] } },
  { type: "assistant", timestamp: "2026-12-21T10:00:01.000Z", sessionId: "sample", requestId: "req_1", message: { id: "msg_1", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 } }, content: [{ type: "tool_use", name: "sample" }] } },
  { type: "assistant", timestamp: "2026-12-21T10:02:00.000Z", sessionId: "sample", requestId: "req_2", message: { id: "msg_2", model: "claude-sonnet-5-5", usage: { input_tokens: 500, output_tokens: 1000, cache_read_input_tokens: 20000, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 } }, content: [{ type: "text", text: "sample" }] } },
  { type: "assistant", timestamp: "2026-12-21T10:03:00.000Z", sessionId: "sample", requestId: "req_3", isSidechain: true, message: { id: "msg_3", model: "claude-haiku-5-5", usage: { input_tokens: 2000, output_tokens: 300, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 }, content: [{ type: "text", text: "sample subagent" }] } },
].map((o) => JSON.stringify(o)).join("\n") + "\n";

const SAMPLE_CODEX = [
  { timestamp: "2026-12-21T11:00:00.000Z", type: "session_meta", payload: { id: "sample-session", cwd: "/sample" } },
  { timestamp: "2026-12-21T11:00:01.000Z", type: "turn_context", payload: { model: "gpt-5.3-codex" } },
  { timestamp: "2026-12-21T11:01:00.000Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 30000, cached_input_tokens: 24000, output_tokens: 1000, reasoning_output_tokens: 400, total_tokens: 31000 }, last_token_usage: { input_tokens: 30000, cached_input_tokens: 24000, output_tokens: 1000, reasoning_output_tokens: 400, total_tokens: 31000 } } } },
  { timestamp: "2026-12-21T11:01:05.000Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 30000, cached_input_tokens: 24000, output_tokens: 1000, reasoning_output_tokens: 400, total_tokens: 31000 }, last_token_usage: { input_tokens: 30000, cached_input_tokens: 24000, output_tokens: 1000, reasoning_output_tokens: 400, total_tokens: 31000 } } } },
  { timestamp: "2026-12-21T11:03:00.000Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 55000, cached_input_tokens: 48000, output_tokens: 1800, reasoning_output_tokens: 700, total_tokens: 56800 }, last_token_usage: { input_tokens: 25000, cached_input_tokens: 24000, output_tokens: 800, reasoning_output_tokens: 300, total_tokens: 25800 } } } },
].map((o) => JSON.stringify(o)).join("\n") + "\n";

const SAMPLES = { claude: SAMPLE_CLAUDE, codex: SAMPLE_CODEX };

// === AGENT COST CORE END ===

// ---------- CLI (Node only; the browser demo embeds the core above) ----------

const isMain = typeof process !== "undefined" && process.argv && process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href;

if (isMain) {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const os = await import("node:os");
  const { execFileSync } = await import("node:child_process");

  const args = process.argv.slice(2);
  const cmd = args[0] || "demo";
  const flag = (name, dflt) => {
    const i = args.indexOf("--" + name);
    return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
  };
  const has = (name) => args.includes("--" + name);
  const cwd = process.cwd();
  const ledgerDir = path.join(cwd, ".agent-cost");
  const currentPath = path.join(ledgerDir, "current.json");
  const ledgerPath = path.join(ledgerDir, "ledger.jsonl");

  function git(gitArgs) {
    try {
      return execFileSync("git", gitArgs, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  }

  function gitSnapshot() {
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
    const head = git(["rev-parse", "HEAD"]);
    return { branch: branch || null, head: head || null };
  }

  function gitWindow(startHead) {
    const snap = gitSnapshot();
    if (!startHead || !snap.head) {
      return { branch: snap.branch, startHead: startHead || null, endHead: snap.head, commits: [], filesChanged: null, note: "Git state unavailable (not a git repository, or no commits yet) — receipt covers agent usage only." };
    }
    if (startHead === snap.head) {
      return { branch: snap.branch, startHead, endHead: snap.head, commits: [], filesChanged: 0, note: null };
    }
    const log = git(["log", "--format=%h%x09%s", `${startHead}..HEAD`]);
    const commits = (log || "").split("\n").filter(Boolean).map((l) => {
      const [sha, ...rest] = l.split("\t");
      return { sha, subject: rest.join("\t") };
    });
    const diff = git(["diff", "--name-only", `${startHead}..HEAD`]);
    const filesChanged = diff == null ? null : diff.split("\n").filter(Boolean).length;
    return { branch: snap.branch, startHead, endHead: snap.head, commits, filesChanged, note: null };
  }

  function loadRates() {
    const ratesPath = path.join(ledgerDir, "rates.json");
    if (fs.existsSync(ratesPath)) {
      try {
        return mergeRates(RATE_CARD, JSON.parse(fs.readFileSync(ratesPath, "utf8")));
      } catch (e) {
        console.error(`Warning: .agent-cost/rates.json could not be parsed (${e.message}); using the bundled rate card.`);
      }
    }
    return RATE_CARD;
  }

  function walkJsonl(dir, out) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkJsonl(p, out);
      else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
    }
    return out;
  }

  function collectEvents(fromMs, toMs) {
    const claudeDir = flag("claude-dir", process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, "projects") : path.join(os.homedir(), ".claude", "projects"));
    const codexDir = flag("codex-dir", process.env.CODEX_HOME ? path.join(process.env.CODEX_HOME, "sessions") : path.join(os.homedir(), ".codex", "sessions"));
    const events = [];
    let skippedLines = 0;
    let duplicatesDropped = 0;
    let filesScanned = 0;
    const ingest = (file, source) => {
      let text;
      try { text = fs.readFileSync(file, "utf8"); } catch { return; }
      filesScanned++;
      const sidechainFile = file.split(path.sep).includes("subagents");
      const parsed = parseLog(text, source, { sidechainFile });
      skippedLines += parsed.skipped;
      duplicatesDropped += parsed.duplicatesDropped;
      for (const e of parsed.events) {
        if (e.ts == null) continue;
        if (fromMs != null && e.ts < fromMs) continue;
        if (toMs != null && e.ts > toMs) continue;
        events.push(e);
      }
    };
    if (!has("no-claude")) for (const f of walkJsonl(claudeDir, [])) ingest(f, "claude");
    if (!has("no-codex")) for (const f of walkJsonl(codexDir, [])) ingest(f, "codex");
    return { events, skippedLines, duplicatesDropped, filesScanned };
  }

  function appendLedger(entry) {
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.appendFileSync(ledgerPath, JSON.stringify(entry) + "\n");
  }

  function lastReceipt() {
    if (!fs.existsSync(ledgerPath)) return null;
    const lines = fs.readFileSync(ledgerPath, "utf8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const e = JSON.parse(lines[i]);
        if (e.type === "receipt" && e.receipt) return e.receipt;
      } catch { /* skip corrupt ledger lines */ }
    }
    return null;
  }

  function readCurrent() {
    if (!fs.existsSync(currentPath)) return null;
    try { return JSON.parse(fs.readFileSync(currentPath, "utf8")); } catch { return null; }
  }

  function liveReceipt(current) {
    const fromMs = Date.parse(current.startedAt);
    const toMs = Date.now();
    const { events, skippedLines, duplicatesDropped } = collectEvents(fromMs, toMs);
    return buildReceipt({
      events,
      task: { label: current.label, issue: current.issue, pr: current.pr, startedAt: current.startedAt, finishedAt: new Date(toMs).toISOString() },
      git: gitWindow(current.head),
      rates: loadRates(),
      skippedLines,
      duplicatesDropped,
    });
  }

  if (cmd === "start") {
    const label = flag("label", args.slice(1).filter((a) => !a.startsWith("--")).join(" ")) || "Untitled task";
    if (fs.existsSync(currentPath) && !has("force")) {
      console.error("A task is already open (.agent-cost/current.json). Run `finish` first, or re-run with --force to replace it.");
      process.exit(2);
    }
    const snap = gitSnapshot();
    const current = {
      label,
      issue: flag("issue", null),
      pr: flag("pr", null),
      startedAt: new Date().toISOString(),
      branch: snap.branch,
      head: snap.head,
    };
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(currentPath, JSON.stringify(current, null, 2) + "\n");
    appendLedger({ type: "start", ...current });
    console.log(`▶️ Task started: "${label}"${snap.branch ? ` on ${snap.branch} @ ${String(snap.head || "").slice(0, 7)}` : " (no git repo detected)"}. Work with your agent, then run: agent-cost finish`);
  } else if (cmd === "finish") {
    let current = readCurrent();
    if (!current) {
      const since = flag("since", null);
      if (!since) {
        console.error("No open task. Run `start` first, or pass --since <ISO time> --label \"...\".");
        process.exit(2);
      }
      current = { label: flag("label", "Ad-hoc task"), issue: flag("issue", null), pr: flag("pr", null), startedAt: new Date(since).toISOString(), head: flag("from-head", null) };
    }
    const receipt = liveReceipt(current);
    appendLedger({ type: "receipt", receipt });
    try { fs.unlinkSync(currentPath); } catch { /* already gone */ }
    console.log(formatReceiptText(receipt));
    console.log("\nReceipt appended to .agent-cost/ledger.jsonl. PR block: agent-cost receipt --pr");
  } else if (cmd === "receipt") {
    const receipt = lastReceipt();
    if (!receipt) {
      console.error("No receipt in .agent-cost/ledger.jsonl yet. Run `start`, work, then `finish`.");
      process.exit(2);
    }
    console.log(has("pr") ? formatPRBlock(receipt) : formatReceiptText(receipt));
  } else if (cmd === "check") {
    const budgetRaw = flag("budget", null);
    const budget = Number(budgetRaw);
    if (budgetRaw == null || !Number.isFinite(budget) || budget <= 0) {
      console.error("Usage: agent-cost check --budget 5.00");
      process.exit(2);
    }
    const current = readCurrent();
    const receipt = current ? liveReceipt(current) : lastReceipt();
    if (!receipt) {
      console.error("Nothing to check: no open task and no receipt yet. Run `start` first.");
      process.exit(2);
    }
    const verdict = checkBudget(receipt, budget);
    console.log((verdict.pass ? "✅ " : "🚧 ") + verdict.message);
    if (!verdict.fullyPriced) console.log(`⚠️ ${fmtInt(verdict.unpricedTokens)} token(s) are unpriced and outside this gate — the verdict covers the priced portion only.`);
    console.log(current ? "(Live estimate for the open task; run `finish` to store the receipt.)" : "(Checked against the last stored receipt.)");
    process.exit(verdict.pass ? 0 : 1);
  } else if (cmd === "scan") {
    const file = flag("file", null);
    if (!file) {
      console.error("Usage: agent-cost scan --file <session.jsonl> [--source claude|codex] [--budget 5.00]");
      process.exit(2);
    }
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) {
      console.error(`Cannot read ${file}: ${e.message}`);
      process.exit(2);
    }
    const parsed = parseLog(text, flag("source", "auto"), { sidechainFile: file.split(path.sep).includes("subagents") });
    const receipt = buildReceipt({
      events: parsed.events,
      task: { label: flag("label", `Scan of ${path.basename(file)}`) },
      git: { branch: null, startHead: null, endHead: null, commits: [], filesChanged: null, note: "Scan mode: no git window — use start/finish inside a repo to tie cost to commits." },
      rates: loadRates(),
      skippedLines: parsed.skipped,
      duplicatesDropped: parsed.duplicatesDropped,
    });
    console.log(has("pr") ? formatPRBlock(receipt) : formatReceiptText(receipt));
    if (has("budget")) {
      const verdict = checkBudget(receipt, Number(flag("budget", "0")));
      console.log((verdict.pass ? "✅ " : "🚧 ") + verdict.message);
      process.exit(verdict.pass ? 0 : 1);
    }
  } else if (cmd === "rates") {
    const rates = loadRates();
    console.log(`Rate card ${rates.version} (USD per million tokens; ${ESTIMATE_LABEL})`);
    for (const [id, r] of Object.entries(rates.models)) {
      console.log(`${id}  in ${r.input}  out ${r.output}  cache-read ${r.cacheRead == null ? "—" : r.cacheRead}  write-5m ${r.cacheWrite5m == null ? "—" : r.cacheWrite5m}  write-1h ${r.cacheWrite1h == null ? "—" : r.cacheWrite1h}  (${r.source || "local override"}, ${r.effective || "override"})`);
    }
    console.log("Models not listed are unpriced. Override with .agent-cost/rates.json.");
  } else if (cmd === "demo") {
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const parsed = parseLog(sample, name);
      const receipt = buildReceipt({
        events: parsed.events,
        task: { label: `Demo task (${name} sample)` },
        git: { branch: "demo", startHead: "aaaaaaa", endHead: "bbbbbbb", commits: [{ sha: "bbbbbbb", subject: "Demo commit" }], filesChanged: 3, note: null },
        rates: RATE_CARD,
        skippedLines: parsed.skipped,
        duplicatesDropped: parsed.duplicatesDropped,
      });
      console.log("\n=== " + name + " sample ===\n" + formatReceiptText(receipt));
    }
  } else {
    console.log("Usage: agent-cost [start|finish|receipt|check|scan|demo|rates] — see the header comment in agent-cost-meter.mjs.");
    process.exit(2);
  }
}

export { RATE_CARD, ESTIMATE_LABEL, SAMPLES, findRate, mergeRates, parseClaudeLog, parseCodexLog, parseLog, detectSource, priceEvent, buildReceipt, checkBudget, formatReceiptText, formatPRBlock, formatUSD, eventTokens };
