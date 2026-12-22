# TapalakBot deployment

## Actual production topology

Verified on 2026-10-24:

- SSH host: `krugosvet` (`147.45.158.152`). The old NixOS host is not the release target.
- Dokploy application: `zXRWauuXqMP-7XIYSWLR5`, project `tapalakbot`, environment `production`.
- Docker Swarm service: `tapalakbot-production-densux`, one replica. Do not launch a standalone replacement container or a second Telegram poller.
- Source: `https://github.com/snqb/tapalakbot-v2.git`; Dokploy uses the root Dockerfile and root build context.
- Persistent volume: `tapalakbot-production-data` mounted at `/data`.
- Retained direct-diagnostic host mapping: `149.154.167.220 api.telegram.org`. Production Telegram requests use the authenticated edge relay. Java networking options are obsolete in v3.
- Production ingress uses `https://tapalak-gateway-edge.vercel.app/webhook`, which authenticates and forwards to the fixed VPS webhook. The bot is `@tapalakin_bot`; expect one Bun process and no poller after the v3 cutover.

Updates and rollbacks must both use stop-first ordering. Process health alone does not establish that model credentials or the external gateway work.

Persist rollout policy through Dokploy `application.update`: both
`updateConfigSwarm` and `rollbackConfigSwarm` must be objects containing
`Parallelism: 1` and `Order: "stop-first"`. Manual `docker service update` settings
were overwritten by deployment until these API fields were saved. Dokploy also
removes manual `ContainerSpec.Hosts` entries: the image entrypoint writes the
Telegram address, and the effective container mapping must be checked after rollout.

Polling is for an isolated development bot only: omit both webhook variables.
Startup refuses to remove an existing webhook. Poll from the earliest unacknowledged
update, never `offset=-1`. `/ready` requires a successful marketplace probe and
working transport. `/health` is process liveness only.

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

V3 runs Bun 1.3.14, TypeScript, grammY, AI SDK Chat SSE, Zod and SQLite. The image builds and tests from `app/` without a JVM. The retained Clojure sources describe v2 only. Use `bun run start` only for an authorized exclusive bot instance.

The conversation agent supplies full intent and up to three Lalafo keyword variants. For a matching commercial rental it selects a named provider category. Interactive searches deduplicate across feeds and vary the depth with category mix, age, page yield and budget, up to 1,000 eligible listings. Above 200, one preliminary JEV question per listing prioritizes likely and ambiguous offers. The detailed pass samples the tail as well as the top of the feed. It checks up to 200 listings, then up to 60 more if fewer than ten match directly. Only detailed decisions can put a listing in the results. Saved alerts keep their separate 200-listing limit.

Only the category request can send `price[from]`/`price[to]` in KGS, without `currency`; this preserves the seller’s original price. Local checks still apply to every listing. Compare matching currencies directly; compare source KGS prices against foreign bounds at the official NBKR daily rate. Never change the displayed price or let the model invent a rate.

Interactive commercial rental searches can include a specific unit with a comparable asking price but an unstated period under “С оговорками”. If both structured price fields are missing, one explicit, currency-labelled asking price in the description can qualify for review, not a confirmed match. The amount remains a seller quote, not a structured price. Rates per metre or workstation do not establish the requested total. Saved alerts may use the same discovery category but do not opt into these unconfirmed leads.

For budgeted interactive rental searches JEV also checks the exact source amount against the specific premises, requested area and billing terms. A conflicting total or ambiguous unit basis vetoes an otherwise positive fit; only a missing period may qualify under the rental exception.

JEV evaluates fit, condition, evidence and risk through `/api/v1/systemone`. Complete typed responses are required for every batch; a partial or failed batch fails the entire selection. Valid empty decisions remain empty. Prices, currencies, URLs and images remain on the original source cards. Descriptions are never shortened before selection.

For up to three shortlisted listings, Gemini checks the first usable Lalafo photo while other listings are being evaluated. JEV considers the observations alongside the seller’s text. An image can show a marking or visible damage, not prove authenticity or working order. Missing or unreadable images leave the text check intact. Saved alerts do not run photo analysis.

