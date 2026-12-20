import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RATE_CARD, SAMPLES, findRate, mergeRates, parseClaudeLog, parseCodexLog, parseLog,
  priceEvent, buildReceipt, checkBudget, formatPRBlock, formatReceiptText,
} from "../agent-cost-meter.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "agent-cost-meter.mjs");
const approx = (a, b) => Math.abs(a - b) < 1e-9;

function claudeLine({ id, ts, model = "claude-sonnet-5-5", usage, sidechain = false }) {
  return JSON.stringify({
    type: "assistant", timestamp: ts, sessionId: "s1", requestId: "req-" + id,
    ...(sidechain ? { isSidechain: true } : {}),
    message: { id, model, usage, content: [{ type: "text", text: "x" }] },
  });
}

function receiptFrom(text, source = "claude", extra = {}) {
  const parsed = parseLog(text, source);
  return {
    parsed,
    receipt: buildReceipt({
      events: parsed.events,
      task: { label: "Test task" },
      git: extra.git || { branch: "test", startHead: "aaa", endHead: "bbb", commits: [{ sha: "bbb", subject: "work" }], filesChanged: 2, note: null },
      rates: extra.rates || RATE_CARD,
      skippedLines: parsed.skipped,
      duplicatesDropped: parsed.duplicatesDropped,
    }),
  };
}

test("clean two-turn Claude task prices exactly from the rate card", () => {
  // claude-sonnet-5-5: in $2, out $10, cache-read $0.10, write-5m $2.50, write-1h $4 (per MTok)
  // Turn 1: (1000*2 + 500*10 + 10000*0.1 + 2000*2.5)/1e6 = 0.013
  // Turn 2: (500*2 + 1000*10 + 20000*0.1 + 1000*4)/1e6 = 0.017  → total $0.03
  const text = [
    claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 } } }),
    claudeLine({ id: "m2", ts: "2026-12-21T10:02:00Z", usage: { input_tokens: 500, output_tokens: 1000, cache_read_input_tokens: 20000, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 } } }),
  ].join("\n");
  const { receipt } = receiptFrom(text);
  assert.equal(receipt.turns, 2);
  assert.ok(approx(receipt.estimatedCostUsd, 0.03), `got ${receipt.estimatedCostUsd}`);
  assert.equal(receipt.fullyPriced, true);
  assert.ok(formatPRBlock(receipt).includes("$0.03"));
});

test("duplicate message id lines are counted once, keeping the final usage", () => {
  const usage = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 } };
  const text = [
    claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage }),
    claudeLine({ id: "m1", ts: "2026-12-21T10:00:01Z", usage }),
    claudeLine({ id: "m1", ts: "2026-12-21T10:00:02Z", usage: { ...usage, output_tokens: 600 } }),
  ].join("\n");
  const { parsed, receipt } = receiptFrom(text);
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.duplicatesDropped, 2);
  assert.equal(receipt.totals.outputTokens, 600);
});

test("sidechain subagent turns are attributed with their share shown", () => {
  const text = [
    claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }),
    claudeLine({ id: "m2", ts: "2026-12-21T10:01:00Z", sidechain: true, usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }),
  ].join("\n");
  const { receipt } = receiptFrom(text);
  assert.equal(receipt.turns, 2);
  assert.ok(approx(receipt.subagent.tokenSharePct, 50));
  assert.ok(approx(receipt.subagent.costSharePct, 50));
  assert.ok(formatReceiptText(receipt).includes("Subagent share"));
});

test("subagents/ directory files count as sidechain even without the flag", () => {
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 10, output_tokens: 5 } });
  const parsed = parseClaudeLog(text, { sidechainFile: true });
  assert.equal(parsed.events[0].sidechain, true);
});

test("cache-write without the 5m/1h split prices at the 5-minute rate, labeled", () => {
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000000 } });
  const { receipt } = receiptFrom(text);
  assert.ok(approx(receipt.estimatedCostUsd, 2.5)); // 1M write tokens at $2.50/MTok
  assert.ok(receipt.notes.some((n) => n.includes("5-minute rate")));
});

