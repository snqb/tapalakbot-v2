# TapalakBot deployment

## Actual production topology

Verified on 2026-10-24:

- SSH host: `krugosvet` (`147.45.158.152`). The old NixOS host is not the release target.
- Dokploy application: `zXRWauuXqMP-7XIYSWLR5`, project `tapalakbot`, environment `production`.
- Docker Swarm service: `tapalakbot-production-densux`, one replica. Do not launch a standalone replacement container or a second Telegram poller.
- Source: `https://github.com/snqb/tapalakbot-v2.git`; Dokploy uses the root Dockerfile and root build context.
- Persistent volume: `tapalakbot-production-data` mounted at `/data`.
- Retained direct-diagnostic host mapping: `149.154.167.220 api.telegram.org`; runtime `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true`. Production Telegram requests use the authenticated edge relay.
- Production ingress uses `https://tapalak-gateway-edge.vercel.app/webhook`, which authenticates and forwards to the fixed VPS webhook. The bot is `@tapalakin_bot`; expect one bot JVM and no polling thread after successful registration.

Updates and rollbacks must both use stop-first ordering. Process health alone does not establish that model credentials or the external gateway work.

Persist rollout policy through Dokploy `application.update`: both
`updateConfigSwarm` and `rollbackConfigSwarm` must be objects containing
`Parallelism: 1` and `Order: "stop-first"`. Manual `docker service update` settings
were overwritten by deployment until these API fields were saved. Dokploy also
removes manual `ContainerSpec.Hosts` entries: the image entrypoint writes the
Telegram address, and the effective container mapping must be checked after rollout.

Fallback polling's pinned harness handles its first request inside the existing
poll-error loop and preserves unacknowledged updates. The old unguarded
`offset=-1` probe discarded pending messages and terminated the worker on a
connect timeout. Readiness requires the marketplace probe and revokes polling
readiness if its worker terminates; process liveness remains separate.

Cold connection handshakes from this VPS to both Railway aliases and Telegram
intermittently timed out. For Railway, packet headers showed selected
ClientHello segments receiving no ACK after TCP establishment. HTTP/2, pooling
and a TLS 1.2 cap did not
repair complete turns; the earlier tiny SSE success was insufficient evidence.

`infra/gateway-edge/` is deployed as `tapalak-gateway-edge` in the existing Vercel
account. Three exact rewrites forward health and the two model paths to the same
Railway gateway, preserving its authentication and allowlist. A separate
allowlisted Telegram function authorizes only the existing bot; its inbound URLs
contain method names, not bot tokens. It never starts a poller. Both hops retain
certificate and hostname verification, and no new retry policy is added.

Incoming updates first reach the edge `/webhook`, which verifies Telegram's
secret header and forwards only to `https://tapalak.esen.works/webhook`; the VPS
independently checks the same secret. Direct Telegram delivery to the correct VPS
IP timed out, while the authenticated relay preserves queued updates. Registration
uses `max_connections=1` so the arrival-order coalescer retains its ordered input.

