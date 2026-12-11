<!-- Updated: 2026-12-09 -->
# tapalakbot-v2

- **Agent-first architecture** — one configured conversation agent decides intent and calls tools. Tools return structured data; cards render deterministically. The answer generator never receives listing price fields or action URLs; user-supplied budget bounds are allowed.
- **Conversation runtime** — `core/ask-stream` uses LangGraph4j (`agent_graph.clj`) for model/tool transitions and `agent_model.clj` for OpenRouter SSE. A single completed catalog search ends the graph: no writer, photo request, generated explanation or second conversation-model call. Explicit advice, comparisons and compound requests can continue. Live statuses are separate from checked user-visible text.
- **Configured models** — the conversation agent and generative helpers use `:gemini-3.5-flash` through OpenRouter; semantic listing selection uses typed `typesafe/jev-1.13` requests, not a second generative relevance filter. Both are configured in `resources/config.edn`. Russian VPS egress requires a working authenticated gateway.
- **Intent ownership** — the primary agent decides which tools to call; there is no second intent classifier. On a fresh catalog request, use the user's actual message for selection, not a model-authored expansion. Follow-ups resolve the product and constraints from the conversation. Legacy clj-harness still supplies Telegram, snapshot storage and shared utilities, not the conversation loop.
- **Observability** — mulog structured events + observe ring buffer. Every LLM call emits `:llm-call` with model/latency/tokens. Every turn emits `::agent.turn.start/end`. Trace IDs correlate full request trajectories. See Observability section.
- **Simulation** — `clojure -M:simulation` runs 20 realistic queries through the real pipeline, capturing every event (LLM calls, tool calls, draft chunks, status phases) to JSONL. See Simulation section.
- **Monitor in same JVM** — `server.clj` starts the monitor on its own thread and immediately continues to Telegram transport startup; never wait for the initial market scan. Notifications use the same compact result renderer.
- **Grouped Telegram results** — send direct matches as “Подходят под запрос” and other accepted matches as “С оговорками”, in separate native Rich HTML messages. Omit empty groups. Each message contains every row that fits; only payload overflow gets same-message next/back controls. Preserve the linked product title, authoritative price and all warnings. Display row-specific comparison values in a separate column. Exact shared source-title prefixes may appear once; preserve distinguishing suffixes. A shared price-header currency requires an amount and the same explicit displayed currency on every row; mixed or missing values retain per-row units and unknown labels. Briefs use whole source facts, not clipped qualifications or generated claims. No photos or introductory essay when results exist. Collection/selection counters stay inside “Как отбирали”. Clarification, research and unavailable replies without cards retain their checked text.
- **Comparison fields** — the agent chooses up to four field names once in `search.compare_by`, explicitly requested fields first. Only an identical complete parameter on every listing of the delivered page may be shown once for that page. If all visible fields are shared, keep product and price columns and put individual warnings with the linked listing. Otherwise, the remaining ordered fields head the comparison column; missing values never shift later fields. A repeated unknown condition on a mixed page is keyed to the affected numbers. Legacy cards label their own values. These are display choices, not filters or new model calls.
- **Conversation isolation** — Telegram updates are keyed by chat/user/thread. A bounded executor processes one update per conversation and coalesces a busy conversation to its newest pending update.
- **Lalafo only** — all categories, including vehicles, use Lalafo. The conversation agent supplies full `user_want` and up to three keyword variants; collection preserves complete descriptions and source parameters, applies the budget in its stated currency and sends up to 200 eligible candidates to JEV.
- **Durable buying request** — the existing persisted harness session stores `["data" "buying-request"]`: full intent, keyword variants, nullable bounds/city, explicit feedback/exclusions, the accepted pool and latest numbered view. A genuinely new request clears previous product constraints; follow-ups retain them and their tracking association.
- **Buying advice** — `purchase_research.clj` retrieves Exa evidence; durable strategy is explicitly a hypothesis, not verified engineering knowledge. The primary agent selects owned excerpt IDs (`r1e1`), never supplies quotation text or source URLs. `purchase_advice.clj` resolves exact quotes and `[[rN]]` links. Research must not add mandatory user constraints to the following search.
- **Photo evidence** — inspect only owned current-search candidates, including rejected ones. `listing_vision.clj` sends original Lalafo images to Gemini; inscriptions are not authenticity or functionality. Provider limitations use closed codes, rendered by the server; free-form limitations and evaluative observations fail closed. Failure categories, usage and finish reason survive normalization errors. Cached evidence must still match the card's images; JSON enum values normalize before reuse. Only typed JEV can admit an inspected candidate.
- **Vision reasoning budget** — Gemini 3.5 Flash has mandatory reasoning; vision requests use `reasoning.effort=minimal` within the unchanged 1200-token output limit. Reasoning shares that limit with JSON: a real diagnostic spent 1153 of 1183 completion tokens on thinking and truncated the answer. `exclude=true` does not save tokens; do not disable mandatory reasoning or repair partial JSON into accepted evidence.
- **Recommendation feedback** — `recommend_results` validates proposed explanations before returning success or changing the selection. Unsupported proposals return exact rejected claims and source-owned seller/photo context so the primary agent can revise without another photo request. Writer projections redact seller monetary/action metadata; original cards remain unchanged. Approval is a server-owned `:grounded?` marker, absent from writer views and invalidated by a new proposal or photo evidence. Never treat generated notes as evidence.
- **Advisor delivery boundary** — typed `advice_grounding.clj` checks complete explanation paragraphs and recommendation checks, not intent/relevance. Each question embeds its exact claim. Listing facts use one owned card's evidence; unbound final prose receives research only, never a mixed listing/photo context. Verification actions may investigate a risk without asserting it exists. Preserve study populations and distinguish reviewer preferences from requirements. Raw prose is withheld; only checked text is persisted/delivered. `unsupported` is atomic, with supported-ID hints but no partial mutation. Per-card notes forbid inline citation markers; server-owned evidence alone renders citations.
- **Typed claim binding** — each question embeds its exact claim and listing ID as untrusted data. Do not address claims by an unlabeled array position. Generated claims stay out of source state; numeric answer keys only correlate responses.
- **Restart semantics** — durable intent, sources, strategy and successful photo evidence survive; full source-card caches do not. Pre-hook/tool responses explicitly distinguish missing cached cards from invalid evidence IDs. A requested fresh shortlist must search again; never retry recommendations against persisted IDs alone. Search and drill-down caches have independent expiry.
- **Tracker release invariants** — notifications contain at most five accepted listings; only the confirmed batch becomes seen. A failed cycle must not terminate the daemon, while interruption still stops it. Retained pre-provenance seen rows migrate transactionally to unknown (`rejected=-1`); filter edits clear unknown/negative rows but retain known positives. A semantic query/title edit clears the obsolete provider category, not ownership or schedule-only state.
- **Owned tracking** — `tracking/manage!` supports create/list/update/pause/resume/stop. Only the server supplies conversation/chat/topic ownership. The result's bell opens an expiring draft with budget and frequency controls; nothing is saved before explicit enable. Revisioned callbacks are single-use, the owned search opener is reusable, and reset/start clears drafts. Only an exact originating task ID may link a new subscription or apply its configured bounds to the current buying request; managing another saved subscription must not replace it.
- **Tracker cache semantics** — seed every accepted pool ID at creation. Keep rejected evaluations separate from delivered/seeded IDs. A filter edit clears negatives and migrated legacy unknowns; positive IDs retire only after a confirmed Telegram message ID. Check current enabled/filter state before and after source/JEV work.
- **Cached result ordering** — default to ascending authoritative KGS price within each fit group. Price-desc and JEV relevance reorder that group's complete cached pool without a new search or LLM call. Unknown comparable prices sort last. Sorting resets the group's page and back history, preserving its globally unique number range and original cache expiry. Numeric drill-down follows the union of currently confirmed visible rows across both groups, never hidden pages or an uncertain proposed order.
- **Advisor view is not the price view** — the writer receives up to 40 candidates in JEV relevance order, including fit/condition/risk/rank metadata and the full accepted count; all source cards remain cached for human price views and owned inspection. Price-blind generation must not inherit a cheap-first candidate order. Rank is semantic fit/evidence, not a quality guarantee.
- **Ordinary use versus repair** — an explicitly broken essential function is incompatible with ordinary requested use; cosmetic wear alone is not. Repair/parts requests may admit the same broken item. Never blanket-filter the `damaged` condition.
- **Workflow budget** — `:agent :tool-rounds` permits seven tool rounds; one final model call without tools is allowed if they are exhausted. Finishing a catalog does not consume that final call.
- **Unambiguous result controls** — each fit group has one independently bound message and cursor. Next/back edit that same message; back restores the exact previous range. “Порядок” reveals sort modes without changing content, numbering or page history. Sorting edits only its own group. Commit after confirmed delivery; failed edits retain the prior view, ambiguous edits recover from the owned proposed cursor without duplicate sends. Keyboard-only uncertainty preserves unchanged numbered rows; content uncertainty excludes only that group until reconciled. Stop initial group delivery on an unconfirmed send without replay. The compact bell opens alert settings, including after a successful empty search. Do not restore price-threshold buttons or a separate follow-search prompt.

