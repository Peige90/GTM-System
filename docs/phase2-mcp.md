# Phase 2 — MCP server: contract with Phase 1 code

Source: PLAN §9 "Phase 2 readiness", build plan G6. This is the contract Phase 2 builds on; it adds no
code to Phase 1. `tests/integration/phase2-contract.test.ts` reads the tool table below and fails if a
tool names a module or export that does not exist, or if the `ai:<client>` actor is not accepted end to
end (service → timeline row → timeline query). Change this file and that test together.

## Shape

- One remote MCP endpoint, `src/app/api/mcp/route.ts` (Phase 2 adds it to `ROUTES` in
  `src/server/auth/registry.ts` as `"admin"`). Personal tokens are issued by an admin; **only admins get a
  token** (PLAN §9): a token reads everything, which is the same as an export, and viewers cannot export.
- A Phase 2 guard (`mcpGuard` in `src/server/auth/guards.ts`, next to `userAction`/`adminAction`) maps the
  token to its owner and returns the same branded `Actor` the web guards return. It refuses a token whose
  owner is not an approved, unbanned admin, or whose session rules (`must_change_password`, ban, role
  change) would refuse the web session. Nothing else creates an `Actor`.
- **Reads:** `readCtx(actor)` (`src/server/queries/context.ts`) → the same `queries/*` the pages call.
  Zod inputs are reused as tool schemas: `AccountFilter`, `ProspectFilter` (`src/domain/filters.ts`),
  `TimelineQuery` (`queries/detail.ts`).
- **Writes:** `ctx.actor = { userId: <token owner>, role: "admin", aiClient: "<client>" }` (`ServiceActor`,
  `src/server/services/context.ts`), `db` = the app pool (`gtm_app`), `tz` = `APP_TIMEZONE`. Every write goes
  through the **same `services/*`** as the UI and Import: write lock + `data_version` (P-3), D13 two-step
  merge, `locked_fields`, rollup, the G-PII import gate on production. No tool writes SQL of its own.
- **Actor and source:** `actorOf(ctx)` = `ai:<client>` (timeline `actor`, CHECK
  `^ai:[a-z0-9][a-z0-9._-]{0,39}$`); `sourceOf(ctx)` = `AI: <client>` (timeline `source_label`, AC-6 stays 0);
  research entries get `origin = "ai"`. The timeline shows the actor as `AI: <client>`
  (`queries/detail.ts` `actorName`). `client` is a fixed slug per token (e.g. `claude-desktop`), never free
  text from the model.
- **RBAC:** two layers, as for the web: the guard (admin only) and the service (`assertAdmin` inside
  `withWriteLock` and every write service; a `role = "viewer"` context gets `FORBIDDEN`, P-4).
- **Audit:** timeline events carry `ai:<client>`. `user_audit`, `goal_audit` and `campaign_audit` keep the
  token owner's user id (`actor_kind = 'user'`); no tool below writes them in Phase 2.

## Tools

Kinds: `read` (queries, any admin token) and `write` (services, write lock). "Maps to" lists modules under
`src/server/` (or `src/domain/`) and their exports, `module#export`; the contract test imports each one.

| Tool | Kind | Maps to | Input |
|---|---|---|---|
| `search_accounts` | read | `queries/accounts#searchAccounts`, `queries/accounts#countAccounts` | `AccountFilter` |
| `search_prospects` | read | `queries/prospects#searchProspects`, `queries/prospects#countProspects` | `ProspectFilter` |
| `get_account` | read | `queries/detail#getAccount`, `queries/detail#accountProspects`, `queries/detail#accountDeals` | account id |
| `get_timeline` | read | `queries/detail#timeline`, `queries/detail#timelineTypeCounts` | account id, prospect id?, `TimelineQuery` |
| `dashboard` | read | `queries/dashboard#dashboardScope`, `queries/dashboard#actionQueue`, `queries/dashboard#researchSignals`, `queries/dashboard#funnel`, `queries/dashboard#dormant`, `queries/dashboard#todo` | dashboard filter |
| `data_health` | read | `queries/dashboard#dataHealth` | — |
| `campaign_results` | read | `queries/campaigns#listCampaigns`, `queries/campaigns#campaignResults` | campaign selection, `dim`, `count` (prospect/account), filter bar |
| `goal_progress` | read | `queries/goals#goalProgress` | — |
| `filter_options` | read | `queries/meta#filterOptions`, `queries/meta#allTags` | mode |
| `pending_review` | read | `queries/review#pendingReview` | index |
| `update_fields` | write | `services/records#updateFields` | entity, id, patch (D13 two-step: `confirmMergeWith`) |
| `set_status` | write | `services/records#setStatus` | entity, id, status |
| `set_outcome` | write | `services/records#setOutcome` | entity, id, outcome |
| `set_next_action` | write | `services/records#setNextAction` | entity, id, next action + due |
| `tag_records` | write | `services/tags#bulkTag`, `services/tags#bulkUntag` | entity, ids, tag |
| `add_note` | write | `services/notes#createEntry` | `{ kind: "note", accountId, prospectId?, title?, body, link? }` |
| `add_research` | write | `services/notes#createEntry` | `{ kind: "research", … }` (origin `ai`) |
| `decide_review` | write | `services/review#decide` | review id, yes/no |
| `upsert_accounts_prospects` | write | `domain/engine/index#ingestRecords`, `services/ingest#preview`, `services/ingest#commit` | rows already structured, mapping, source label |

`upsert_accounts_prospects` follows Import exactly: the rows are staged into an `import_batches` row (Phase 2
adds `stageRecords`, the structured-rows sibling of `stageUpload`, writing the same `staged_rows` shape and the
same caps: 5,000 rows, 5 staged batches per admin), then `preview` (summary + `previewId`) and `commit(batchId,
previewId)` — so P-3 ("preview cũ"), D14/D15, research sources and the G-PII gate apply unchanged.
`ingestRecords` is the engine entry point that takes header-keyed rows (no file); preview/commit run it through
the batch. The tool returns the preview first and commits only on a second call with that `previewId`.

**Not offered over MCP in Phase 2:** user management (`services/users`), campaigns and goals writes, data
export and recovery file, column preferences, unlocking fields. They stay in the web UI.

## Limits and logging
- Same limits as the web: request body caps, 5,000 rows per staged batch, 300 s function duration.
- Each tool call logs `{ tool, client, userId, counts, durationMs, error_code }` with `src/server/log.ts`
  (no values; the logger masks email and phone).
- Tokens: stored hashed (HMAC with a server key), shown once, revocable by an admin, expiry at most 90 days
  (the session age cap of the Google sign-in branch). Details are Phase 2's own plan.
