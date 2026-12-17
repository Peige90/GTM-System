// Synthetic GTM dataset at the real size (PLAN §1 aggregates only: 3,407
// accounts, 1,338 prospects, 368 deals of which 51 without Deal ID, 32 pending
// reviews, 16 tags in 41 combinations, 199 History lines on 129 accounts + 4
// prospects, 1 merge-log row, 0 aliases), plus post-migration activity for the
// read lane (dated campaigns, status history, research, notes, next actions).
// Every other proportion is invented. Never reads real data. Names are
// obviously synthetic; every character is Unicode <= 13.0.
// Timeline rows are built only with the shared constructors (src/domain/timeline.ts).
// Keys are an approximation of PY account_key/prospect_key (the exact port is G1).
import { addDays, DEFAULT_TIMEZONE, startOfDay, type IsoDate } from "../../../src/domain/time";
import { researchContentHash, composeResearchBody } from "../../../src/domain/research";
import { rollup } from "../../../src/domain/rollup";
import { actors, events, sourceLabels, type EventContext, type TimelineEventInput } from "../../../src/domain/timeline";
import { DATA_FLAG_CONFLICT, STATUS_RANK, type Outcome, type Status } from "../../../src/domain/vocab";
import { createRng, type Rng } from "./random";

export const PLAN_COUNTS = {
  accounts: 3407,
  prospects: 1338,
  deals: 368,
  dealsWithoutId: 51,
  pendingReviews: 32,
  tags: 16,
  tagCombos: 41,
  historyLines: 199,
  historyAccounts: 129,
  historyProspects: 4,
  mergeLogRows: 1,
} as const;

export type SyntheticAccount = {
  id: string;
  accountKey: string;
  company: string;
  segment: string | null;
  website: string | null;
  linkedinCompany: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  industry: string | null;
  subSegment: string | null;
  sizeBand: string | null;
  employeesRaw: string | null;
  revenueRaw: string | null;
  accountType: string;
  businessLine: string;
  ownStatus: Status;
  status: Status;
  outcome: Outcome;
  priorityTier: string | null;
  fitScore: string | null;
  ownerPic: string | null;
  channelLeadSource: string | null;
  firstTouch: IsoDate | null;
  ownLastTouch: IsoDate | null;
  lastTouch: IsoDate | null;
  nextAction: string | null;
  nextActionDue: IsoDate | null;
  whyNowSignal: string | null;
  outreachAngle: string | null;
  directoryProfile: string | null;
  notes: string | null;
  sources: string[];
  dataFlags: string[];
  lockedFields: string[];
  seq: number;
};

export type SyntheticProspect = {
  id: string;
  prospectKey: string;
  accountId: string;
  fullName: string;
  title: string | null;
  seniority: string | null;
  buyingRole: string | null;
  email: string | null;
  phone: string | null;
  linkedin: string | null;
  status: Status;
  outcome: Outcome;
  meetingDate: IsoDate | null;
  lastTouch: IsoDate | null;
  channel: string | null;
  ownerPic: string | null;
  nextAction: string | null;
  nextActionDue: IsoDate | null;
  notes: string | null;
  sources: string[];
  dataFlags: string[];
  lockedFields: string[];
  seq: number;
};

export type SyntheticDeal = {
  id: string;
  dealId: string | null;
  accountId: string;
  dealName: string;
  stageHubspot: string;
  outcome: string;
  amountUsd: string | null;
  projectType: string | null;
  service: string | null;
  industryHubspot: string | null;
  market: string | null;
  leadSource: string | null;
  createDate: IsoDate;
  closeDate: IsoDate | null;
  lostReasonCategory: string | null;
  lostReasonDetail: string | null;
  owner: string | null;
  contactEmail: string | null;
  source: string;
  seq: number;
};

export type SyntheticTag = { id: string; name: string; startDate: IsoDate | null; endDate: IsoDate | null };
export type SyntheticReview = {
  id: string;
  kind: "account" | "prospect";
  reason: string;
  detectedAt: Date;
  aAccountId: string | null;
  bAccountId: string | null;
  aProspectId: string | null;
  bProspectId: string | null;
  aKey: string;
  bKey: string;
  aLabel: string;
  bLabel: string;
};
export type SyntheticBatch = {
  id: string;
  runAt: Date;
  fileName: string;
  llmSource: string;
  rowsRead: number;
  accountsNew: number;
  accountsMatched: number;
  prospectsNew: number;
  prospectsMatched: number;
  reviewPairs: number;
  rowsSkipped: number;
  note: string;
  status: "committed";
  sourceLabel: string;
  createdAt: Date;
};
export type SyntheticSource = {
  id: string;
  kind: "source" | "excluded";
  name: string;
  type: string | null;
  rowsUsed: string | null;
  trust: string | null;
  link: string | null;
  note: string | null;
  reason: string | null;
  seq: number;
};
export type SyntheticEvent = TimelineEventInput & { id: string; createdAt: Date; supersededBy?: string | null; deletedAt?: Date | null };
export type SyntheticResearchSource = { eventId: string; sourceLabel: string; importBatchId: string | null; observedAt: Date };