Typed decisions are reconciled before admission: missing product-identity evidence, explicit incompatibility and current-offer price/currency conflicts cannot be recommended. A concrete suspicious-source decision can only remain an uncertain alternative. Historical purchase prices are not current-offer conflicts, and a missing photo or description is not an automatic exclusion. JEV classifies supplied seller claims; it does not verify actual hardware or the seller.

A seller's specific measurement for the offered unit takes precedence over a broad category range. A feature available only on some revisions does not confirm that the unit has it. If the selector flags a missing requested fact, the listing can appear only under “С оговорками”; a confirmed contradiction excludes it.

When a listing has a price list, the displayed amount must buy the version with the requested features. A cheaper base version does not establish the price of an upgrade, even if both fit the budget. Extra prices for unrelated items or delivery do not disqualify a correctly priced offer.

For local purchases the marketplace city is a fallback: an explicit item or pickup location in the seller's text takes precedence, unlike a delivery area. Selection distinguishes an advertiser buying used goods from one selling them, including mixed Kyrgyz/Russian listings. A genuine sale can include an optional trade-in.

Search results group direct matches as “Подходят под запрос” and other accepted candidates as “С оговорками” in separate native Rich HTML messages. Empty groups are omitted. Each table puts prices on the left, normally right-aligned in their own column. For wide comparisons the price sits above the linked title in the first cell. A currency heading is used only when every row on that page has an amount and the same explicit display currency. Otherwise each price keeps its units or missing-value label. Each group shows every entry that fits; next/back controls edit the same message.

The bot sends both lists before loading photos. “Фото объявлений” then appears under the list in the same message, in groups of up to eight. Each update preserves the visible listings and their numbers. Changing the page or sort stops earlier photo batches. If Telegram cannot load an image, the list and any confirmed photos remain usable. Never repeat an ambiguous send. Clarification, research and unavailable responses without cards retain their checked text. Collection and selection counts stay in “Как отбирали”. Legacy fallback uses the same group boundaries and pages without dropping records.

In a new private topic with an implicit name and no custom icon, the first conversation call can suggest a short title and emoji. A user-chosen name or icon takes precedence. The Telegram gateway must allow `getForumTopicIconStickers` for native icons; if no icon matches, the emoji appears in the name. The search does not wait for the rename.

Requested specifications that vary appear once in a separate column, in the requested order. Identical complete values appear once above the rows. A dash means no value is available, not zero or “no”. On mixed pages an asterisk beside a number identifies a repeated unknown condition. Short bundles stay visible. Long unqualified accessory lists and secondary attributes can move to “Детали по номерам”. Equivalent standalone mobile capacities (64 GB and 64 ГБ) need only appear once; retain conflicting values and seller qualifications. Legacy messages label their values inline.

When memory or condition is requested, complete mobile feed attributes can fill otherwise empty comparison cells. A specific mobile model ending in “на 64 ГБ” can supply its capacity. Never infer storage from a card slot, optional upgrade, free space or an accessory. Preserve a conflicting seller value beside the linked listing. A structured condition belongs in the comparison once, not under the title as well.

For mobile devices, “Объём памяти” with an explicit unit also supplies storage in the table and pair comparison. Do not use a conflicting capacity for a numeric difference. A page with multiple simple accessory lists uses “+” for included items and explains it once. Keep seller conditions, damaged accessories and “по фото” in full.

Explicit model names and specifications from the seller's description can supplement generic headings and missing parameters. The original description remains available in the listing. Source prices, links and selection are unchanged. Same-model listings can share an exact title prefix above the list. Each link keeps distinguishing details, including any title value that disagrees with the comparison fields.

Seller bundle lists stay together, including qualifications such as “по фото”. A drive in an accessories list does not count as an installed drive. The short view prioritizes missing parts, included accessories and measurements over general praise.

To compare two listings, send their numbers as “1 и 3”. Both must be visible in the current search, but they can belong to different result groups. The bot compares the displayed listings without spending another search. It calculates a price difference only for comparable amounts in the same currency.

Each listing keeps its price, link, specifications and warnings. For different memory capacities in the same unit, the comparison shows the higher-priced listing’s number, price premium and signed memory difference together. Otherwise the premium appears beside the price. Different values appear in bold; shared facts appear once. Conflicting capacities stay with their listing. The comparison has no seller prompts or buttons.