## Architecture

```
Telegram update → clj-harness parser → bot.clj bounded per-conversation dispatcher
    → telegram_conversation.clj → core/ask-stream → LangGraph4j model/tool graph
    → primary agent sees conversation, durable goal and owned subscriptions
    → tools: research, purchase_strategy, search, inspect_listings, recommend_results, reject_results, tracking
    → search.clj → Lalafo collection → source-safe budgets/exclusions → typed JEV
    → list: end graph; advice: continue to requested evidence and typed grounding
    ↓
telegram_conversation.clj → result_delivery.clj + render.clj → source-owned cards
    ↓
Telegram: compact text-only table with controls, or checked conversational text
```

**Three layers:**
1. **Agent** (LangGraph4j): the model requests tools over SSE. Only an actual server tool result can end the turn with catalog delivery. A terminal-looking string from a model or listing is just text.
2. **Search + selection**: `lalafo_collection.clj` normalizes and round-robins source candidates; `search.clj` owns numeric constraints and currency-safe statistics; `jev.clj` evaluates semantic fit/condition/evidence/risk, validates complete responses and annotates exact owned cards. No lexical prefilter or statistical price-outlier removal.
3. **Transport + state**: `bot.clj` owns dispatch and commands; `telegram_conversation.clj` owns streamed turns and `tracking_ui.clj` owns subscription controls. `result_delivery.clj` owns result delivery/refinements; `bot_state.clj` and `result_store.clj` own expiring conversation-scoped state and atomic pagination.