export type SyntheticDataset = {
  today: IsoDate;
  migratedAt: Date;
  adminUserId: string;
  accounts: SyntheticAccount[];
  prospects: SyntheticProspect[];
  deals: SyntheticDeal[];
  tags: SyntheticTag[];
  /** `migration`: the tag came from the workbook's Campaign / List; `activity`: tagged later (has a tag_added event). */
  accountTags: { accountId: string; tagId: string; origin: "migration" | "activity" }[];
  prospectTags: { prospectId: string; tagId: string }[];
  reviews: SyntheticReview[];
  batches: SyntheticBatch[];
  sources: SyntheticSource[];
  events: SyntheticEvent[];
  researchSources: SyntheticResearchSource[];
};

// ---- vocabulary (synthetic) ----

const COUNTRIES: readonly (readonly [{ name: string; cc: string; region: string; tld: string; cities: string[]; culture: Culture }, number])[] = [
  [{ name: "Australia", cc: "au", region: "ANZ", tld: "com.au", cities: ["Sydney", "Melbourne", "Brisbane", "Perth"], culture: "en" }, 30],
  [{ name: "Vietnam", cc: "vn", region: "SEA", tld: "vn", cities: ["Ha Noi", "Ho Chi Minh City", "Da Nang"], culture: "vi" }, 12],
  [{ name: "Singapore", cc: "sg", region: "SEA", tld: "com.sg", cities: ["Singapore"], culture: "en" }, 12],
  [{ name: "Thailand", cc: "th", region: "SEA", tld: "co.th", cities: ["Bangkok", "Chiang Mai"], culture: "th" }, 8],
  [{ name: "Japan", cc: "jp", region: "North Asia", tld: "co.jp", cities: ["Tokyo", "Osaka"], culture: "ja" }, 7],
  [{ name: "China", cc: "cn", region: "North Asia", tld: "cn", cities: ["Shanghai", "Shenzhen"], culture: "zh" }, 5],
  [{ name: "New Zealand", cc: "nz", region: "ANZ", tld: "co.nz", cities: ["Auckland", "Wellington"], culture: "en" }, 6],
  [{ name: "United States", cc: "us", region: "Americas", tld: "com", cities: ["Austin", "Denver"], culture: "en" }, 8],
  [{ name: "United Kingdom", cc: "gb", region: "Europe", tld: "co.uk", cities: ["London", "Leeds"], culture: "en" }, 6],
  [{ name: "Malaysia", cc: "my", region: "SEA", tld: "com.my", cities: ["Kuala Lumpur"], culture: "en" }, 4],
];
type Culture = "en" | "vi" | "th" | "ja" | "zh";

const SYLLABLES = ["ka", "zo", "vy", "lo", "ren", "ta", "mi", "qu", "sa", "do", "xen", "pi", "ru", "ne", "bo", "fa"];
const EN_SUFFIX = ["Pty Ltd", "Ltd", "Limited", "Inc.", "LLC", "Sdn Bhd", "Pte. Ltd."];
const VI_WORDS = ["Thử Nghiệm", "Mẫu Thử", "Giả Lập", "Kiểm Thử"];
const INDUSTRIES = [
  "Fintech",
  "Banking & Financial Services",
  "Insurance",
  "Healthcare",
  "Retail & E-commerce",
  "Logistics",
  "Education",
  "Software & SaaS",
  "Telecommunications",
  "Energy & Utilities",
  "Manufacturing",
  "Government",
];
const TITLES: readonly (readonly [string, string])[] = [
  ["Chief Technology Officer", "C-level / Founder"],
  ["Co-founder", "C-level / Founder"],
  ["VP Engineering", "VP / Director / Head"],
  ["Head of Digital", "VP / Director / Head"],
  ["Engineering Manager", "Manager / Lead"],
  ["Product Lead", "Manager / Lead"],
  ["Software Engineer", "Individual contributor"],
];
const FREE_MAIL = ["gmail.com", "outlook.com", "yahoo.com"];
const TAG_NAMES = [
  "Synthetic APAC Fintech",
  "Synthetic AU Banking",
  "Synthetic SG SaaS",
  "Synthetic VN Retail",
  "Synthetic TH Logistics",
  "Synthetic JP Manufacturing",
  "Synthetic NZ Health",
  "Synthetic Directory List A",
  "Synthetic Directory List B",
  "Synthetic Event Leads",
  "Synthetic Partner Intro",
  "Synthetic ESG Pilot",
  "Synthetic Q3 Outreach",
  "Synthetic Q4 Outreach",
  "Synthetic Webinar",
  "Synthetic Referral",
];