When a cheaper direct match on the same page has the exact same title and description, the higher-priced entry can point to it. Both links stay visible. Matching text does not establish that the seller or item is the same. The hint never displaces a listing or photo.

Open a listing by number to see the seller’s details. When the condition, price or a comparison field needs clarification, “Скопировать вопрос” copies the displayed draft. Paste it into the listing chat yourself. The bot never contacts the seller or includes the buyer’s search in the draft.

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
| `PRO_STARS` | Optional positive integer price in XTR for a one-off 30-day pass. Omit to disable sales. |
| `SUPPORT_CONTACT` | Operator's Telegram @username or HTTPS help page. Required for sales; retain for existing customers even with sales off. |
| `WEBHOOK_URL` | `https://tapalak-gateway-edge.vercel.app/webhook` |
| `TELEGRAM_WEBHOOK_SECRET` | Existing `pass telegram/tapalakbot/webhook-secret`; same hosted secret on edge and VPS |
| `MONITOR_ADMIN_TOKEN` | Required before exposing the monitor administration API |
| `MONITOR_HOST`, `MONITOR_PORT` | Internal API, default `127.0.0.1:8787`. Non-loopback binding requires the admin token. Keep this port private. |

`app/agent` and `app/advice` use `google/gemini-3.5-flash`. `app/selection` uses `typesafe/jev-1.13`, up to 20 listings and 30,000 UTF-16 units per serialized body, three workers and a 30-second request timeout. Source descriptions are not truncated to fit a request; oversized individual listings fail explicitly.

Save runtime variables with Dokploy `application.saveEnvironment` without deploying. Preserve existing values and build settings; keep `createEnvFile=false`. Never supply credentials during the image build. The auto-deploy branch is `main`.

## Migration and paid access

Before the first authorized cutover, freeze writes and take consistent private SQLite snapshots of **both** databases with `.backup` or `VACUUM INTO`. Rehearse on copies. Startup imports missing conversations from `sessions` without updating v2 rows, adds monitor columns and preserves legacy schedules. Historical price snapshots without a currency are excluded from monetary aggregates. Old message controls expire: repeat the search rather than binding a number to an unseen listing. Pending conversations survive restart; a claimed in-flight job is not replayed after a crash.

Keep sales off for the initial rollout. Verify the bot identity, migrated tracks, consent text and `/paysupport` contact before enabling sales. Free: 3 completed searches per Bishkek day and 1 daily watch. Pro: 30 per day, up to 10 watches, minimum interval 15 minutes. A confirmed empty result uses one search. Failed delivery and cancellation release the reservation. `/invite` credits both parties three extra searches after a new user's first nonempty result, up to ten friends. `/saved` compares the current page privately with a Widget, or a Rich table when unsupported.

From a numbered Lalafo detail, “Поделиться” opens an ephemeral choice for the person who pressed it. The plain share contains only the public listing URL. Adding an invitation is optional; the sender still chooses a chat and confirms in Telegram. The invite link opens the bot without running a search. Existing users keep their active search and receive no new-user credit. Verify the two balances in `/invite` after the new user's first confirmed nonempty result, never merely after opening a link. At ten qualifying friends, sharing an item no longer offers a bonus.

Validate checkout in Telegram's test environment before public sales. Access starts only on a matching successful XTR payment, never on invoice or pre-checkout. The same charge cannot grant access twice. With the correct `SESSION_DB_PATH`, inspect a settled payment using `bun app/refund.ts <user-id> <charge-id>`. Only a separately approved `--confirm` calls Telegram. Reconcile uncertain outcomes before retrying. Do not roll a paid bot back to stale snapshots: stop sales, reconcile outstanding Stars charges, retain the current ledger and plan restoration of new conversations and monitor edits first.

Use `https://t.me/tapalakin_bot?start=pro` for the offer once released. Unlike plain `/start`, it keeps the current search. A successful payment never automatically repeats a blocked request. The same private topic can offer a copy button for a recent short request; the buyer decides whether to send it again.

### Isolated Telegram Stars rehearsal