**Advisor release verification:** minimal-effort vision, natural iPad clarification/budget refinement, explained iPad/treadmill selection and native Rich delivery have real receipts. Sewing's safe captured proposal passed an exact typed replay after fixing an overbroad unknown-condition rejection; do not mislabel that replay as a new autonomous turn. The user authorized publication on 2026-11-03; verify the actual deployed conversation and controls, not merely health or these local receipts. See the execution journal for current release state and known grounding limits.


## Marketplace

### Lalafo.kg
- General classifieds (cars, real estate, electronics, services)
- Direct Java `HttpClient`; no subprocess, browser cookie, proxy credential, or RiskBypass dependency
- Main search passes `:city-id nil` to include all regions; never replace an explicit nil with the old Bishkek default.
- For a matching commercial rental, interleave an agent-selected provider category (no keywords) and independent keyword searches. Only that category may send `price[from]`/`price[to]` in known KGS equivalents, without `currency`. Recheck every listing locally against the exact budget. Never treat missing currency as KGS or a rate per metre/desk as the total. Interactive caveated rental leads may use one explicit seller price quote without changing the source amount; do not notify on that basis or on an unconfirmed billing period.
- The 200-card limit counts eligible unique listings, not the first 200 raw IDs. Skip owned exclusions and apply local budgets before filling a slot. Each keyword paginates on its own source-ID progress within the page limit; shared IDs across keywords are not exhaustion. A repeated page with more advertised results marks the scan as limited.
- JEV batches contain at most 20 cards and 30,000 UTF-16 code units in the actual serialized JSON body, with up to three workers and a 30s request timeout. Batches share an HTTP connection pool and selection announces one status for the candidate set. Descriptions are never truncated; an oversized individual listing fails before any batch is sent.
- The selector returns source-bound cards plus `:selection` counts; partial/malformed responses fail the whole selection. A valid empty decision remains empty. Tracker failures defer the check without marking candidates seen.
- Reconcile typed decisions before admission: missing product identity, explicit incompatibility and current-offer price/currency conflict are excluded; concrete suspicious-source evidence can only produce an uncertain alternative. Missing photos/descriptions alone are not a filter. Historical purchase amounts are not current sale-price conflicts.


