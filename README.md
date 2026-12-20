# Agent Cost Meter 🧾

**A cost receipt per task, not another totals dashboard.**

Totals tools answer “how much did I spend today?” Agent Cost Meter answers the question your pull request actually asks: *what did this piece of work cost to produce?* Snapshot your git state, work with your coding agent, and get a durable receipt — tokens by model with cache reads and writes priced at their real tiers, the subagent share, the commits the task produced — stored in your repo at `.agent-cost/ledger.jsonl`, ready to paste into the PR.

**Try it live:** https://noctsaku.github.io/agent-cost-meter/ — paste a Claude Code or Codex log, get the receipt and a budget verdict. 100% local: your log never leaves the tab.

Every dollar figure is **estimated (API-equivalent list price; not a subscription bill)**. On a plan, the number tells you what the work would cost at API rates — useful for comparing tasks and setting budgets, not an invoice.

## Quick start

Zero dependencies, Node ≥ 18.

```bash
# in your repo
node agent-cost-meter.mjs start --label "Fix login redirect loop"
# ... work with Claude Code / Codex ...
node agent-cost-meter.mjs finish            # writes the receipt to .agent-cost/ledger.jsonl
node agent-cost-meter.mjs receipt --pr      # markdown block for your PR description
node agent-cost-meter.mjs check --budget 5.00   # exit 1 when the estimate crosses $5
```

Other commands: `scan --file <session.jsonl>` (one-off receipt for a single log), `demo`, `rates` (print the rate card with sources). Log locations default to `~/.claude/projects` and `~/.codex/sessions`; override with `--claude-dir` / `--codex-dir` (or `CLAUDE_CONFIG_DIR` / `CODEX_HOME`), disable a source with `--no-claude` / `--no-codex`.

## What a receipt contains

- **Tokens by model** — input, output, cache-read and cache-write split, turns per model
- **Estimated cost** per model and total, from a bundled rate card where every entry carries a source link and effective date
- **Subagent share** — sidechain turns attributed to the parent task, with their share of tokens and cost shown (often the actual cost story)
- **Top cost drivers** — longest turn, cache-read share of prompt tokens
- **Git window** — branch, commits made between `start` and `finish` (`git log <start>..HEAD`), files changed; a window with no commits says so plainly
- **Honesty notes** — skipped corrupt lines, deduplicated records, unpriced models, fallback pricing labels

Receipts store **numbers only — never prompt text**. The ledger is append-only JSONL: diff-friendly, committable, and it travels with the project instead of dying with one machine's agent folder.

## Pricing, done carefully

Summing every token at one rate is the classic way these totals go wrong. Agent Cost Meter prices each token class at its own tier:

- **Cache reads** at the model's cache-read rate (5% of input on Claude Opus/Sonnet 5.5, 2.5% on Fable 5.2, 10% on most others; OpenAI cached input likewise has its own rate)
- **Cache writes** at 1.25× input (5-minute) or 2× input (1-hour), using the split Claude logs record; when a log line has no split, writes price at the 5-minute rate and the receipt says so
- **Long-context tiers** per request where the provider has one (Claude Haiku 5.5 reprices prompts over 100K tokens)
- **Unknown models stay unpriced** — tokens counted, cost shown as “unpriced”, never $0 and never a guessed rate. Add your own entries in `.agent-cost/rates.json` (see `examples/rates-override.example.json`); an override entry replaces the bundled one for that model
- **Reasoning tokens**: Claude's `output_tokens` already includes thinking (no separate bucket); Codex `reasoning_output_tokens` is a subset of output — shown for insight, never billed twice
- **Fast-mode turns** are priced at standard rates with a note, because the fast premium is not modeled

The budget gate (`check --budget`) exits non-zero when the priced estimate crosses your budget — usable as a pre-push or CI step. When some tokens are unpriced, the verdict says it covers the priced portion only.

## Log reading, done carefully

- **Claude Code** writes one JSONL line per content block and repeats the same `usage` on each — summing lines would count a response three or four times. Agent Cost Meter dedupes by message id, keeping the final usage record. Subagent files under `subagents/` and `isSidechain` lines are attributed to the parent task.
- **Codex** `input_tokens` already *includes* cached tokens, so only the fresh remainder pays the input rate. Per-call usage comes from `last_token_usage` (cumulative `total_token_usage` is differenced when `last` is absent); repeated `token_count` lines with unchanged totals are rate-limit updates, not new calls, and are skipped; `token_usage_record` duplicates are ignored. The `turn.completed` shape is used only when a file has no `token_count` records, so the two never double-count.
- **Truncated final lines** from crashed sessions are skipped and counted — never a crash.
- Attribution is by **time window**: `finish` counts log turns between `start` and now. If two tasks run in parallel sessions, their windows overlap and both receipts will include the shared turns — run one metered task at a time, or narrow with `--since`.

## Honest limits

- **Subscription dollars are notional.** The estimate is API-equivalent list price; your plan bill does not move per token.
- **Log formats are internal** to Claude Code and Codex and can change between versions. The readers tolerate missing fields and corrupt lines, but re-check after a major agent update.
- **Claude Code prunes old logs** (about 30 days by default) — finish tasks before their logs age out.
- **Batch API discounts are not modeled** (logs don't reliably mark batch turns); batch work will overestimate by up to 2×.
- V1 reads exactly two sources — Claude Code and Codex, the two with complete per-turn local logs. The reader shape is documented in the source for adding more.

## When another tool fits better

- Need **day/session/project totals across many agents**? [ccusage](https://github.com/ryoppippi/ccusage) and tokscale are the right tools.
- Need **dashboard-style grouping** by repo, branch or task with optimization suggestions? CodeBurn and RepoSpend go further there.
- Need a **durable per-task receipt tied to git state, stored in the repo**, with a PR-ready block and a budget gate? That's Agent Cost Meter.

## Dogfood

This repo ships its own `.agent-cost/ledger.jsonl` carrying an example receipt generated by the tool from the sample logs in `examples/` (labeled as such — no real session, numbers only). The repo was scanned with [Secret Sweeper](https://github.com/noctsaku/secret-sweeper) (Day 6 of this challenge series) before publishing: 0 findings. The browser demo embeds the exact CLI core (`scripts/build-demo.mjs`), so demo and CLI cannot drift.

## Tests

28 tests (`npm test`), covering: a clean two-turn task priced exactly from the rate card; duplicate message-id lines counted once; sidechain attribution and share; subagents-directory detection; cache-write without split (5-minute rate + label); unknown model unpriced; truncated line skipped and counted; zero-commit receipt wording; budget pass/fail and CLI exit codes; empty log dir; out-of-order timestamps; date-suffixed model ids matching the base rate; the Haiku 5.5 long-context tier; fast-mode note; Codex cached-subset subtraction, cumulative differencing, unchanged-total repeats, `turn.completed` fallback and duplicate-record ignoring; rate overrides (core and CLI); PR-block contents; receipts carrying no prompt text; demo/core parity; and a full CLI start → work → finish run in a real git repo asserting the ledger receipt and its commit list. Honest count: 28/28 pass — seeded fixtures and a local git repo, not a proof against every future log format.

## License

MIT — see [LICENSE](LICENSE).

---

*Day 9 of Sakura's GitHub challenge: one complete, tested, public project a day on [@noctsaku](https://github.com/noctsaku).*