Create a separate bot with BotFather in [Telegram's test network](https://core.telegram.org/bots/webapps#using-bots-in-the-test-environment). Use a test client and supply `TEST_BOT_TOKEN`, `TEST_PRO_STARS`, `TEST_SUPPORT_CONTACT` and the model credentials at runtime. Never reuse the real token. Run `bun run start:test` from the project root with no other poller for this test bot. This uses grammY's `/test/` API, separate databases under `data/telegram-test/<bot-id>/`, loopback listeners and no production gateway for Telegram. Model and marketplace calls remain real. The optional test profile command is `TELEGRAM_ENV=test bun run setup:telegram --apply`.

In that bot open `/pro`, view terms, accept once and pay using test Stars. Check the new limit, confirm the original numbered selection still opens and enable a 15-minute watch. Inspect a refund with `bun run refund:test <user-id> <charge-id>` from the same directory. Only with operator approval, append `--confirm` and verify the balance and `/track` after refund. Test credentials without an explicit environment block normal startup.

### Pilot and cost checks

After release the owner can invite up to ten pilot users at once through `https://t.me/botinvite/tapalakin_bot`. Use this only with willing testers. Telegram's `write_access_allowed.inviter` opens the welcome screen for new private chats without a referral credit, an automatic search or a reset. Group tariff and invite buttons point the person who pressed them to the private bot, not to a public balance.

In a fresh private chat with searches remaining, check the one-tap example. A repeated tap must not spend a second search. From a result select “Следить”, change the budget, then choose “Каждые 15 минут · Pro”. This shortcut appears only when sales are enabled. Accept the terms in the test bot, pay and use the receipt within 30 minutes of opening the offer. Verify the same budget, product and topic. No watch should exist until “Включить уведомления” is pressed. A restart, replacement or cancelled draft invalidates the shortcut, not a confirmed payment. Reopen “Следить” from the original results if the draft expired.

For an existing daily v3 watch in a private chat, open `/track` and choose “Каждые 15 минут · Pro”. Payment leaves that daily interval unchanged. From the receipt choose the new frequency, or leave the existing one in place. Pro users can later select “Изменить частоту” in `/track`. Verify the original watch ID, budget and seen items after the change. A paused, deleted or revised watch must reject stale controls. Imported v2 schedules keep their existing policy.

Run `SESSION_DB_PATH=/data/tapalakbot-sessions.db bun run sales [YYYY-MM-DD]` against an explicitly selected session database. It is read-only and defaults to today in Bishkek. Use `TELEGRAM_ENV=test` and the test token for the isolated ledger. Search counts follow the day of quota reservation. Stars are counted on payment and matched refund receipt dates separately, before fees. Investigate unmatched refunds separately. `currentSnapshot` always describes current access, referral bonuses and pending orders, even when reporting a past day. Created orders do not prove invoice delivery. The remaining breakdown separates reported USD costs of dialog and monitoring calls by service. Missing prices are not zero. The observed totals exclude hosting, unreported costs and any interrupted writes. They are not a payout, an invoice reconciliation or a profit estimate.

Check [Telegram's developer terms, sections 6.2.4 and 6.2.6](https://telegram.org/tos/bot-developers#6-2-4-rewards-for-stars) before pricing. At the current reward rate of USD 0.013 per Star, private topics incur an additional non-refundable 15% on purchases, including subsequently refunded ones. A profile update does not switch off existing topics. Verify `getMe.has_topics_enabled` before enabling sales.

## Verification before release

```bash
bun install --frozen-lockfile --ignore-scripts
bun run check
bun run test
node --test infra/gateway-edge/test/*.test.mjs
docker build -t tapalakbot-v3-local .
bun run simulate "дорожка для ходьбы до 15000" "теперь до 10000"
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
8. Only when authorized to change the profile, run `bun run setup:telegram --apply` with the intended credentials. This sets the command menu, descriptions and callback mode, preserving existing topic settings. Only with separate approval of the non-refundable fee, append `--enable-topics-15pct` to enable private topics and the sidebar. Verify real clients, generation stop, topic ownership, a Widget and fallback, checkout, delivery and refund before enabling paid acquisition.

Do not publish code or restart production merely because deterministic tests pass while model verification is blocked.

## Historical verification (v2, not release evidence for v3)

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
