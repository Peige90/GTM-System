import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ChangeSet, emptyChangeSet, isEmptyChangeSet } from "@/domain/changeset";
import { CHANGESET_SCHEMA_FILE, renderChangeSetSchema } from "../../../scripts/export-changeset-schema";

describe("ChangeSet contract", () => {
  it("changeset.schema.json is up to date (run pnpm changeset:schema)", () => {
    expect(readFileSync(CHANGESET_SCHEMA_FILE, "utf8")).toBe(renderChangeSetSchema());
  });

  it("an empty ChangeSet parses and is empty", () => {
    const cs = emptyChangeSet();
    expect(ChangeSet.parse(cs)).toEqual(cs);
    expect(isEmptyChangeSet(cs)).toBe(true);
    expect(isEmptyChangeSet({ ...cs, rowRefs: [{ row: 0, accountRef: randomUUID(), prospectRef: null }] })).toBe(true);
  });

  it("accepts temporary ids for new records and resolves rows to them", () => {
    const existing = randomUUID();
    const cs = {
      ...emptyChangeSet(),
      accounts: {
        create: [{ ref: "tmp:acc:1", key: "synthetic-a.example", seq: 10, fields: { company: "Synthetic A", country: "Vietnam", sources: ["Import: x.csv"] }, lockedFields: [] }],
        update: [{ id: existing, set: { industry: "Fintech" } }],
      },
      prospects: {
        create: [{ ref: "tmp:pro:1", accountRef: "tmp:acc:1", key: "li:synthetic-person", seq: 3, fields: { full_name: "Test Person" }, lockedFields: [] }],
        update: [],
      },
      events: [{ type: "created", accountRef: "tmp:acc:1", prospectRef: null, payload: { entity: "account", status: "Target" } }],
      rowRefs: [{ row: 0, accountRef: "tmp:acc:1", prospectRef: "tmp:pro:1" }],
      skippedRows: [{ row: 1, reason: "missing_company" }],
    };
    expect(ChangeSet.safeParse(cs).success).toBe(true);
    expect(isEmptyChangeSet(ChangeSet.parse(cs))).toBe(false);
  });

  it("rejects unknown fields, keys in field sets, wrong ref shapes and bad event payloads", () => {
    const base = emptyChangeSet();
    const bad = [
      { ...base, accounts: { create: [], update: [{ id: randomUUID(), set: { not_a_field: "x" } }] } },
      { ...base, accounts: { create: [], update: [{ id: randomUUID(), set: { account_key: "k" } }] } },
      { ...base, rowRefs: [{ row: 0, accountRef: "tmp:pro:1", prospectRef: null }] },
      { ...base, events: [{ type: "created", accountRef: randomUUID(), prospectRef: null, payload: { entity: "account", status: "Won" } }] },
      { ...base, events: [{ type: "imported", accountRef: randomUUID(), prospectRef: null, payload: {} }] },
      { ...base, version: 2 },
      { ...base, extra: true },
    ];
    for (const b of bad) expect(ChangeSet.safeParse(b).success, JSON.stringify(b).slice(0, 120)).toBe(false);
  });
});