const syll = (rng: Rng, n: number) => Array.from({ length: n }, () => rng.pick(SYLLABLES)).join("");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pad = (n: number, w = 4) => String(n).padStart(w, "0");

function companyName(rng: Rng, culture: Culture, i: number): string {
  const word = cap(syll(rng, 2));
  switch (culture) {
    case "vi":
      return `Công ty TNHH ${rng.pick(VI_WORDS)} ${word} ${pad(i)}`;
    case "th":
      return `บริษัท ทดสอบ ${word} ${pad(i)} จำกัด`;
    case "ja":
      return `テスト${word}株式会社 ${pad(i)}`;
    case "zh":
      return `测试${word}科技有限公司 ${pad(i)}`;
    default:
      return `${word} Testworks ${pad(i)} ${rng.pick(EN_SUFFIX)}`;
  }
}

/** Rough stand-in for PY name_norm (PY 228) + country code; the exact port is G1. */
function nameKey(company: string, cc: string | null): string {
  const base = company
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\b(pty|ltd|limited|inc|llc|sdn|bhd|pte|tnhh|cong ty)\b/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
  return `${base}|${cc ?? ""}`;
}

function statusOutcome(rng: Rng, status: Status): Outcome {
  if (status === "Target") return rng.chance(0.97) ? "Not started" : "Disqualified";
  return rng.weighted<Outcome>([
    ["Open", 70],
    ["On hold", 8],
    ["Won", 7],
    ["Lost", 10],
    ["Disqualified", 5],
  ]);
}

export type DatasetOptions = { seed?: number; today: IsoDate; timeZone?: string };

