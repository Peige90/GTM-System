// Cases the synthetic generator does not produce (its workbook digest is
// pinned), added to the dataset in memory before it is loaded (review G-R, M3):
// statuses raised by an import, events in the half hour around local midnight
// on month and campaign edges, a tag removed and added again, odd countries.
import { randomUUID } from "node:crypto";
import type { SyntheticAccount, SyntheticDataset, SyntheticProspect } from "../../scripts/lib/synthetic/dataset";
import { actors, events, sourceLabels } from "@/domain/timeline";
import { STATUS_RANK, type Status } from "@/domain/vocab";
import { vnMidnight } from "./read-oracle";

const MIN = 60_000;
export const LONG_COUNTRY = `Republic of ${"Verylongname ".repeat(24)}`;

export function applyOverlay(d: SyntheticDataset): { imported: string[]; edges: string[]; retagged: string[] } {
  const batch = d.batches[1]!;
  const admin = actors.user(d.adminUserId);
  const moved = new Set(d.events.filter((e) => e.type === "status_changed").map((e) => e.prospectId ?? e.accountId));
  const people = Map.groupBy(d.prospects, (p) => p.accountId);
  const [running, finished] = [d.tags[0]!, d.tags[12]!];
  const taggedBy = (tagId: string) => new Set(d.accountTags.filter((x) => x.tagId === tagId && x.origin === "migration").map((x) => x.accountId));
  const used = new Set<string>();

  /** An untouched Target account (and its Target prospects), tagged in Excel with `tagId` (the tag is added when none is left). */
  const take = (tagId: string, withPeople: boolean): { a: SyntheticAccount; p: SyntheticProspect | undefined } => {
    const tagged = taggedBy(tagId);
    const free = d.accounts.filter((x) => {
      const ps = people.get(x.id) ?? [];
      return !used.has(x.id) && x.status === "Target" && !moved.has(x.id) && ps.every((p) => p.status === "Target" && !moved.has(p.id)) && ps.length > 0 === withPeople;
    });
    const a = free.find((x) => tagged.has(x.id)) ?? free.find((x) => !d.accountTags.some((t) => t.accountId === x.id && t.tagId === tagId));
    if (!a) throw new Error("overlay: the dataset has no suitable account left");
    if (!tagged.has(a.id)) d.accountTags.push({ accountId: a.id, tagId, origin: "migration" });
    used.add(a.id);
    return { a, p: people.get(a.id)?.[0] };
  };
  const set = (a: SyntheticAccount, p: SyntheticProspect | undefined, from: Status, to: Status, at: number, byImport: boolean) => {
    d.events.push({
      ...events.statusChanged(
        { actor: admin, sourceLabel: byImport ? batch.sourceLabel : sourceLabels.manual, importBatchId: byImport ? batch.id : null, at: new Date(at) },
        { accountId: a.id, prospectId: p?.id ?? null },
        { from, to, locked: !byImport },
      ),
      id: randomUUID(),
      createdAt: new Date(at),
    });
    if (p) p.status = to;
    else a.ownStatus = to;
    if (STATUS_RANK[to] > STATUS_RANK[a.status]) a.status = to;
    if (a.outcome === "Not started") a.outcome = "Open";
  };
  const at = (day: number, minutes = 600) => vnMidnight(d.today, day) + minutes * MIN;
  const imported: string[] = [];
  const edges: string[] = [];
  const retagged: string[] = [];

  // Raised by an import, inside the running campaign and this month.
  for (const to of ["Meeting", "Qualified Lead"] as const) {
    const { a, p } = take(running.id, true);
    set(a, p, "Target", to, at(-9), true);
    imported.push(p!.id);
  }
  // Import to Meeting, then a person to QL: the QL counts, the Meeting does not.
  const mixed = take(running.id, true);
  set(mixed.a, mixed.p, "Target", "Meeting", at(-8), true);
  set(mixed.a, mixed.p, "Meeting", "Qualified Lead", at(-6), false);
  imported.push(mixed.p!.id);
  // The account's own status raised by an import.
  const own = take(running.id, false);
  set(own.a, undefined, "Target", "Qualified Lead", at(-7), true);

  // 23:30 and 00:30 around the start of the month, prospects and own status.
  const monthStart = vnMidnight(`${d.today.slice(0, 7)}-01`);
  for (const offset of [-30, 30]) {
    for (const to of ["Meeting", "Qualified Lead"] as const) {
      const { a, p } = take(running.id, true);
      set(a, p, "Target", to, monthStart + offset * MIN, false);
      edges.push(p!.id);
    }
    const acc = take(running.id, false);
    set(acc.a, undefined, "Target", "Qualified Lead", monthStart + offset * MIN, false);
  }
  // Around the first and the last day of a campaign window (end_date + 30 days).
  for (const edge of [vnMidnight(finished.startDate!), vnMidnight(finished.endDate!, 31)]) {
    for (const offset of [-30, 30]) {
      const { a, p } = take(finished.id, true);
      set(a, p, "Target", "Qualified Lead", edge + offset * MIN, false);
      edges.push(p!.id);
    }
  }

  // Tagged in Excel, reached QL, untagged and tagged again a day later (M1).
  const re = take(running.id, true);
  set(re.a, re.p, "Target", "Qualified Lead", at(-30), false);
  const tag = { tagId: running.id, tagName: running.name };
  const ctx = (day: number) => ({ actor: admin, sourceLabel: sourceLabels.manual, at: new Date(at(day)) });
  d.events.push({ ...events.tagRemoved(ctx(-20), { accountId: re.a.id }, tag), id: randomUUID(), createdAt: new Date(at(-20)) });
  d.events.push({ ...events.tagAdded(ctx(-19), { accountId: re.a.id }, tag), id: randomUUID(), createdAt: new Date(at(-19)) });
  retagged.push(re.a.id);

  // Countries as a hand-kept sheet may hold them.
  const odd = d.accounts.filter((a) => a.country === "Australia" && taggedBy(running.id).has(a.id) && !used.has(a.id)).slice(0, 5);
  odd[0]!.country = "  Australia\u00a0";
  odd[1]!.country = LONG_COUNTRY;
  odd[2]!.country = `${LONG_COUNTRY} `;
  odd[3]!.country = "\t";
  // Ends in "à" (bytes C3 A0): a byte-wise trim of NBSP (C2 A0) would cut it.
  odd[4]!.country = " Đà\u2003";
  return { imported, edges, retagged };
}