## Observability

`agent_turn.clj` creates the trace and dialogue IDs (or uses the trace supplied by the local simulation). The graph records each conversation LLM call and tool run in the observe ring with these IDs; mulog records turn start/end/error. The adapter reads token usage from SSE. JEV logs its own correlation ID, latency and reported usage for each typed batch.

## Simulation

`clojure -M:simulation [N|0 "custom query"]` — runs queries through the REAL agent pipeline.

20-query catalog covers: direct searches, research-first, budget/market, vague intent, follow-ups, edge cases (English, typos, greetings), product categories, Russian product names.

Output: `~/agent-artifacts/tapalakbot-v2/simulation/<timestamp>/`
- `events.jsonl` — query.start/end, checked draft output, status, llm-call, tool, msg-in/out
- `summary.edn` — p50/p99 latency, total tokens, card counts, success rates

Analysis helpers in `simulation.clj`: `load-events`, `events-by-trace`, `llm-call-stats`, `tool-call-stats`.

Raw provider deltas are not Telegram drafts. The simulation callback sees checked conversational text; a direct catalog has cards and no generated draft.

## Running (local/dev)

Production runs in Dokploy behind a TLS-terminating reverse proxy. Never run a second poller for the same bot token.

```bash
cd /Users/sn/Projects/tapalakbot-v2

# Terminal test (one-shot, no Telegram)
clojure -M:run "роутер до 4000"

# Telegram bot locally (polling mode, auto-starts monitor)
BOT_TOKEN='...' clojure -M:bot

# Telegram bot with a public reverse-proxy webhook
BOT_TOKEN='...' WEBHOOK_URL='https://your-domain.com/webhook' TELEGRAM_WEBHOOK_SECRET='...' PORT=8080 clojure -M:bot

# Monitor only (standalone, no Telegram)
clojure -M:monitor

# Simulation (20 queries, real pipeline, JSONL event log)
clojure -M:simulation
clojure -M:simulation 5           # first 5 queries
clojure -M:simulation 0 "айфон"   # single custom query

# Run tests
clojure -M:test -n tapalakbot.core-test -n tapalakbot.tracking-test
```

### Dokploy / webhook mode

The container exposes plain HTTP on `PORT` (default 8080); Dokploy terminates TLS. `WEBHOOK_URL` enables webhook mode and requires `TELEGRAM_WEBHOOK_SECRET`; without both, startup falls back to long polling. Persist `/data` for session and monitor SQLite databases. `/health` is process liveness; `/ready` additionally requires a live polling worker (or configured webhook) and a successful marketplace probe.

## Testing

```bash
# Full deterministic suite
clojure -M:test
```

## Gotchas

### Deployment (Dokploy)

