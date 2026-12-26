import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EVENT_TYPES,
  TIMELINE_PAYLOADS,
  TypedPayload,
  actors,
  events,
  formatHistoryLine,
  makeEvent,
  parseHistoryLine,
  sourceLabels,
} from "@/domain/timeline";

const accountId = randomUUID();
const prospectId = randomUUID();
const userId = randomUUID();
const ctx = { actor: actors.user(userId), sourceLabel: sourceLabels.manual };

describe("timeline registry", () => {
  it("covers SPEC §4.3 types (imported is a created event with an import source) plus next_action_set and field_unlocked", () => {
    expect(EVENT_TYPES.sort()).toEqual(
      [
        "created",
        "status_changed",
        "outcome_changed",
        "field_changed",
        "field_conflict",
        "tag_added",
        "tag_removed",
        "merged",
        "note",
        "research",
        "next_action_set",
        "field_unlocked",
        "note_edited",
        "note_deleted",
      ].sort(),
    );
  });

  it("constructors build validated rows and derive entity from the target", () => {
    const e = events.statusChanged(ctx, { accountId, prospectId }, { from: "Outreach", to: "Meeting", locked: true });
    expect(e).toEqual({
      type: "status_changed",
      accountId,
      prospectId,
      payload: { entity: "prospect", from: "Outreach", to: "Meeting", locked: true },
      sourceLabel: "Manual",
      importBatchId: null,
      actor: `user:${userId}`,
    });
    expect(events.created({ actor: actors.migration, sourceLabel: sourceLabels.migration }, { accountId }, { status: "Target" }).payload).toEqual({
      entity: "account",
      status: "Target",
    });
  });

  it("rejects bad payloads, actors, empty sources and misplaced content hashes", () => {
    expect(() => events.statusChanged(ctx, { accountId }, { from: null, to: "Won" as never, locked: false })).toThrow();
    expect(() => events.note({ ...ctx, actor: "root" as never }, { accountId }, { title: null, body: "x", link: null })).toThrow();
    expect(() => events.note({ ...ctx, sourceLabel: "  " }, { accountId }, { title: null, body: "x", link: null })).toThrow();
    expect(() => makeEvent("note", ctx, { accountId }, { title: null, body: "x", link: null }, { contentHash: "h" })).toThrow(/only for research/);
    expect(() => makeEvent("research", ctx, { accountId }, { origin: "manual", title: null, body: "x", link: null, parts: null })).toThrow(/content_hash/);
    expect(() => makeEvent("tag_added", ctx, { accountId }, { entity: "prospect", tagId: randomUUID(), tagName: "T" })).toThrow(/prospectId/);
    expect(() => makeEvent("status_changed", ctx, { accountId }, { entity: "account", from: null, to: "Target", locked: false, extra: 1 } as never)).toThrow();
  });

  it("research rows carry the content hash; notes and research accept markdown and an optional link", () => {
    const r = events.research(ctx, { accountId }, { origin: "manual", title: "T", body: "**b**", link: "https://example.com/x", parts: null }, "abc");
    expect(r.contentHash).toBe("abc");
    expect(events.note(ctx, { accountId }, { title: null, body: "n", link: null }).contentHash).toBeUndefined();
  });

  it("actor and source label helpers", () => {
    expect(actors.ai("claude")).toBe("ai:claude");
    expect(() => actors.user("not-a-uuid")).toThrow();
    expect(sourceLabels.import("list.csv")).toBe("Import: list.csv");
    expect(sourceLabels.ai("claude")).toBe("AI: claude");
  });

  it("TypedPayload discriminates by type", () => {
    for (const t of EVENT_TYPES) expect(TIMELINE_PAYLOADS[t]).toBeDefined();
    expect(TypedPayload.safeParse({ type: "field_unlocked", payload: { entity: "account", field: "website" } }).success).toBe(true);
    expect(TypedPayload.safeParse({ type: "field_unlocked", payload: { entity: "account" } }).success).toBe(false);
    expect(TypedPayload.safeParse({ type: "imported", payload: {} }).success).toBe(false);
  });
});

describe("History lines (D1, migration)", () => {
  it("parses the PY add_hist format, including sources with parentheses, and round-trips", () => {
    const line = 'Country: "Vietnam" (Inbox › synthetic.csv (ChatGPT, 01/02/2026)) khác với "Singapore"';
    const p = parseHistoryLine(line);
    expect(p).toEqual({ field: "Country", incoming: "Vietnam", source: "Inbox › synthetic.csv (ChatGPT, 01/02/2026)", current: "Singapore" });
    expect(formatHistoryLine(p)).toBe(line);
  });

  it("keeps unparseable lines raw", () => {
    expect(parseHistoryLine("edited by hand")).toEqual({ raw: "edited by hand" });
    expect(formatHistoryLine({ raw: "edited by hand" })).toBe("edited by hand");
  });
});