Webhook delivery avoids a continuous serverless long poll:
[provisioned memory is billed even while waiting for I/O](https://vercel.com/docs/functions/usage-and-pricing).

From the real container, independent normal-TLS connection gates passed for both
edge health and relayed Telegram `getMe`. A complete real phone → one-som →
router pipeline then passed with streaming deltas and unchanged source facts.
The unused custom hostname was not adopted after a non-retryable CA rate limit.

## Search and rendering contract

The Clojure/clj-harness stack remains in place. Migrating to Mastra or AI SDK would not replace the typed JEV endpoint and would require moving working session, tracking, callback and conversation-serialization code.

The conversation agent supplies full intent and up to three Lalafo keyword variants. For a matching commercial rental it selects a named provider category. Independent keyword and category feeds share one deduplicated pool of at most 200 eligible listings. Only the category request can send `price[from]`/`price[to]` in KGS, without `currency`; this preserves the seller’s original price. Local checks still apply to every listing. Compare matching currencies directly; compare source KGS prices against foreign bounds at the official NBKR daily rate. Never change the displayed price or let the model invent a rate.

Interactive commercial rental searches can include a specific unit with a comparable asking price but an unstated period under “С оговорками”. If both structured price fields are missing, one explicit, currency-labelled asking price in the description can qualify for review, not a confirmed match. The amount remains a seller quote, not a structured price. Rates per metre or workstation do not establish the requested total. Saved alerts may use the same discovery category but do not opt into these unconfirmed leads.

For budgeted interactive rental searches JEV also checks the exact source amount against the specific premises, requested area and billing terms. A conflicting total or ambiguous unit basis vetoes an otherwise positive fit; only a missing period may qualify under the rental exception.

JEV evaluates fit, condition, evidence and risk through `/api/v1/systemone`. Complete typed responses are required for every batch; a partial or failed batch fails the entire selection. Valid empty decisions remain empty. Prices, currencies, URLs and images remain on the original source cards. Descriptions are never shortened before selection.

Typed decisions are reconciled before admission: missing product-identity evidence, explicit incompatibility and current-offer price/currency conflicts cannot be recommended. A concrete suspicious-source decision can only remain an uncertain alternative. Historical purchase prices are not current-offer conflicts, and a missing photo or description is not an automatic exclusion. JEV classifies supplied seller claims; it does not verify actual hardware or the seller.

A seller's specific measurement for the offered unit takes precedence over a broad category range. A feature available only on some revisions does not confirm that the unit has it. If the selector flags a missing requested fact, the listing can appear only under “С оговорками”; a confirmed contradiction excludes it.

When a listing has a price list, the displayed amount must buy the version with the requested features. A cheaper base version does not establish the price of an upgrade, even if both fit the budget. Extra prices for unrelated items or delivery do not disqualify a correctly priced offer.

For local purchases the marketplace city is a fallback: an explicit item or pickup location in the seller's text takes precedence, unlike a delivery area. Selection distinguishes an advertiser buying used goods from one selling them, including mixed Kyrgyz/Russian listings. A genuine sale can include an optional trade-in.

Search results use the selector's existing fit decisions to send direct matches as “Подходят под запрос” and other accepted candidates as “С оговорками”, in separate native Rich HTML messages. Empty groups are omitted. Each group shows every row that fits; actual payload overflow stays cached behind next/back controls on that same message. Whole source facts and warnings remain visible, never clipped qualifications or invented summaries. An exact common title prefix may appear above the rows. The displayed title or suffix links directly to its source. When every displayed price has the same explicit currency, its unit appears once in the price header; mixed currencies and missing values retain per-row labels. Amounts are never converted or rounded. Photos and a separate introductory essay are not shown. Clarification, research and unavailable responses without cards retain their checked text. Collection/selection counters stay in “Как отбирали”. Legacy fallback uses the same group boundaries and pages without dropping records.

When every listing on a Rich page has the same complete value for a comparison field, the page shows its label and value once. Differences keep their own column, in the requested order. If all visible fields are shared, the two remaining columns are product and price; each listing still shows its own qualifications. A dash means no value is available, not zero or “no”. Missing values do not shift later fields. On mixed pages an asterisk beside a number identifies a repeated unknown condition. Legacy messages label their values inline.

On a page of the same model, the Rich table can show the common vehicle name and shared title attributes once. Each listing link retains its own distinguishing text. A year or transmission already displayed in that row's comparison fields need not be repeated in its link. If source values disagree, the title's value stays visible. Free-form seller titles are not abbreviated by this rule.

Each group initially sorts by ascending authoritative KGS price. “Порядок” reveals sort modes; “Свернуть” closes the menu without changing the exact visible content or page history. Sorting uses the group's complete cached pool without a new search or model call, keeps unknown comparable prices last, and preserves its original expiry and globally unique number range. Next, back and sort edit only that group's message. Back restores the exact previous page; sort returns to the first page. Failed edits preserve the confirmed view. Ambiguous content edits withhold only that group's numbered references until reconciled; keyboard-only uncertainty preserves unchanged cards. Initial sends stop on uncertainty without automatic replay. The bell opens an owned, expiring budget/frequency draft; only “Включить уведомления” saves it. Price-threshold and separate follow-search buttons remain absent.

Collection, selector or pre-search conversation-provider failure is unavailable, not an empty successful market. A failed tracker check must not retire unseen candidates.

## Required configuration

| Variable | Purpose |
| --- | --- |
| `BOT_TOKEN` | Existing Telegram bot identity; keep exactly one bot process |
| `OPENROUTER_API_KEY` | Dedicated credential from `pass openrouter/lalabot-token`; do not overwrite or reuse the old global entry |
| `OPENROUTER_BASE_URL` | `https://tapalak-gateway-edge.vercel.app/api/v1/chat/completions` |
| `JEV_BASE_URL` | `https://tapalak-gateway-edge.vercel.app/api/v1/systemone` |
| `EXA_API_KEY` | Buying research; existing credential from `pass api/exa`, runtime only |
| `TELEGRAM_PROXY_URL` | `https://tapalak-gateway-edge.vercel.app/telegram`; current bot token authenticates in a bearer header |
| `SESSION_DB_PATH` | `/data/tapalakbot-sessions.db` |
| `MONITOR_DB_PATH` | `/data/tapalakbot-monitor.db` |
| `PORT` | Plain HTTP container port; default 8080 |
| `JAVA_TOOL_OPTIONS` | `-Djava.net.preferIPv4Stack=true`; do not restore the ineffective TLS 1.2 cap |
| `WEBHOOK_URL` | `https://tapalak-gateway-edge.vercel.app/webhook` |
| `TELEGRAM_WEBHOOK_SECRET` | Existing `pass telegram/tapalakbot/webhook-secret`; same hosted secret on edge and VPS |
| `MONITOR_ADMIN_TOKEN` | Required before exposing the monitor administration API |

Model names and JEV bounds are in `resources/config.edn`: `google/gemini-3.5-flash`, `typesafe/jev-1.13`, batches at most 20, concurrency at most three, and 30-second request timeouts. Source descriptions are not truncated to fit a request; oversized individual listings fail explicitly.

Save runtime variables with Dokploy `application.saveEnvironment` without deploying. Preserve existing values and build settings; set `createEnvFile=false` because this Clojure image reads runtime environment variables and does not need a plaintext build-checkout `.env` file. `main` has auto-deploy enabled, so complete this preparation before pushing.

## Verification before release

```bash
clojure -M -e "(require 'tapalakbot.bot 'tapalakbot.server) (println :compile-ok)"
clojure -M:test
node --test infra/gateway-edge/test/*.test.mjs
clojure -M:run "дорожка для ходьбы до 15000"
```

The terminal command is one-shot and must exit. An unavailable response is useful outage evidence, not a successful positive integration test.

With working credentials, exercise the real agent, Lalafo and JEV together. For result delivery, verify both fit groups, the complete accepted count, source IDs, monetary facts, brief descriptions, same-message overflow pagination and exact back history, independent cached sorting, title links and distinct topics. API acceptance establishes the native document and controls, not Android/iOS visual layout.

## Gateway and bot release order

1. Verify the OpenRouter credential against both the configured conversation model and the typed System One endpoint without printing the key.
2. If gateway code changed, deploy `infra/openrouter-proxy/` to its authorized Railway service; otherwise reuse the verified running service. It must require the same bearer credential and allow only `/api/v1/chat/completions` and `/api/v1/systemone`.
3. If edge code changed, deploy only `infra/gateway-edge/` with a supported CLI: `pnpm dlx vercel@latest deploy --prod --yes --cwd infra/gateway-edge`. Its hosted production `BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` must reuse the existing credentials, provided through stdin as exact bytes without a trailing newline, never argv or a plaintext env file.
4. Check edge health, both authenticated model routes, Telegram `getMe`, wrong-bearer 401 and forbidden-method 404. Run the full multi-call agent from the VPS without starting polling; a healthy edge alone is not sufficient.
5. Set matching endpoints and secrets in Dokploy. Keep the webhook at the edge URL and `max_connections=1`; the VPS target is fixed inside the ingress function. Preserve the Telegram host entry, persisted volume, one replica and persisted stop-first update and rollback order.
6. Release the verified source through the existing Dokploy application. Do not use obsolete standalone `docker run` or NixOS/systemd instructions.
7. Check `/health`, `/ready`, Swarm task state and `getWebhookInfo` (edge URL, one connection, no growing queue). Expect no polling thread in webhook mode. Exercise an actual Telegram conversation and callback; `/ready` does not establish model validity or external delivery.

Do not publish code or restart production merely because deterministic tests pass while model verification is blocked.

## Observed verification

- Bot/server namespaces compiled; 120 deterministic tests / 470 assertions passed, including initial-search delivery and cached sorting through the actual Rich transport helper. The pinned shared harness previously passed its 17-test / 55-assertion suite.
- Real one-shot CLI: compact electric walking treadmill under 15,000 KGS, 61 JEV candidates, 15 confirmed plus 38 uncertain matches, 8 rejected; first 20 cards stayed within budget and the process exited normally.
- Real same-session phone → one-som follow-up → different-router search succeeded through the hosted gateway with actual content deltas. The follow-up retained iPhone context, returned a valid empty pool and a bounded two-sentence reply; the new product did not leak phone cards. Accepted source fields remained unchanged.
- Focused real JEV checks excluded an unidentified “Брали за 18000” offer and a current ruble/KGS conflict, retained explicitly under-desk controls, kept unsupported form factors uncertain, recognized an explicit device defect and rejected an exchange-only offer.
- Model uncertainty is not a known model mismatch: live JEV checks exclude Xiaomi A4 from an AX3000-family request, retain AX3000T, and retain both for an unrestricted router request. In-family suffixes and unrelated seller search tags are not contradictions by themselves. This remains a typed semantic decision, not a lexical blacklist or confidence threshold.
- Real two-turn treadmill evaluation enforced 20,000 then 15,000 KGS while retaining conversation context and unchanged cross-turn source facts.
- The hosted gateway deployment reached `SUCCESS`; health, Gemini, JEV and SSE forwarding passed. Wrong bearer returned 401 and forbidden routes 404. Both model routes also returned 200 from the production VPS.
- The production network's Java HTTP client fetched Lalafo directly with status 200 and complete descriptions up to 2,354 characters.
- Historical native desktop captures show raw source cards, not production JEV selections. Record actual production Rich cards, pagination, refinements and topic isolation in the consumer receipts; do not reuse that baseline as selector proof.

Gateway release identity, exact Dokploy rollout identity and post-release consumer evidence are kept in the sanitized deployment/verification receipts. Historical invalid-key and missing-gateway failures are retained as outage baselines, not current blockers.

## Advisor release verification

The advisor adds Exa research and image evidence on the existing conversation path; it must not start a separate agent, poller or selector. Prepare `EXA_API_KEY` in Dokploy runtime before the auto-deployed push. Preserve all other variables, persisted volumes, webhook registration and stop-first policies.

Before migrating retained monitor data, create private consistent SQLite snapshots (for example, JDBC `VACUUM INTO` inside the running container), not a bare copy of a live WAL database. The provenance migration is additive and transactional: old mixed seen rows become unknown; only a subsequent filter edit reopens those unknown rows.

Release evidence is recorded in the existing search/tracking V2 execution journal. Native MTProto/Rich proof is not an Android/iOS layout screenshot. Never call a corrected replay a new autonomous conversation.