test("unknown model: tokens counted, cost unpriced, never $0-guessed", () => {
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", model: "mystery-model-9000", usage: { input_tokens: 1000, output_tokens: 500 } });
  const { receipt } = receiptFrom(text);
  assert.equal(receipt.totals.tokens, 1500);
  assert.equal(receipt.estimatedCostUsd, 0);
  assert.equal(receipt.unpricedTokens, 1500);
  assert.equal(receipt.fullyPriced, false);
  assert.ok(formatPRBlock(receipt).includes("unpriced"));
});

test("truncated final line is skipped and counted, never a crash", () => {
  const good = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 10, output_tokens: 5 } });
  const { parsed, receipt } = receiptFrom(good + "\n{\"type\":\"assistant\",\"mess");
  assert.equal(parsed.skipped, 1);
  assert.equal(receipt.turns, 1);
  assert.ok(receipt.notes.some((n) => n.includes("could not be parsed")));
});

test("zero-commit window receipt says so plainly", () => {
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 10, output_tokens: 5 } });
  const { receipt } = receiptFrom(text, "claude", { git: { branch: "b", startHead: "aaa", endHead: "aaa", commits: [], filesChanged: 0, note: null } });
  assert.ok(formatReceiptText(receipt).includes("No commits were made in this window."));
  assert.ok(formatPRBlock(receipt).includes("No commits were made in this window."));
});

test("budget gate passes under budget and fails over it", () => {
  const text = [
    claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 } } }),
  ].join("\n");
  const { receipt } = receiptFrom(text); // $0.013
  assert.equal(checkBudget(receipt, 5).pass, true);
  assert.equal(checkBudget(receipt, 0.01).pass, false);
  assert.ok(checkBudget(receipt, 0.01).overBy > 0);
});

test("empty log produces a zero receipt with a helpful note", () => {
  const { receipt } = receiptFrom("");
  assert.equal(receipt.turns, 0);
  assert.equal(receipt.estimatedCostUsd, 0);
  assert.ok(receipt.notes.some((n) => n.includes("No agent usage")));
});

test("out-of-order timestamps still total correctly", () => {
  const a = claudeLine({ id: "m1", ts: "2026-12-21T10:05:00Z", usage: { input_tokens: 100, output_tokens: 10 } });
  const b = claudeLine({ id: "m2", ts: "2026-12-21T10:01:00Z", usage: { input_tokens: 200, output_tokens: 20 } });
  const { parsed, receipt } = receiptFrom(a + "\n" + b);
  assert.equal(parsed.events[0].id, "m2");
  assert.equal(receipt.totals.inputTokens, 300);
  assert.equal(receipt.window.firstTurnAt, "2026-12-21T10:01:00.000Z");
});

test("model id with a date suffix matches the base rate entry", () => {
  const found = findRate("claude-opus-4-5-20251101", RATE_CARD);
  assert.equal(found.id, "claude-opus-4-5");
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", model: "claude-opus-4-5-20251101", usage: { input_tokens: 1000000, output_tokens: 0 } });
  const { receipt } = receiptFrom(text);
  assert.ok(approx(receipt.estimatedCostUsd, 5));
});

test("Haiku 5.5 long-context tier applies per request over 100K prompt tokens", () => {
  // Long: (1000*0.5 + 149000*0.05 + 1000*2.5)/1e6 = 0.01045
  const long = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", model: "claude-haiku-5-5", usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 149000, cache_creation_input_tokens: 0 } });
  // Short: (1000*0.1 + 1000*0.5 + 49000*0.01)/1e6 = 0.00109
  const short = claudeLine({ id: "m2", ts: "2026-12-21T10:01:00Z", model: "claude-haiku-5-5", usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 49000, cache_creation_input_tokens: 0 } });
  const { receipt } = receiptFrom(long + "\n" + short);
  assert.ok(approx(receipt.estimatedCostUsd, 0.01045 + 0.00109), `got ${receipt.estimatedCostUsd}`);
  assert.ok(receipt.notes.some((n) => n.includes("Long-context tier")));
});

test("fast-mode turns are priced at standard rates with a note", () => {
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 1000000, output_tokens: 0, speed: "fast" } });
  const { receipt } = receiptFrom(text);
  assert.ok(approx(receipt.estimatedCostUsd, 2));
  assert.ok(receipt.notes.some((n) => n.includes("fast-mode premium is not modeled")));
});