export function generateDataset(opts: DatasetOptions): SyntheticDataset {
  const rng = createRng(opts.seed ?? 20261217);
  const tz = opts.timeZone ?? DEFAULT_TIMEZONE;
  const today = opts.today;
  const at = (date: IsoDate, hour = 9) => new Date(startOfDay(date, tz).getTime() + hour * 3_600_000);
  const migrationDate = addDays(today, -150);
  const migratedAt = at(migrationDate, 3);
  const adminUserId = rng.uuid();
  const admin = actors.user(adminUserId);
  const migrationCtx: EventContext = { actor: actors.migration, sourceLabel: sourceLabels.migration, at: migratedAt };
  const manual = (date: IsoDate, hour = 10): EventContext => ({ actor: admin, sourceLabel: sourceLabels.manual, at: at(date, hour) });
  const evs: SyntheticEvent[] = [];
  const push = (e: TimelineEventInput, extra: Partial<SyntheticEvent> = {}) => {
    const row = { ...e, id: rng.uuid(), createdAt: e.createdAt!, ...extra } as SyntheticEvent;
    evs.push(row);
    return row;
  };
  const pastDate = (minDaysAgo: number, maxDaysAgo: number) => addDays(today, -rng.int(minDaysAgo, maxDaysAgo));

  // ---- accounts ----
  const accounts: SyntheticAccount[] = [];
  const usedKeys = new Set<string>();
  for (let i = 1; i <= PLAN_COUNTS.accounts; i++) {
    const c = rng.weighted(COUNTRIES);
    const countryKnown = rng.chance(0.93);
    const company = companyName(rng, c.culture, i);
    const hasWebsite = rng.chance(0.72);
    const slug = `${syll(rng, 3)}-synthetic-${pad(i)}`;
    const website = hasWebsite ? `${slug}.${c.tld}` : null;
    let accountKey = website ?? nameKey(company, countryKnown ? c.cc : null);
    while (usedKeys.has(accountKey)) accountKey = `${accountKey}-${i}`;
    usedKeys.add(accountKey);
    const ownStatus = rng.weighted<Status>([
      ["Target", 62],
      ["Outreach", 24],
      ["Meeting", 9],
      ["Qualified Lead", 5],
    ]);
    const industry = rng.chance(0.84) ? rng.pick(INDUSTRIES) : null;
    const contacted = STATUS_RANK[ownStatus] >= STATUS_RANK.Outreach;
    const ownLastTouch = contacted ? (rng.chance(0.85) ? pastDate(5, 420) : null) : rng.chance(0.05) ? pastDate(30, 400) : null;
    const flags: string[] = [];
    if (!countryKnown || rng.chance(0.03)) flags.push("Country suy luận");
    const businessLine = rng.chance(0.9) ? "GEM" : "ESG";
    accounts.push({
      id: rng.uuid(),
      accountKey,
      company,
      segment: industry ? `${industry} · ${c.region}` : null,
      website,
      linkedinCompany: rng.chance(0.4) ? `https://www.linkedin.com/company/${slug}` : null,
      country: countryKnown ? c.name : null,
      region: countryKnown ? c.region : null,
      city: rng.chance(0.6) ? rng.pick(c.cities) : null,
      industry,
      subSegment: industry && rng.chance(0.5) ? `${industry} / synthetic niche ${rng.int(1, 9)}` : null,
      sizeBand: rng.chance(0.2) ? rng.pick(["1-10", "11-50", "51-200", "201-500", "501-1000", "1000+"]) : null,
      employeesRaw: rng.chance(0.15) ? String(rng.int(5, 5000)) : null,
      revenueRaw: rng.chance(0.08) ? `${rng.int(1, 90)}M USD` : null,
      accountType: rng.weighted([
        ["Direct client", 85],
        ["Partner (Consultancy/SI)", 8],
        ["Partner", 5],
        ["Advisor", 2],
      ]),
      businessLine,
      ownStatus,
      status: ownStatus,
      outcome: statusOutcome(rng, ownStatus),
      priorityTier: rng.chance(0.2) ? rng.pick(["P1", "P2", "P3"]) : null,
      fitScore: rng.chance(0.3) ? String(rng.int(1, 5)) : null,
      ownerPic: rng.chance(0.3) ? rng.pick(["Synthetic Owner A", "Synthetic Owner B"]) : null,
      channelLeadSource: rng.chance(0.3) ? rng.pick(["LinkedIn", "Referral", "Directory", "Event"]) : null,
      firstTouch: ownLastTouch && rng.chance(0.6) ? addDays(ownLastTouch, -rng.int(0, 200)) : null,
      ownLastTouch,
      lastTouch: ownLastTouch,
      nextAction: null,
      nextActionDue: null,
      whyNowSignal: rng.chance(0.25) ? `Synthetic signal: ${rng.pick(["new funding round", "hiring engineers", "core system migration", "regional expansion"])}` : null,
      outreachAngle: rng.chance(0.2) ? `Synthetic angle: ${rng.pick(["offshore team", "legacy modernisation", "data platform"])}` : null,
      directoryProfile: rng.chance(0.1) ? `https://directory.example/synthetic/${pad(i)}` : null,
      notes: rng.chance(0.15) ? `[Synthetic seed] note ${pad(i)}` : null,
      sources: ["Synthetic seed (PLAN §1 sizes)"],
      dataFlags: flags,
      lockedFields: [],
      seq: 0,
    });
  }

  // ---- prospects: about a quarter of the accounts have 1–4 people ----
  const prospects: SyntheticProspect[] = [];
  const withPeople = rng.shuffle(accounts).slice(0, 950);
  let pi = 0;
  const usedPKeys = new Set<string>();
  while (prospects.length < PLAN_COUNTS.prospects) {
    const acc = withPeople[pi % withPeople.length]!;
    pi++;
    const n = prospects.length + 1;
    const culture = COUNTRIES.find(([c]) => c.name === acc.country)?.[0].culture ?? "en";
    const fullName =
      culture === "vi"
        ? `Nguyễn Thử Nghiệm ${pad(n)}`
        : culture === "th"
          ? `ทดสอบ สมมุติ ${pad(n)}`
          : culture === "ja"
            ? `テスト 太郎 ${pad(n)}`
            : culture === "zh"
              ? `测试 用户 ${pad(n)}`
              : `Test Person ${pad(n)}`;
    const [title, seniority] = rng.pick(TITLES);
    const li = rng.chance(0.7) ? `synthetic-person-${pad(n)}` : null;
    const email = rng.chance(0.6)
      ? rng.chance(0.2)
        ? `synthetic.person.${pad(n)}@${rng.pick(FREE_MAIL)}`
        : `person${pad(n)}@${acc.website ?? `synthetic-${pad(n)}.example`}`
      : null;
    let prospectKey = li ? `li:${li}` : email ?? `test person ${pad(n)}@${acc.accountKey}`;
    while (usedPKeys.has(prospectKey)) prospectKey = `${prospectKey}-${n}`;
    usedPKeys.add(prospectKey);
    const status = rng.weighted<Status>([
      ["Target", 45],
      ["Outreach", 35],
      ["Meeting", 13],
      ["Qualified Lead", 7],
    ]);
    const contacted = status !== "Target";
    prospects.push({
      id: rng.uuid(),
      prospectKey,
      accountId: acc.id,
      fullName,
      title,
      seniority,
      buyingRole: rng.chance(0.2) ? rng.pick(["Decision maker", "Champion", "Influencer"]) : null,
      email,
      phone: rng.chance(0.1) ? `+61 400 000 ${pad(n % 1000, 3)}` : null,
      linkedin: li ? `https://www.linkedin.com/in/${li}` : null,
      status,
      outcome: statusOutcome(rng, status),
      meetingDate: STATUS_RANK[status] >= STATUS_RANK.Meeting && rng.chance(0.5) ? pastDate(160, 500) : null,
      lastTouch: contacted && rng.chance(0.9) ? pastDate(5, 420) : null,
      channel: contacted ? rng.pick(["LinkedIn", "Email", "Call"]) : null,
      ownerPic: rng.chance(0.3) ? "Synthetic Owner A" : null,
      nextAction: null,
      nextActionDue: null,
      notes: rng.chance(0.1) ? `[Synthetic seed] prospect note ${pad(n)}` : null,
      sources: ["Synthetic seed (PLAN §1 sizes)"],
      dataFlags: [],
      lockedFields: [],
      seq: 0,
    });
  }

  // ---- tags: 16 legacy tags in exactly 41 distinct combinations; 4 get campaign dates ----
  const tags: SyntheticTag[] = TAG_NAMES.map((name) => ({ id: rng.uuid(), name, startDate: null, endDate: null }));
  const dated: [number, number, number][] = [
    [0, -40, 20], // running
    [12, -120, -60], // finished
    [13, 10, 70], // upcoming
    [14, -70, -20], // finished, still in the 30-day grace window
  ];
  for (const [ti, s, e] of dated) {
    tags[ti]!.startDate = addDays(today, s);
    tags[ti]!.endDate = addDays(today, e);
  }
  const combos: string[][] = TAG_NAMES.map((_, i) => [tags[i]!.id]);
  const comboKeys = new Set(combos.map((c) => c.join(",")));
  while (combos.length < PLAN_COUNTS.tagCombos) {
    const size = rng.int(2, 3);
    const pick = rng.shuffle(tags).slice(0, size).map((t) => t.id).sort();
    if (!comboKeys.has(pick.join(","))) {
      comboKeys.add(pick.join(","));
      combos.push(pick);
    }
  }
  const accountTags: SyntheticDataset["accountTags"] = [];
  const tagged = rng.shuffle(accounts).slice(0, 1400);
  tagged.forEach((a, i) => {
    const combo = i < combos.length ? combos[i]! : rng.pick(combos);
    for (const tagId of combo) accountTags.push({ accountId: a.id, tagId, origin: "migration" });
  });
  const prospectTags: { prospectId: string; tagId: string }[] = [];

  // ---- migration events: created (baseline status) for every record ----
  for (const a of accounts) push(events.created(migrationCtx, { accountId: a.id }, { status: a.ownStatus }));
  for (const p of prospects) push(events.created(migrationCtx, { accountId: p.accountId, prospectId: p.id }, { status: p.status }));

  // ---- 199 History lines -> field_conflict (129 accounts, 4 prospects) ----
  const histAccounts = rng.shuffle(accounts).slice(0, PLAN_COUNTS.historyAccounts);
  const histProspects = rng.shuffle(prospects).slice(0, PLAN_COUNTS.historyProspects);
  const prospectLines = [2, 2, 2, 3];
  const accountLines = PLAN_COUNTS.historyLines - prospectLines.reduce((s, x) => s + x, 0);
  const histFields = ["Country", "Industry", "Size band", "Website", "Employees (raw)"];
  histAccounts.forEach((a, i) => {
    const lines = i < accountLines - PLAN_COUNTS.historyAccounts ? 2 : 1;
    for (let k = 0; k < lines; k++) {
      const field = rng.pick(histFields);
      push(
        events.fieldConflict(migrationCtx, { accountId: a.id }, {
          field,
          current: `synthetic current ${k}`,
          incoming: `synthetic incoming ${k}`,
          source: `Inbox › synthetic_list_${pad(i, 3)}.csv (ChatGPT, 01/0${1 + (k % 9)}/2026)`,
        }),
      );
    }
    if (!a.dataFlags.includes(DATA_FLAG_CONFLICT)) a.dataFlags.push(DATA_FLAG_CONFLICT);
  });
  histProspects.forEach((p, i) => {
    for (let k = 0; k < prospectLines[i]!; k++) {
      push(
        events.fieldConflict(migrationCtx, { accountId: p.accountId, prospectId: p.id }, {
          field: rng.pick(["Title", "Email", "Phone"]),
          current: `synthetic current ${k}`,
          incoming: `synthetic incoming ${k}`,
          source: `Inbox › synthetic_people_${pad(i, 3)}.csv (Claude, 02/0${1 + k}/2026)`,
        }),
      );
    }
    if (!p.dataFlags.includes(DATA_FLAG_CONFLICT)) p.dataFlags.push(DATA_FLAG_CONFLICT);
  });

  // ---- post-migration status history (goals and campaign windows) ----
  const ladder: Status[] = ["Target", "Outreach", "Meeting", "Qualified Lead"];
  const movers = rng.shuffle(prospects.filter((p) => p.status !== "Qualified Lead")).slice(0, 260);
  for (const p of movers) {
    let cur = p.status;
    let day = rng.int(-140, -100);
    const steps = rng.int(1, 3);
    for (let s = 0; s < steps && cur !== "Qualified Lead"; s++) {
      const to = ladder[Math.min(3, STATUS_RANK[cur] + (rng.chance(0.15) ? 2 : 1))]!;
      day = Math.min(-1, day + rng.int(5, 45));
      const date = addDays(today, day);
      push(events.statusChanged(manual(date), { accountId: p.accountId, prospectId: p.id }, { from: cur, to, locked: true }));
      cur = to;
      p.lastTouch = date;
    }
    if (cur !== p.status) {
      p.status = cur;
      p.lockedFields = ["status"];
      if (p.outcome === "Not started") {
        push(events.outcomeChanged(manual(p.lastTouch!, 11), { accountId: p.accountId, prospectId: p.id }, { from: "Not started", to: "Open", locked: false }));
        p.outcome = "Open";
      }
    }
  }
  const accountMovers = rng.shuffle(accounts.filter((a) => a.ownStatus === "Target")).slice(0, 60);
  for (const a of accountMovers) {
    const date = pastDate(1, 140);
    const to = rng.chance(0.15) ? "Qualified Lead" : "Outreach";
    push(events.statusChanged(manual(date), { accountId: a.id }, { from: a.ownStatus, to, locked: true }));
    a.ownStatus = to;
    a.ownLastTouch = date;
    a.lockedFields = ["own_status"];
    if (a.outcome === "Not started") a.outcome = "Open";
  }

  // ---- next actions (overdue, due today, upcoming) ----
  const dueOffsets = [-12, -3, -1, 0, 0, 2, 5, 9, 14, 30];
  rng.shuffle(accounts).slice(0, dueOffsets.length).forEach((a, i) => {
    const due = addDays(today, dueOffsets[i]!);
    a.nextAction = `Synthetic follow-up ${i + 1}`;
    a.nextActionDue = due;
    a.lockedFields = [...new Set([...a.lockedFields, "next_action", "next_action_due"])];
    push(events.nextActionSet(manual(addDays(today, -20)), { accountId: a.id }, { from: { text: null, due: null }, to: { text: a.nextAction, due }, locked: true }));
  });
  rng.shuffle(prospects).slice(0, 9).forEach((p, i) => {
    const due = addDays(today, dueOffsets[i]!);
    p.nextAction = `Synthetic call ${i + 1}`;
    p.nextActionDue = due;
    p.lockedFields = [...new Set([...p.lockedFields, "next_action", "next_action_due"])];
    push(
      events.nextActionSet(manual(addDays(today, -15)), { accountId: p.accountId, prospectId: p.id }, {
        from: { text: null, due: null },
        to: { text: p.nextAction, due },
        locked: true,
      }),
    );
  });

  // ---- campaign tagging after migration (tag_added), for the dated campaigns ----
  for (const [ti] of dated) {
    const t = tags[ti]!;
    if (t.startDate! > today) continue;
    const already = new Set(accountTags.filter((x) => x.tagId === t.id).map((x) => x.accountId));
    for (const a of rng.shuffle(accounts.filter((x) => !already.has(x.id))).slice(0, 40)) {
      const date = addDays(t.startDate!, rng.int(-5, 10));
      accountTags.push({ accountId: a.id, tagId: t.id, origin: "activity" });
      push(events.tagAdded(manual(date > today ? today : date), { accountId: a.id }, { tagId: t.id, tagName: t.name }));
    }
    for (const p of rng.shuffle(prospects).slice(0, 25)) {
      const date = addDays(t.startDate!, rng.int(0, 15));
      prospectTags.push({ prospectId: p.id, tagId: t.id });
      push(events.tagAdded(manual(date > today ? today : date), { accountId: p.accountId, prospectId: p.id }, { tagId: t.id, tagName: t.name }));
    }
  }

  // ---- import batches: the migrated merge log row, then two research imports ----
  const batch = (fileName: string, llm: string, runAt: Date, rows: number, note: string): SyntheticBatch => ({
    id: rng.uuid(),
    runAt,
    fileName,
    llmSource: llm,
    rowsRead: rows,
    accountsNew: 0,
    accountsMatched: rows,
    prospectsNew: 0,
    prospectsMatched: 0,
    reviewPairs: 0,
    rowsSkipped: 0,
    note,
    status: "committed",
    sourceLabel: sourceLabels.import(fileName),
    createdAt: runAt,
  });
  const migratedLog = batch("synthetic_inbox_2026.csv", "ChatGPT", at(addDays(migrationDate, -30), 10), 120, "Synthetic merge-log row (Lịch sử gộp)");
  const researchA = batch("synthetic_chatgpt_fintech_au.csv", "ChatGPT", at(addDays(today, -20), 14), 90, "Synthetic research import");
  const researchB = batch("synthetic_claude_followup.csv", "Claude", at(addDays(today, -5), 15), 20, "Synthetic research import, same content");
  const batches = [migratedLog, researchA, researchB];

  // ---- research: imported entries (with sources), manual ones, a deleted one, notes ----
  const researchSources: SyntheticResearchSource[] = [];
  const researchTargets = rng.shuffle(accounts).slice(0, 90);
  const imported: SyntheticEvent[] = [];
  researchTargets.forEach((a, i) => {
    const person = prospects.find((p) => p.accountId === a.id && rng.chance(0.5));
    const parts = { why_now_signal: `Synthetic signal ${i + 1}: expansion`, outreach_angle: i % 3 === 0 ? `Synthetic angle ${i + 1}` : null, notes: null };
    const body = composeResearchBody(parts)!;
    const ctx: EventContext = { actor: admin, sourceLabel: researchA.sourceLabel, importBatchId: researchA.id, at: researchA.runAt };
    const e = push(events.research(ctx, { accountId: a.id, prospectId: person?.id ?? null }, { origin: "import", title: null, body, link: null, parts }, researchContentHash(body)));
    researchSources.push({ eventId: e.id, sourceLabel: researchA.sourceLabel, importBatchId: researchA.id, observedAt: researchA.runAt });
    imported.push(e);
  });
  // A later file repeats 20 entries: same content, new source (D15), no new entry.
  for (const e of imported.slice(0, 20)) researchSources.push({ eventId: e.id, sourceLabel: researchB.sourceLabel, importBatchId: researchB.id, observedAt: researchB.runAt });
  // Manual research around the 30-day boundary, one soft-deleted.
  [3, 15, 29, 30, 31, 45, 60].forEach((daysAgo, i) => {
    const a = accounts[(i * 97) % accounts.length]!;
    const body = `Synthetic manual research ${i + 1} (${daysAgo} days ago)`;
    push(
      events.research(manual(addDays(today, -daysAgo), 8), { accountId: a.id }, { origin: "manual", title: `Synthetic research ${i + 1}`, body, link: "https://example.com/synthetic", parts: null }, researchContentHash(body)),
      i === 1 ? { deletedAt: at(addDays(today, -2)) } : {},
    );
  });
  rng.shuffle(accounts).slice(0, 25).forEach((a, i) => {
    push(events.note(manual(pastDate(1, 120)), { accountId: a.id }, { title: null, body: `Synthetic note ${i + 1}: **markdown** text.`, link: null }));
  });

  // ---- reviews: 32 pending (28 account pairs, 4 prospect pairs) ----
  const reviews: SyntheticReview[] = [];
  const pairPool = rng.shuffle(accounts);
  for (let i = 0; i < 28; i++) {
    const a = pairPool[2 * i]!;
    const b = pairPool[2 * i + 1]!;
    reviews.push({
      id: rng.uuid(),
      kind: "account",
      reason: "Synthetic: similar names",
      detectedAt: migratedAt,
      aAccountId: a.id,
      bAccountId: b.id,
      aProspectId: null,
      bProspectId: null,
      aKey: a.accountKey,
      bKey: b.accountKey,
      aLabel: `${a.company} · ${a.country ?? "?"}`,
      bLabel: `${b.company} · ${b.country ?? "?"}`,
    });
  }
  const pp = rng.shuffle(prospects);
  for (let i = 0; i < 4; i++) {
    const a = pp[2 * i]!;
    const b = pp[2 * i + 1]!;
    reviews.push({
      id: rng.uuid(),
      kind: "prospect",
      reason: "Synthetic: same name, different email",
      detectedAt: migratedAt,
      aAccountId: null,
      bAccountId: null,
      aProspectId: a.id,
      bProspectId: b.id,
      aKey: a.prospectKey,
      bKey: b.prospectKey,
      aLabel: a.fullName,
      bLabel: b.fullName,
    });
  }

  // ---- deals: 368, 51 without Deal ID, mostly on contacted accounts ----
  const dealAccounts = accounts.filter((a) => a.ownStatus !== "Target");
  const deals: SyntheticDeal[] = [];
  for (let i = 1; i <= PLAN_COUNTS.deals; i++) {
    const a = rng.pick(dealAccounts.length ? dealAccounts : accounts);
    const outcome = rng.weighted([
      ["Won", 30],
      ["Lost", 45],
      ["Open", 25],
    ]);
    const createDate = pastDate(30, 900);
    deals.push({
      id: rng.uuid(),
      dealId: i <= PLAN_COUNTS.dealsWithoutId ? null : `SYN-${pad(i, 6)}`,
      accountId: a.id,
      dealName: `Synthetic deal ${pad(i)}`,
      stageHubspot: outcome === "Open" ? rng.pick(["Discovery", "Proposal"]) : outcome === "Won" ? "Closed won" : "Closed lost",
      outcome,
      amountUsd: rng.chance(0.85) ? String(rng.int(5, 400) * 1000) : null,
      projectType: rng.pick(["Fixed price", "T&M", "Dedicated team"]),
      service: rng.pick(["Web app", "Mobile app", "Data platform", "QA"]),
      industryHubspot: a.industry,
      market: a.country,
      leadSource: rng.pick(["Referral", "Outbound", "Inbound"]),
      createDate,
      closeDate: outcome === "Open" ? null : addDays(createDate, rng.int(10, 200)),
      lostReasonCategory: outcome === "Lost" ? rng.pick(["Price", "Timing", "No decision"]) : null,
      lostReasonDetail: outcome === "Lost" ? "Synthetic reason" : null,
      owner: "Synthetic Owner A",
      contactEmail: rng.chance(0.5) ? `deal${pad(i)}@synthetic.example` : null,
      source: "Synthetic HubSpot export",
      seq: i,
    });
  }

  // ---- rollup, write_workbook order (D5) ----
  const byAccount = new Map<string, SyntheticProspect[]>();
  for (const p of prospects) byAccount.set(p.accountId, [...(byAccount.get(p.accountId) ?? []), p]);
  for (const a of accounts) {
    const r = rollup({
      ownStatus: a.ownStatus,
      ownLastTouch: a.ownLastTouch,
      prospects: (byAccount.get(a.id) ?? []).map((p) => ({ id: p.id, status: p.status, lastTouch: p.lastTouch })),
    });
    a.status = r.status;
    a.lastTouch = r.lastTouch;
    if (a.outcome === "Not started" && a.status !== "Target") a.outcome = "Open";
  }
  const order = [...accounts].sort((x, y) => STATUS_RANK[y.status] - STATUS_RANK[x.status] || x.company.toLowerCase().localeCompare(y.company.toLowerCase()));
  order.forEach((a, i) => (a.seq = i + 1));
  const accSeq = new Map(order.map((a) => [a.id, a.seq]));
  [...prospects]
    .sort((x, y) => accSeq.get(x.accountId)! - accSeq.get(y.accountId)! || STATUS_RANK[y.status] - STATUS_RANK[x.status] || x.fullName.toLowerCase().localeCompare(y.fullName.toLowerCase()))
    .forEach((p, i) => (p.seq = i + 1));

  const sources: SyntheticSource[] = [
    { id: rng.uuid(), kind: "source", name: "Synthetic HubSpot export", type: "CRM export", rowsUsed: String(PLAN_COUNTS.deals), trust: "High", link: null, note: "Synthetic", reason: null, seq: 1 },
    { id: rng.uuid(), kind: "source", name: "Inbox › synthetic_inbox_2026.csv (ChatGPT, 01/01/2026)", type: "File research (CSV)", rowsUsed: "120", trust: "Research ChatGPT", link: "Inbox/Da xu ly/synthetic_inbox_2026.csv", note: "Synthetic", reason: null, seq: 2 },
    { id: rng.uuid(), kind: "excluded", name: "synthetic_duplicate_list.csv", type: null, rowsUsed: null, trust: null, link: null, note: null, reason: "Synthetic: duplicate of another list", seq: 3 },
  ];

  return {
    today,
    migratedAt,
    adminUserId,
    accounts,
    prospects,
    deals,
    tags,
    accountTags,
    prospectTags,
    reviews,
    batches,
    sources,
    events: evs,
    researchSources,
  };
}

