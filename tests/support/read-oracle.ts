// Independent oracle for the read queries (review G-R, M3). It recomputes the
// numbers of SPEC §3.2-0 / §3.2f from the in-memory dataset. It shares nothing
// with src/server/queries, and does its own time-zone arithmetic (Vietnam is
// UTC+7 all year), so a wrong rule or a wrong day boundary in SQL shows up here.
import type { SyntheticDataset } from "../../scripts/lib/synthetic/dataset";

const HOUR = 3_600_000;
const RANK: Record<string, number> = { Target: 0, Outreach: 1, Meeting: 2, "Qualified Lead": 3 };
export type Mode = "account" | "prospect";
export type Counts = { inCampaign: number; contacted: number; meetings: number; ql: number };
type Result = { contacted: boolean; meetings: boolean; ql: boolean };
type Reach = { at: number; baseline: boolean; counted: boolean };

/** 00:00 in Vietnam on `iso` + `days`, as epoch ms. */
export function vnMidnight(iso: string, days = 0): number {
  return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + days) - 7 * HOUR;
}
/** `YYYY-MM` in Vietnam of an instant. */
export const vnMonth = (at: number) => new Date(at + 7 * HOUR).toISOString().slice(0, 7);

/** What a country counts as: surrounding blanks dropped, very long values cut, empty = `none`. */
export const countryKey = (c: string | null) => Array.from((c ?? "").trim()).slice(0, 100).join("").trim() || "none";

