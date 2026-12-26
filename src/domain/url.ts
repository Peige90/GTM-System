// searchParams <-> filter objects (SPEC §3.3: mode, filter and sort live in the
// URL so bookmarks and reloads keep them). Lists are repeated keys
// (`country=AU&country=VN`), flags are `1`, campaignResult is
// `cr=<tagId>.<metric>`. Serialization omits defaults and uses a fixed key order,
// so parse(serialize(f)) equals f and equal filters give equal URLs. Works in the
// browser and on the server (URLSearchParams only).
// The free-text search `q` is NOT in the URL (user decision 26/12): request URLs
// land in the Vercel logs, and a search is often a person's name. The list keeps
// it in client state and runs it through a Server Action (POST body); a `q=` in
// an old link is ignored.
import type { z } from "zod";
import {
  AccountFilter,
  CampaignResultsQuery,
  DashboardFilter,
  DetailProspectsQuery,
  ProspectFilter,
  TodoQuery,
  UsersQuery,
} from "./filters";
import { LIST_MODES, type ListMode } from "./vocab";

/** What Next.js passes as `searchParams`, or a URLSearchParams. */
export type SearchParamsLike = URLSearchParams | Record<string, string | string[] | undefined>;

type Kind = "list" | "string" | "int" | "flag" | "campaignResult";
type Spec = Record<string, Kind>;

function getAll(sp: SearchParamsLike, key: string): string[] {
  if (sp instanceof URLSearchParams) return sp.getAll(key);
  const v = sp[key];
  return v === undefined ? [] : Array.isArray(v) ? v : [v];
}

function decode(sp: SearchParamsLike, spec: Spec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(spec)) {
    const all = getAll(sp, kind === "campaignResult" ? "cr" : key);
    if (all.length === 0) continue;
    const one = all[all.length - 1]!;
    switch (kind) {
      case "list":
        out[key] = all;
        break;
      case "string":
        out[key] = one;
        break;
      case "int":
        out[key] = /^-?\d{1,9}$/.test(one) ? Number(one) : one;
        break;
      case "flag":
        out[key] = one === "1" ? true : one;
        break;
      case "campaignResult": {
        const i = one.lastIndexOf(".");
        out[key] = i > 0 ? { tagId: one.slice(0, i), metric: one.slice(i + 1) } : one;
        break;
      }
    }
  }
  return out;
}

function encode(value: Record<string, unknown>, defaults: Record<string, unknown>, spec: Spec): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [key, kind] of Object.entries(spec)) {
    const v = value[key];
    if (v === undefined || v === null) continue;
    if (JSON.stringify(v) === JSON.stringify(defaults[key])) continue;
    switch (kind) {
      case "list":
        for (const x of v as string[]) sp.append(key, x);
        break;
      case "flag":
        if (v === true) sp.set(key, "1");
        break;
      case "campaignResult": {
        const cr = v as { tagId: string; metric: string };
        sp.set("cr", `${cr.tagId}.${cr.metric}`);
        break;
      }
      default:
        sp.set(key, String(v));
    }
  }
  return sp;
}

export type UrlCodec<S extends z.ZodType> = {
  parse(sp: SearchParamsLike): z.ZodSafeParseResult<z.output<S>>;
  serialize(value: z.output<S>): URLSearchParams;
};

function codec<S extends z.ZodType>(schema: S, spec: Spec): UrlCodec<S> {
  const defaults = schema.parse({}) as Record<string, unknown>;
  return {
    parse: (sp) => schema.safeParse(decode(sp, spec)),
    serialize: (value) => encode(value as Record<string, unknown>, defaults, spec),
  };
}

const pageSpec = { sort: "string", dir: "string", page: "int", pageSize: "int" } as const satisfies Spec;

export const accountFilterUrl = codec(AccountFilter, {
  tags: "list",
  country: "list",
  region: "list",
  industry: "list",
  segment: "list",
  sizeBand: "list",
  status: "list",
  outcome: "list",
  businessLine: "list",
  noProspects: "flag",
  missingIndustry: "flag",
  dataFlag: "string",
  todo: "flag",
  dormant: "flag",
  lastTouchBucket: "string",
  overdue: "flag",
  dueToday: "flag",
  followUp: "flag",
  researchWithinDays: "int",
  contacted: "flag",
  campaignResult: "campaignResult",
  ...pageSpec,
});

export const prospectFilterUrl = codec(ProspectFilter, {
  tags: "list",
  country: "list",
  region: "list",
  industry: "list",
  sizeBand: "list",
  businessLine: "list",
  status: "list",
  outcome: "list",
  seniority: "list",
  todo: "flag",
  overdue: "flag",
  dueToday: "flag",
  followUp: "flag",
  contacted: "flag",
  campaignResult: "campaignResult",
  ...pageSpec,
});

export const dashboardFilterUrl = codec(DashboardFilter, {
  campaign: "string",
  tags: "list",
  country: "list",
  region: "list",
  industry: "list",
  businessLine: "list",
});

export const todoQueryUrl = codec(TodoQuery, { kind: "string", sort: "string", dir: "string" });
export const campaignResultsQueryUrl = codec(CampaignResultsQuery, { dim: "string", count: "string", sort: "string", dir: "string" });
export const detailProspectsQueryUrl = codec(DetailProspectsQuery, { status: "list", sort: "string", dir: "string" });
export const usersQueryUrl = codec(UsersQuery, { role: "list", status: "list", sort: "string", dir: "string" });

/** /accounts?mode=prospects&… : the list page's mode plus the filter of that mode. Mode defaults to accounts. */
export type ListState = { mode: "accounts"; filter: AccountFilter } | { mode: "prospects"; filter: ProspectFilter };

export function parseListState(sp: SearchParamsLike): { success: true; data: ListState } | { success: false; error: z.ZodError } {
  const raw = getAll(sp, "mode").at(-1) ?? "accounts";
  const mode = (LIST_MODES as readonly string[]).includes(raw) ? (raw as ListMode) : "accounts";
  if (mode === "prospects") {
    const r = prospectFilterUrl.parse(sp);
    return r.success ? { success: true, data: { mode, filter: r.data } } : { success: false, error: r.error };
  }
  const r = accountFilterUrl.parse(sp);
  return r.success ? { success: true, data: { mode, filter: r.data } } : { success: false, error: r.error };
}

export function serializeListState(state: ListState): URLSearchParams {
  const sp = state.mode === "prospects" ? prospectFilterUrl.serialize(state.filter) : accountFilterUrl.serialize(state.filter);
  if (state.mode === "prospects") {
    const out = new URLSearchParams([["mode", "prospects"]]);
    for (const [k, v] of sp) out.append(k, v);
    return out;
  }
  return sp;
}