- **Telegram/gateway networking** — production uses `https://tapalak-gateway-edge.vercel.app`: exact model rewrites forward to the authenticated Railway gateway; `TELEGRAM_PROXY_URL` ends in `/telegram` and authenticates this bot in a bearer header, never the relay URL. Direct Railway and Telegram cold connections intermittently time out; Railway packet headers show unacknowledged ClientHello segments. HTTP/2 and TLS 1.2 did not fix full turns. Keep normal verified TLS and `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true`. Preserve the Telegram IPv4 host entry for direct diagnostics; Dokploy removes manual Swarm host entries.
- **Persistent data** — mount `/data`; `SESSION_DB_PATH` defaults to `/data/tapalakbot-sessions.db` and `MONITOR_DB_PATH` to `/data/tapalakbot-monitor.db`.
- **Webhook ingress** — production sets `WEBHOOK_URL=https://tapalak-gateway-edge.vercel.app/webhook`; the edge accepts only the existing `pass telegram/tapalakbot/webhook-secret` value, then forwards to the fixed VPS `/webhook`, which validates it independently. Set the same `TELEGRAM_WEBHOOK_SECRET` in VPS and edge production environments. Register `max_connections=1` to preserve arrival-order coalescing. Expect one bot JVM and no polling thread. Direct Telegram → VPS delivery timed out despite the correct IP; do not restore continuous serverless `getUpdates` polling.
- **Container build must fail closed** — the Dockerfile compilation step must not use `|| true`; build failures must stop deployment.
- **Full SHA required** — tools.deps git dependencies require a full SHA.
- **clj-harness pinned** — update its full git SHA in `deps.edn` after parent fixes; do not assume local parent changes are deployed.
- **Polling startup** — the pinned harness starts at unacknowledged updates inside its existing error handler; never restore the unguarded `offset=-1` startup probe that discarded pending messages and killed the worker on connect timeout. `server/start-poller!` revokes readiness when its thread terminates.
- **OpenRouter egress** — use the dedicated `pass openrouter/lalabot-token` credential and the edge origin at `/api/v1/chat/completions`; typed JEV uses `/api/v1/systemone`. Railway still owns model authentication and its two-path allowlist. The edge Telegram function separately requires the existing `BOT_TOKEN` production secret. Verify full turns from the VPS, not only health or tiny SSE. Do not overwrite the old global credential. Save Dokploy runtime env before pushing auto-deployed `main`; keep `createEnvFile=false`. See `docs/deployment.md`.
- **Monitor trust boundary** — the monitor API binds to `127.0.0.1` unless `MONITOR_HOST` overrides it. Set `MONITOR_ADMIN_TOKEN` before exposing it; `POST /scan` requires `Authorization: Bearer …` and permits only one active scan.

### General

- **Rich keyboard option** — `tg/send-rich-message` accepts `:reply-markup`; legacy `send-message`/`send-md` use `:reply_markup`. A wrong keyword silently drops all card controls. Result-flow tests exercise the actual Rich helper through the Bot API boundary rather than mocking its keyword arguments.
- **Only ONE process per bot token** — Two pollers = 409 Conflict.
- **Persist stop-first ordering** — save `updateConfigSwarm` and `rollbackConfigSwarm` objects through Dokploy `application.update`, both with `Parallelism:1` and `Order:"stop-first"`. A manual service update alone is overwritten on redeploy. Verify the resulting Swarm spec and keep exactly one bot process.
- **Forum topics are distinct conversations** — `message_thread_id` from the current update is immutable request context: preserve it through every send/edit and in the session ID. Never store a mutable "active thread" per user; one user can run multiple topics concurrently.
- **Rejection provenance** — `reject_results` requires a verbatim quote from the current user message and owned listing references. Never replay an old rejection against newly displayed numbers; pagination/sort must persist the latest numbered view.
- **Tracking association** — pause/resume/stop only change metadata on the linked buying task. Update canonical filters only for that linked task; preserve the link through search follow-ups, clear it for a new product, and never attach an old cached button to a different current task.
- **UTC scheduling** — SQLite timestamps are UTC. Compute tracker due times in UTC, not the JVM's local timezone; check due subscriptions every minute without changing their configured notification interval.
- **Busy conversations coalesce** — only the newest pending update is retained while a conversation is running; never add raw `future` dispatch around this path.
- **Lalafo search noise** — Generic queries return junk. Use exact model names.
- **Full source context** — JEV sees complete descriptions, condition and source parameters, not 80-character snippets. It only selects/annotates; trusted prices, currency, images and action URLs stay on the original cards.
- **Unavailable is not no-match** — collection/selector failure or an empty provider answer before search returns `:search-status :unavailable`. Never retry it as an automatic fallback search or show a successful empty-market claim.
- **Authoritative refinements** — `ask-stream` accepts `:price-min`/`:price-max` options. Presence, including nil, replaces old bounds; deterministic search removes the old textual budget before JEV evaluation. Always use owned opaque callbacks, not truncated queries.
- **Stale is not exhausted** — navigation is bound to both the conversation and the delivered message. Missing, expired, foreign, wrong-message and superseded cursors never report an empty market or expose totals; Telegram shows a recovery alert directing the user to the latest list or a new search.
- **Short continuations** — budget-only turns such as “до 5 сомов” and answers to a clarification retain the product. Use conversation history and structured state, not a second intent router.
- **deps.edn brace matching** — mulog dep addition caused `}}}` instead of `}}` via fuzzy patch. Always verify `clojure -Spath` after deps.edn edits.