export function oracle(d: SyntheticDataset) {
  const accounts = new Map(d.accounts.map((a) => [a.id, a]));
  const people = Map.groupBy(d.prospects, (p) => p.accountId);
  const statusEvents = Map.groupBy(
    d.events.filter((e) => e.type === "created" || e.type === "status_changed"),
    (e) => e.prospectId ?? e.accountId,
  );
  const tagEvents = Map.groupBy(
    d.events.filter((e) => e.type === "tag_added" || e.type === "tag_removed"),
    (e) => `${e.accountId}|${e.prospectId ?? ""}|${(e.payload as { tagId: string }).tagId}`,
  );
  const reachCache = new Map<string, Reach | null>();

  /** The first event that puts a record at rank >= k; migration = had it before; import = reached, but not counted. */
  function reach(member: string, k: number): Reach | null {
    const key = `${member}|${k}`;
    if (!reachCache.has(key)) {
      const hits = (statusEvents.get(member) ?? [])
        .filter((e) => RANK[(e.payload as { to?: string; status?: string }).to ?? (e.payload as { status: string }).status]! >= k)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || Number(y.actor === "migration") - Number(x.actor === "migration"));
      const h = hits[0];
      const baseline = h?.actor === "migration";
      reachCache.set(key, h ? { at: h.createdAt.getTime(), baseline, counted: !baseline && !h.importBatchId } : null);
    }
    return reachCache.get(key)!;
  }

  /** When a current link entered the campaign: its first tag event if that is an "added", else the start date (tagged in Excel). */
  function linkEntry(accountId: string, via: string | null, tagId: string, start: number): number {
    const evs = [...(tagEvents.get(`${accountId}|${via ?? ""}|${tagId}`) ?? [])].sort(
      (x, y) => x.createdAt.getTime() - y.createdAt.getTime() || Number(y.type === "tag_removed") - Number(x.type === "tag_removed"),
    );
    return evs[0]?.type === "tag_added" ? evs[0].createdAt.getTime() : start;
  }

  /** Every record in campaign `tagId`, with what it did inside the window. */
  function campaign(mode: Mode, tagId: string): Map<string, Result> {
    const tag = d.tags.find((t) => t.id === tagId)!;
    const onAccount = new Set(d.accountTags.filter((x) => x.tagId === tagId).map((x) => x.accountId));
    const onProspect = new Set(d.prospectTags.filter((x) => x.tagId === tagId).map((x) => x.prospectId));
    const out = new Map<string, Result>();
    const records =
      mode === "account"
        ? d.accounts.map((a) => ({ id: a.id, accountId: a.id, status: a.status as string, vias: (people.get(a.id) ?? []).map((p) => p.id), members: [a.id, ...(people.get(a.id) ?? []).map((p) => p.id)] }))
        : d.prospects.map((p) => ({ id: p.id, accountId: p.accountId, status: p.status as string, vias: [p.id], members: [p.id] }));
    for (const r of records) {
      const links: (string | null)[] = [...(onAccount.has(r.accountId) ? [null] : []), ...r.vias.filter((v) => onProspect.has(v))];
      if (!links.length) continue;
      if (!tag.startDate) {
        const k = RANK[r.status]!;
        out.set(r.id, { contacted: k >= 1, meetings: k >= 2, ql: k >= 3 });
        continue;
      }
      const start = vnMidnight(tag.startDate);
      const from = Math.max(start, Math.min(...links.map((v) => linkEntry(r.accountId, v, tagId, start))));
      const end = Math.min(tag.endDate ? vnMidnight(tag.endDate, 31) : Infinity, vnMidnight(d.today, 1));
      const inside = (k: number) => r.members.some((m) => {
        const x = reach(m, k);
        return !!x && x.counted && x.at >= from && x.at < end;
      });
      const contacted = from < end && r.members.some((m) => {
        const x = reach(m, 1);
        return !!x && (x.baseline || x.at < end);
      });
      out.set(r.id, { contacted, meetings: inside(2), ql: inside(3) });
    }
    return out;
  }

  const accountOf = (mode: Mode, id: string) => (mode === "account" ? accounts.get(id)! : accounts.get(d.prospects.find((p) => p.id === id)!.accountId)!);
  const memo = new Map<string, Map<string, Result>>();
  const campaignOf = (mode: Mode, tagId: string) => {
    const key = `${mode}|${tagId}`;
    if (!memo.has(key)) memo.set(key, campaign(mode, tagId));
    return memo.get(key)!;
  };

  /** Distinct counts over several campaigns, for the accounts that `keep` accepts, optionally split by country. */
  function counts(mode: Mode, tagIds: string[], keep: (a: SyntheticDataset["accounts"][number]) => boolean = () => true) {
    const sets = new Map<string, Record<keyof Counts, Set<string>>>();
    const group = (k: string) => sets.get(k) ?? sets.set(k, { inCampaign: new Set(), contacted: new Set(), meetings: new Set(), ql: new Set() }).get(k)!;
    group("*");
    for (const t of tagIds) {
      for (const [id, r] of campaignOf(mode, t)) {
        const a = accountOf(mode, id);
        if (!keep(a)) continue;
        for (const g of [group("*"), group(countryKey(a.country))]) {
          g.inCampaign.add(id);
          if (r.contacted) g.contacted.add(id);
          if (r.meetings) g.meetings.add(id);
          if (r.ql) g.ql.add(id);
        }
      }
    }
    const size = (g: Record<keyof Counts, Set<string>>): Counts => ({ inCampaign: g.inCampaign.size, contacted: g.contacted.size, meetings: g.meetings.size, ql: g.ql.size });
    const all = size(sets.get("*")!);
    sets.delete("*");
    return { all, byCountry: Object.fromEntries([...sets].map(([k, g]) => [k, size(g)])) };
  }

  const runningTags = d.tags.filter((t) => t.startDate && t.startDate <= d.today && (!t.endDate || t.endDate >= d.today)).map((t) => t.id);

  /** Prospects whose first counted reach of rank k falls in a Vietnam month. */
  const firstReachIn = (k: number, month: string) =>
    d.prospects.filter((p) => {
      const r = reach(p.id, k);
      return !!r && r.counted && vnMonth(r.at) === month;
    });

  /** Accounts whose own first QL falls in the month while no prospect of theirs had reached QL by its end. */
  const unlinkedIn = (month: string) =>
    d.accounts.filter((a) => {
      const r = reach(a.id, 3);
      if (!r || !r.counted || vnMonth(r.at) !== month) return false;
      return !(people.get(a.id) ?? []).some((p) => {
        const x = reach(p.id, 3);
        return !!x && vnMonth(x.at) <= month;
      });
    });

  return { counts, runningTags, firstReachIn, unlinkedIn };
}
