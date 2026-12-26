import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_COLUMNS,
  ACCOUNT_SORTS,
  AccountColumns,
  AccountFilter,
  DEFAULT_ACCOUNT_COLUMNS,
  DEFAULT_PROSPECT_COLUMNS,
  MAX_PAGE_SIZE,
  PROSPECT_COLUMNS,
  PROSPECT_SORTS,
  ProspectFilter,
} from "@/domain/filters";
import {
  accountFilterUrl,
  campaignResultsQueryUrl,
  dashboardFilterUrl,
  detailProspectsQueryUrl,
  parseListState,
  prospectFilterUrl,
  serializeListState,
  todoQueryUrl,
  usersQueryUrl,
} from "@/domain/url";

const tag = randomUUID();

describe("AccountFilter / ProspectFilter", () => {
  it("defaults: status desc, page 1, 50 per page; pageSize at most 100", () => {
    expect(AccountFilter.parse({})).toMatchObject({ sort: "status", dir: "desc", page: 1, pageSize: 50, tags: [] });
    expect(ProspectFilter.parse({})).toMatchObject({ sort: "status", dir: "desc" });
    expect(AccountFilter.safeParse({ pageSize: MAX_PAGE_SIZE + 1 }).success).toBe(false);
    expect(ProspectFilter.safeParse({ pageSize: 0 }).success).toBe(false);
  });

  it("has every drill-down predicate of PLAN M4", () => {
    const keys = Object.keys(AccountFilter.shape);
    for (const k of [
      "tags", "country", "region", "industry", "segment", "sizeBand", "status", "outcome", "businessLine", "q",
      "noProspects", "missingIndustry", "dataFlag", "todo", "dormant", "lastTouchBucket", "overdue", "dueToday",
      "followUp", "researchWithinDays", "contacted", "campaignResult", "sort", "dir", "page", "pageSize",
    ])
      expect(keys, k).toContain(k);
    const pkeys = Object.keys(ProspectFilter.shape);
    for (const k of ["tags", "country", "region", "industry", "sizeBand", "status", "outcome", "seniority", "businessLine", "q", "overdue", "dueToday", "followUp", "contacted", "campaignResult"])
      expect(pkeys, k).toContain(k);
    expect(keys).not.toContain("owner");
  });

  it("sort is an allowlist: Tags and list columns are not sortable; unknown columns are rejected", () => {
    expect(ACCOUNT_SORTS).toContain("prospectCount");
    expect(ACCOUNT_SORTS).not.toContain("tags");
    expect(PROSPECT_SORTS).not.toContain("tags");
    expect(AccountFilter.safeParse({ sort: "company; DROP TABLE x" }).success).toBe(false);
    expect(AccountFilter.safeParse({ sort: "tags" }).success).toBe(false);
  });

  it("column allowlists: defaults are known columns; saved choices must be known and unique", () => {
    const ids = new Set(ACCOUNT_COLUMNS.map((c) => c.id));
    for (const c of DEFAULT_ACCOUNT_COLUMNS) expect(ids.has(c)).toBe(true);
    const pids = new Set(PROSPECT_COLUMNS.map((c) => c.id));
    for (const c of DEFAULT_PROSPECT_COLUMNS) expect(pids.has(c)).toBe(true);
    expect(AccountColumns.safeParse(["company", "status"]).success).toBe(true);
    expect(AccountColumns.safeParse(["company", "company"]).success).toBe(false);
    expect(AccountColumns.safeParse(["password"]).success).toBe(false);
  });

  it("rejects unknown keys and values", () => {
    expect(AccountFilter.safeParse({ status: ["Won"] }).success).toBe(false);
    expect(AccountFilter.safeParse({ sizeBand: ["huge"] }).success).toBe(false);
    expect(AccountFilter.safeParse({ tags: ["not-a-uuid"] }).success).toBe(false);
    expect(AccountFilter.safeParse({ researchWithinDays: 0 }).success).toBe(false);
    expect(AccountFilter.safeParse({ noProspects: false }).success).toBe(false);
    expect(AccountFilter.safeParse({ hacker: 1 }).success).toBe(false);
  });
});