test("Codex last_token_usage: cached subset subtracted, reasoning never double-billed", () => {
  // gpt-5.3-codex: in $1.75, out $14, cached $0.175. Uncached 6000*1.75 + cached 24000*0.175 + out 1000*14 = 28700 → $0.0287
  const { receipt } = receiptFrom(SAMPLES.codex, "codex");
  assert.equal(receipt.turns, 2);
  const second = (1000 * 1.75 + 24000 * 0.175 + 800 * 14) / 1e6; // 0.01715
  assert.ok(approx(receipt.estimatedCostUsd, 0.0287 + second), `got ${receipt.estimatedCostUsd}`);
  assert.equal(receipt.totals.reasoningTokens, 700);
  assert.equal(receipt.totals.inputTokens, 7000);
});

test("Codex repeated token_count with unchanged totals is skipped", () => {
  const parsed = parseCodexLog(SAMPLES.codex);
  assert.equal(parsed.events.length, 2);
  assert.equal(parsed.duplicatesDropped, 1);
});

test("Codex cumulative-only logs are differenced per call", () => {
  const lines = [
    { timestamp: "2026-12-21T11:00:00Z", type: "turn_context", payload: { model: "gpt-5.1" } },
    { timestamp: "2026-12-21T11:01:00Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 500, reasoning_output_tokens: 100, total_tokens: 10500 } } } },
    { timestamp: "2026-12-21T11:02:00Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 18000, cached_input_tokens: 16000, output_tokens: 900, reasoning_output_tokens: 150, total_tokens: 18900 } } } },
  ].map((o) => JSON.stringify(o)).join("\n");
  const parsed = parseCodexLog(lines);
  assert.equal(parsed.events.length, 2);
  assert.equal(parsed.events[1].inputTokens, 0); // delta input 8000, all cached
  assert.equal(parsed.events[1].cacheReadTokens, 8000);
  assert.equal(parsed.events[1].outputTokens, 400);
});

test("Codex turn.completed shape works when no token_count exists", () => {
  const lines = [
    { timestamp: "2026-12-21T11:00:00Z", type: "turn_context", payload: { model: "gpt-5.1-codex" } },
    { timestamp: "2026-12-21T11:01:00Z", type: "turn.completed", usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 200, reasoning_tokens: 50 } },
  ].map((o) => JSON.stringify(o)).join("\n");
  const parsed = parseCodexLog(lines);
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].inputTokens, 1000);
  assert.equal(parsed.events[0].reasoningTokens, 50);
});

test("Codex token_usage_record duplicates are ignored", () => {
  const lines = [
    { timestamp: "2026-12-21T11:00:00Z", type: "turn_context", payload: { model: "gpt-5.1" } },
    { timestamp: "2026-12-21T11:01:00Z", type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 1100 }, last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 1100 } } } },
    { timestamp: "2026-12-21T11:01:01Z", type: "event_msg", payload: { type: "token_usage_record", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 1100 } } } },
  ].map((o) => JSON.stringify(o)).join("\n");
  assert.equal(parseCodexLog(lines).events.length, 1);
});

test("local rate override wins over the bundled card", () => {
  const rates = mergeRates(RATE_CARD, { models: { "claude-sonnet-5-5": { provider: "anthropic", input: 100, output: 100, cacheRead: 100, cacheWrite5m: 100, cacheWrite1h: 100, source: "local", effective: "test" } } });
  const text = claudeLine({ id: "m1", ts: "2026-12-21T10:00:00Z", usage: { input_tokens: 10000, output_tokens: 0 } });
  const { receipt } = receiptFrom(text, "claude", { rates });
  assert.ok(approx(receipt.estimatedCostUsd, 1));
});

test("PR block carries the estimate label, model split and top drivers", () => {
  const { receipt } = receiptFrom(SAMPLES.claude, "claude");
  const block = formatPRBlock(receipt);
  assert.ok(block.includes("estimated (API-equivalent list price; not a subscription bill)"));
  assert.ok(block.includes("claude-sonnet-5-5"));
  assert.ok(block.includes("Subagent share"));
  assert.ok(block.includes("Longest turn"));
  assert.ok(block.includes("Commits in window: 1"));
});

test("receipts carry numbers only — no prompt text fields", () => {
  const { receipt } = receiptFrom(SAMPLES.claude, "claude");
  const json = JSON.stringify(receipt);
  assert.ok(!json.includes("sample subagent"));
  assert.ok(!("content" in receipt));
});

