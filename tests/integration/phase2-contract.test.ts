// Phase 2 contract (docs/phase2-mcp.md, PLAN §9, build plan G6):
// (1) every tool in the doc's table maps to modules and exports that exist (reads to queries/*, writes
//     through services/*); (2) every write service a tool maps to refuses a viewer context (FORBIDDEN, P-4),
//     even with an AI client set; (3) an admin context with aiClient writes timeline rows with actor
//     `ai:<client>` and source `AI: <client>` (AC-6 holds), research gets origin `ai`, and the timeline
//     query shows the actor as `AI: <client>`. Each test makes its own records.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { isDomainError } from "@/domain/errors";
import { timeline } from "@/server/queries/detail";
import type { ServiceCtx } from "@/server/services/context";
import { account, prospect, serviceCtx } from "../support/business-fixture";
import { ctxOf, dbOf } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 2 });
afterAll(async () => {
  await app.end();
  await owner.end();
});

type Tool = { name: string; kind: "read" | "write"; maps: { module: string; name: string }[] };

function documentedTools(): Tool[] {
  const doc = readFileSync(path.resolve(import.meta.dirname, "../../docs/phase2-mcp.md"), "utf8");
  return [...doc.matchAll(/^\| `([a-z_]+)` \| (read|write) \| (.+?) \| .* \|$/gm)].map((m) => ({
    name: m[1]!,
    kind: m[2] as Tool["kind"],
    maps: [...m[3]!.matchAll(/`([a-z/-]+)#([A-Za-z0-9_]+)`/g)].map((x) => ({ module: x[1]!, name: x[2]! })),
  }));
}

/** `queries/accounts` → src/server/queries/accounts.ts; `domain/engine/index` → src/domain/engine/index.ts. */
const importOf = (module: string) => import(module.startsWith("domain/") ? `@/${module}` : `@/server/${module}`) as Promise<Record<string, unknown>>;

const withAi = (ctx: ServiceCtx, client: string): ServiceCtx => ({ ...ctx, actor: { ...ctx.actor, aiClient: client } });

describe("Phase 2 MCP contract", () => {
  it("every documented tool maps to existing queries (reads) or services (writes)", async () => {
    const tools = documentedTools();
    expect(tools.length).toBeGreaterThanOrEqual(15);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    for (const t of tools) {
      expect(t.maps.length, t.name).toBeGreaterThan(0);
      for (const m of t.maps) {
        const mod = await importOf(m.module);
        expect(typeof mod[m.name], `${t.name}: ${m.module}#${m.name}`).toBe("function");
        if (t.kind === "read") expect(m.module, t.name).toMatch(/^queries\//);
        else expect(m.module, t.name).toMatch(/^(services|domain)\//);
      }
      if (t.kind === "write") expect(t.maps.some((m) => m.module.startsWith("services/")), t.name).toBe(true);
    }
  });

  it("every write service a tool uses refuses a viewer context, AI client or not (P-4)", async () => {
    const accountId = await account(owner);
    const viewer = withAi(serviceCtx(app, "viewer"), "claude-desktop");
    const args: Record<string, unknown[]> = {
      updateFields: ["account", accountId, { owner_pic: "MCP" }],
      setStatus: ["account", accountId, "Outreach"],
      setOutcome: ["account", accountId, "Open"],
      setNextAction: ["account", accountId, { text: "Call", due: "2027-03-20" }],
      bulkTag: ["account", [accountId], { name: "mcp-contract" }],
      bulkUntag: ["account", [accountId], randomUUID()],
      createEntry: [{ kind: "note", accountId, body: "from MCP" }],
      decide: [randomUUID(), "no"],
      preview: [randomUUID()],
      commit: [randomUUID(), randomUUID()],
    };
    const writes = documentedTools().filter((t) => t.kind === "write").flatMap((t) => t.maps.filter((m) => m.module.startsWith("services/")));
    expect(writes.length).toBeGreaterThan(0);
    for (const m of writes) {
      const fn = (await importOf(m.module))[m.name] as (ctx: ServiceCtx, ...a: unknown[]) => Promise<unknown>;
      expect(args[m.name], `test arguments for ${m.name}`).toBeDefined();
      const err = await fn(viewer, ...args[m.name]!).catch((e: unknown) => e);
      expect(isDomainError(err, "FORBIDDEN"), `${m.module}#${m.name}`).toBe(true);
    }
    expect((await owner.query("SELECT owner_pic, own_status FROM gtm.accounts WHERE id = $1", [accountId])).rows[0]).toEqual({ owner_pic: null, own_status: "Target" });
  });

  it("an AI client's writes carry actor ai:<client> and source AI: <client>; the timeline shows AI: <client>", async () => {
    const { createEntry } = await import("@/server/services/notes");
    const { setStatus } = await import("@/server/services/records");
    const { bulkTag } = await import("@/server/services/tags");
    const accountId = await account(owner);
    const prospectId = await prospect(owner, accountId);
    const ai = withAi(serviceCtx(app, "admin"), "claude-desktop");
    await createEntry(ai, { kind: "note", accountId, body: "Spoke to the team" });
    await createEntry(ai, { kind: "research", accountId, prospectId, body: "Raised a round" });
    await setStatus(ai, "prospect", prospectId, "Outreach");
    await bulkTag(ai, "account", [accountId], { name: `mcp-${randomUUID().slice(0, 8)}` });

    const rows = (
      await owner.query<{ type: string; actor: string; source_label: string; origin: string | null }>(
        "SELECT type, actor, source_label, payload->>'origin' AS origin FROM gtm.timeline_events WHERE account_id = $1 ORDER BY created_at, type",
        [accountId],
      )
    ).rows;
    expect(rows.map((r) => r.type).sort()).toEqual(expect.arrayContaining(["note", "research", "status_changed", "tag_added"]));
    for (const r of rows) {
      expect(r.actor).toBe("ai:claude-desktop");
      expect(r.source_label).toBe("AI: claude-desktop");
    }
    expect(rows.find((r) => r.type === "research")!.origin).toBe("ai");
    // AC-6 on these rows: no empty source label.
    expect(rows.filter((r) => !r.source_label?.trim())).toEqual([]);

    const page = await timeline(ctxOf(dbOf(app), "viewer"), { accountId });
    expect(page.items.length).toBe(rows.length);
    for (const item of page.items) {
      expect(item.actor).toBe("ai:claude-desktop");
      expect(item.actorName).toBe("AI: claude-desktop");
      // AI entries are not editable in the UI (only a user's own hand-written note/research is).
      expect((item as { editable?: boolean }).editable).toBe(false);
    }
  });

  it("an AI client slug outside the actor pattern is refused before anything is written", async () => {
    const { createEntry } = await import("@/server/services/notes");
    const accountId = await account(owner);
    const bad = withAi(serviceCtx(app, "admin"), "Claude Desktop!");
    await expect(createEntry(bad, { kind: "note", accountId, body: "x" })).rejects.toThrow();
    expect((await owner.query("SELECT count(*)::int AS n FROM gtm.timeline_events WHERE account_id = $1", [accountId])).rows[0]).toEqual({ n: 0 });
  });
});