describe("URL helpers", () => {
  const full = AccountFilter.parse({
    tags: [tag, "none"],
    country: ["Vietnam", "none", "Korea, Republic of"],
    region: ["SEA"],
    industry: ["Fintech"],
    segment: ["Payments"],
    sizeBand: ["51-200", "none"],
    status: ["Meeting", "Qualified Lead"],
    outcome: ["Open"],
    businessLine: ["GEM"],
    noProspects: true,
    missingIndustry: true,
    dataFlag: "Country suy luận",
    todo: true,
    dormant: true,
    lastTouchBucket: "180+",
    overdue: true,
    dueToday: true,
    followUp: true,
    researchWithinDays: 30,
    contacted: true,
    campaignResult: { tagId: tag, metric: "ql" },
    sort: "prospectCount",
    dir: "asc",
    page: 3,
    pageSize: 100,
  });

  it("account filter round-trips through searchParams and a URL string", () => {
    const sp = accountFilterUrl.serialize(full);
    expect(accountFilterUrl.parse(sp)).toEqual({ success: true, data: full });
    const again = new URLSearchParams(`?${sp.toString()}`);
    expect(accountFilterUrl.parse(again).data).toEqual(full);
    expect(sp.getAll("country")).toEqual(["Vietnam", "none", "Korea, Republic of"]);
    expect(sp.get("cr")).toBe(`${tag}.ql`);
    expect(sp.get("todo")).toBe("1");
  });

  it("defaults serialize to an empty query; equal filters give equal URLs", () => {
    expect(accountFilterUrl.serialize(AccountFilter.parse({})).toString()).toBe("");
    expect(accountFilterUrl.serialize(AccountFilter.parse({ status: ["Meeting"], outcome: ["Open"] })).toString()).toBe(
      accountFilterUrl.serialize(AccountFilter.parse({ outcome: ["Open"], status: ["Meeting"] })).toString(),
    );
  });

  it("the search text never goes into the URL (user decision 26/12): serialize drops q, parse ignores q=", () => {
    for (const codec of [accountFilterUrl, prospectFilterUrl] as const) {
      const sp = codec.serialize({ ...(codec === accountFilterUrl ? AccountFilter : ProspectFilter).parse({ q: "Lan Tran", status: ["Meeting"] }) } as never);
      expect(sp.toString()).toBe("status=Meeting");
      expect((codec.parse(new URLSearchParams("q=Lan+Tran")).data as { q?: string }).q).toBeUndefined();
    }
  });

  it("parses Next.js searchParams objects (string | string[])", () => {
    const r = accountFilterUrl.parse({ country: ["AU", "VN"], status: "Meeting", page: "2", overdue: "1", cr: "running.contacted" });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ country: ["AU", "VN"], status: ["Meeting"], page: 2, overdue: true, campaignResult: { tagId: "running", metric: "contacted" } });
  });

  it("invalid values fail instead of being ignored", () => {
    expect(accountFilterUrl.parse(new URLSearchParams("page=abc")).success).toBe(false);
    expect(accountFilterUrl.parse(new URLSearchParams("overdue=yes")).success).toBe(false);
    expect(accountFilterUrl.parse(new URLSearchParams("cr=nodot")).success).toBe(false);
    expect(accountFilterUrl.parse(new URLSearchParams("sort=password")).success).toBe(false);
  });

  it("prospect filter round-trips", () => {
    const f = ProspectFilter.parse({
      tags: ["none"],
      country: ["Thailand"],
      sizeBand: ["none"],
      seniority: ["C-level / Founder"],
      status: ["Outreach"],
      followUp: true,
      campaignResult: { tagId: "all", metric: "meetings" },
      sort: "fullName",
      dir: "asc",
    });
    expect(prospectFilterUrl.parse(prospectFilterUrl.serialize(f)).data).toEqual(f);
  });

  it("list state carries the mode", () => {
    const st = { mode: "prospects" as const, filter: ProspectFilter.parse({ status: ["Meeting"] }) };
    const sp = serializeListState(st);
    expect(sp.get("mode")).toBe("prospects");
    expect(parseListState(sp)).toEqual({ success: true, data: st });
    expect(parseListState(new URLSearchParams(""))).toEqual({ success: true, data: { mode: "accounts", filter: AccountFilter.parse({}) } });
    expect(serializeListState({ mode: "accounts", filter: AccountFilter.parse({}) }).toString()).toBe("");
  });

  it("other tables round-trip", () => {
    const cases = [
      [dashboardFilterUrl, { campaign: tag, tags: [tag], country: ["none"], region: [], industry: [], businessLine: ["ESG"] }],
      [todoQueryUrl, { kind: "prospect", sort: "lastTouch", dir: "desc" }],
      [campaignResultsQueryUrl, { dim: "country", count: "prospect", sort: "qlRate", dir: "asc" }],
      [detailProspectsQueryUrl, { status: ["Meeting"], sort: "name", dir: "asc" }],
      [usersQueryUrl, { role: ["viewer"], status: ["pending", "disabled"], sort: "name", dir: "asc" }],
    ] as const;
    for (const [codec, value] of cases) {
      const c = codec as { parse: (sp: URLSearchParams) => { data?: unknown }; serialize: (v: never) => URLSearchParams };
      expect(c.parse(c.serialize(value as never)).data).toEqual(value);
    }
    expect(dashboardFilterUrl.parse(new URLSearchParams("")).data).toMatchObject({ campaign: "running" });
  });
});

describe("NUL in text (review G-R, H1)", () => {
  it("is rejected in every free-text field of both modes", () => {
    expect(AccountFilter.safeParse({ q: "a\u0000b" }).success).toBe(false);
    expect(ProspectFilter.safeParse({ q: "a\u0000b" }).success).toBe(false);
    for (const key of ["country", "region", "industry", "segment", "dataFlag"]) {
      expect(accountFilterUrl.parse(new URLSearchParams([[key, "a\u0000b"]])).success, key).toBe(false);
      expect(accountFilterUrl.parse(new URLSearchParams([[key, "a\u0000"]])).success, key).toBe(false);
    }
    for (const key of ["country", "region", "industry", "seniority"]) {
      expect(prospectFilterUrl.parse(new URLSearchParams([[key, "a\u0000b"]])).success, key).toBe(false);
    }
  });
});