test("demo index.html embeds the exact CLI core", () => {
  const html = readFileSync(join(here, "..", "index.html"), "utf8");
  assert.ok(html.includes("function buildReceipt"));
  assert.ok(html.includes("function parseCodexLog"));
  assert.ok(!html.includes("/*__AGENT_COST_CORE__*/"));
});

// ---------- CLI integration (real git repo, real files) ----------

function runCli(cwd, cliArgs) {
  return spawnSync(process.execPath, [CLI, ...cliArgs], { cwd, encoding: "utf8" });
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "agent-cost-test-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "one\n");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "initial"], { cwd: dir });
  return dir;
}

test("CLI start → work → finish writes a ledger receipt tied to commits", () => {
  const dir = makeRepo();
  const logs = join(dir, "logs");
  mkdirSync(logs);
  let r = runCli(dir, ["start", "--label", "Add feature"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, ".agent-cost", "current.json")));

  // Agent "works": a log line timestamped now + a commit.
  writeFileSync(join(logs, "session.jsonl"), claudeLine({
    id: "m1", ts: new Date().toISOString(),
    usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 10000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 } },
  }) + "\n");
  writeFileSync(join(dir, "b.txt"), "two\n");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "add feature"], { cwd: dir });

  r = runCli(dir, ["finish", "--claude-dir", logs, "--no-codex"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("$0.01"), r.stdout);
  assert.ok(!existsSync(join(dir, ".agent-cost", "current.json")));

  const ledger = readFileSync(join(dir, ".agent-cost", "ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const receiptEntry = ledger.find((e) => e.type === "receipt");
  assert.ok(receiptEntry, "ledger has a receipt");
  assert.equal(receiptEntry.receipt.git.commits.length, 1);
  assert.equal(receiptEntry.receipt.git.commits[0].subject, "add feature");
  assert.ok(receiptEntry.receipt.git.filesChanged >= 1);

  r = runCli(dir, ["receipt", "--pr"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("Agent cost receipt"));
});

test("CLI check exits 0 within budget and 1 over budget", () => {
  const dir = makeRepo();
  const logs = join(dir, "logs");
  mkdirSync(logs);
  runCli(dir, ["start", "--label", "Budget task"]);
  writeFileSync(join(logs, "session.jsonl"), claudeLine({
    id: "m1", ts: new Date().toISOString(),
    usage: { input_tokens: 1000000, output_tokens: 0 },
  }) + "\n"); // $2.00 at sonnet-5-5 input rate
  let r = runCli(dir, ["check", "--budget", "5.00", "--claude-dir", logs, "--no-codex"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  r = runCli(dir, ["check", "--budget", "1.00", "--claude-dir", logs, "--no-codex"]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.includes("Over budget"));
});

test("CLI finish with an empty log dir still produces a receipt", () => {
  const dir = makeRepo();
  const empty = join(dir, "empty-logs");
  mkdirSync(empty);
  runCli(dir, ["start", "--label", "Quiet task"]);
  const r = runCli(dir, ["finish", "--claude-dir", empty, "--codex-dir", empty]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("No agent usage"));
  assert.ok(r.stdout.includes("No commits were made in this window."));
});

test("CLI scan prices a single file and gates on --budget", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-cost-scan-"));
  const file = join(dir, "s.jsonl");
  writeFileSync(file, SAMPLES.codex);
  let r = runCli(dir, ["scan", "--file", file, "--budget", "1.00"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  r = runCli(dir, ["scan", "--file", file, "--budget", "0.01"]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test("CLI rates override file is honored", () => {
  const dir = makeRepo();
  const logs = join(dir, "logs");
  mkdirSync(logs);
  mkdirSync(join(dir, ".agent-cost"), { recursive: true });
  writeFileSync(join(dir, ".agent-cost", "rates.json"), JSON.stringify({ models: { "claude-sonnet-5-5": { provider: "anthropic", input: 100, output: 100, cacheRead: 100, cacheWrite5m: 100, cacheWrite1h: 100, source: "local", effective: "test" } } }));
  runCli(dir, ["start", "--label", "Override task"]);
  writeFileSync(join(logs, "session.jsonl"), claudeLine({ id: "m1", ts: new Date().toISOString(), usage: { input_tokens: 10000, output_tokens: 0 } }) + "\n");
  const r = runCli(dir, ["finish", "--claude-dir", logs, "--no-codex"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("$1.00"), r.stdout);
});