/** Aggregate counts of a dataset (used by tests and recorded as the expected counts of the synthetic workbook). */
export function datasetCounts(d: SyntheticDataset) {
  const combos = new Map<string, string[]>();
  for (const t of d.accountTags.filter((x) => x.origin === "migration")) combos.set(t.accountId, [...(combos.get(t.accountId) ?? []), t.tagId]);
  const migrationTagCombos = new Set([...combos.values()].map((ids) => [...ids].sort().join(",")));
  return {
    accounts: d.accounts.length,
    prospects: d.prospects.length,
    deals: d.deals.length,
    dealsWithoutId: d.deals.filter((x) => x.dealId === null).length,
    pendingReviews: d.reviews.length,
    tags: d.tags.length,
    /** Distinct non-empty Campaign / List values at migration (PLAN §1: 41). */
    migrationTagCombos: migrationTagCombos.size,
    fieldConflicts: d.events.filter((e) => e.type === "field_conflict").length,
    fieldConflictAccounts: new Set(d.events.filter((e) => e.type === "field_conflict" && !e.prospectId).map((e) => e.accountId)).size,
    fieldConflictProspects: new Set(d.events.filter((e) => e.type === "field_conflict" && e.prospectId).map((e) => e.prospectId)).size,
    accountsWithoutProspects: d.accounts.filter((a) => !d.prospects.some((p) => p.accountId === a.id)).length,
    accountsWithoutSizeBand: d.accounts.filter((a) => a.sizeBand === null).length,
    accountsWithoutIndustry: d.accounts.filter((a) => a.industry === null).length,
    events: d.events.length,
  };
}
