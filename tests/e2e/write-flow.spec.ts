// G4 (PLAN §7 E2E, M5): the whole admin write flow on the synthetic dataset —
// import a synthetic file (map, ignore a column, tag, preview, a write between
// preview and commit → the new summary and a second commit, P-3), review
// (No, Yes), inline edit with a lock and Unlock, the D13 dialog (cancel, a STALE
// confirmation, merge), status / outcome / next action, note add-edit-delete,
// bulk tag from the list, the column layout kept across a reload and a new
// sign-in (AC-18), a campaign and its dates, a goal target and Mark as final,
// and users (approve, temporary password → forced change, disable). Then the
// viewer: no write control, admin pages not found, a replayed write action and
// the upload route answer 403 (AC-20, P-4). Screens at 1024 and 1280 px.
// Synthetic data only: the import file is built in memory.
import { expect, test, type Page } from "@playwright/test";
import type { SyntheticAccount, SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { host } from "../../src/domain/keys";
import { adminSql, ensureSeed, freshContext, newCredentials, owner, register, shot, signIn, signedInPage, TODAY, type Credentials } from "./support/app";

let data: SyntheticDataset;
let admin: Page;
let viewer: Page;
let adminCreds: Credentials;
/** Console messages about the Content Security Policy (G4 security S5): there must be none. */
const cspViolations: string[] = [];
const watchCsp = (page: Page) => {
  page.on("console", (m) => /content security policy|refused to (load|execute|apply)/i.test(m.text()) && cspViolations.push(`${page.url()}: ${m.text()}`));
  page.on("pageerror", (e) => /content security policy/i.test(e.message) && cspViolations.push(`${page.url()}: ${e.message}`));
};

test.describe.configure({ mode: "serial" });

/** Accounts no review touches (a "Yes" deletes B) and each test's own, so one test's merge never removes another's record. */
const picked = new Set<string>();
function pick(test_: (a: SyntheticAccount) => boolean): SyntheticAccount {
  const inReview = new Set(data.reviews.flatMap((r) => [r.aAccountId, r.bAccountId]).filter(Boolean));
  const a = data.accounts.find((x) => !inReview.has(x.id) && !picked.has(x.id) && test_(x));
  if (!a) throw new Error("no synthetic account fits");
  picked.add(a.id);
  return a;
}
const hasProspects = (a: SyntheticAccount) => data.prospects.some((p) => p.accountId === a.id);

/** Navigate and wait for the page to settle (hydrated), so the first interaction is not lost. */
const open = (page: Page, url: string) => page.goto(url, { waitUntil: "networkidle" });

const bumpDataVersion = () => owner.query("UPDATE gtm.app_meta SET data_version = data_version + 1 WHERE id = 1");
const one = async <T>(q: string, p: unknown[] = []) => (await owner.query(q, p)).rows[0] as T;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  data = await ensureSeed();
  const page = await (await freshContext(browser)).newPage();
  adminCreds = newCredentials("Wren Writer");
  await register(page, adminCreds);
  await adminSql.approve(adminCreds.email);
  await adminSql.makeAdmin(adminCreds.email);
  await signIn(page, adminCreds);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  admin = page;
  viewer = await signedInPage(browser, "viewer");
  watchCsp(admin);
  watchCsp(viewer);
});

test.afterAll(async () => {
  await admin?.context().close();
  await viewer?.context().close();
});

async function noHorizontalOverflow(page: Page, name: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, name).toBeLessThanOrEqual(0);
}

/** Screens of the write UI at 1024 and 1280 px; nothing overflows the page horizontally. */
async function shots(page: Page, name: string, prepare?: () => Promise<void>) {
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await prepare?.();
    await noHorizontalOverflow(page, `${name} at ${width}`);
    await shot(page, `g4-${name}-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

test("import: upload a synthetic file, map with Ignore, tag, preview, a write in between (P-3), commit", async () => {
  test.setTimeout(120_000);
  const matched = data.accounts.find((a) => a.website && !a.accountKey.includes("|"))!;
  const tag = data.tags.find((t) => t.startDate)!;
  const csv = [
    "Company Name,Domain,HQ,Contact,Email,Why now,Internal ID",
    "Orbit Synthetic Ltd,orbit-synthetic.example,Vietnam,Lan Orbit,lan@orbit-synthetic.example,Opened a Ha Noi office,RX-00418",
    `${matched.company},${matched.website},${matched.country ?? ""},,,Hiring data engineers,RX-00419`,
    ",,,,,,RX-00420",
    "Kestrel Synthetic Pty,kestrel-synthetic.example,Australia,,,,RX-00421",
  ].join("\n");
  await open(admin, "/import");
  await shots(admin, "import-upload");
  await admin.getByTestId("import-file").setInputFiles({ name: "g4-synthetic-research.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await admin.getByTestId("import-upload-button").click();
  await expect(admin).toHaveURL(/\/import\/[0-9a-f-]{36}$/);
  await admin.waitForLoadState("networkidle");
  await expect(admin.getByTestId("import-map")).toBeVisible();
  // The suggestion maps the known headers; "Internal ID" is unmapped (Notes) until Ignore is chosen.
  await expect(admin.getByLabel("Field for column Company Name")).toHaveValue("company");
  await expect(admin.getByLabel("Field for column Internal ID")).toHaveValue("");
  // Two columns on one field: said before Next, which waits (re-review NIT).
  await admin.getByLabel("Field for column Internal ID").selectOption("company");
  await expect(admin.getByTestId("import-duplicate-fields")).toContainText("Company");
  await expect(admin.getByTestId("import-next-source")).toBeDisabled();
  await admin.getByLabel("Field for column Internal ID").selectOption("ignore");
  await expect(admin.getByTestId("import-duplicate-fields")).toHaveCount(0);
  await shots(admin, "import-map");
  await admin.getByTestId("import-next-source").click();
  await admin.getByTestId("import-tag").selectOption(tag.id);
  await admin.getByTestId("import-preview").click();
  await expect(admin.getByTestId("import-summary")).toBeVisible();
  await expect(admin.getByTestId("sum-new")).toContainText("2");
  await expect(admin.getByTestId("sum-matched")).toContainText("1");
  await expect(admin.getByTestId("sum-research")).toContainText("2");
  await expect(admin.getByTestId("skipped-rows")).toContainText("Row 3");
  await expect(admin.getByTestId("skipped-rows")).toContainText("No company name");
  await expect(admin.getByTestId("import-mapping-summary")).toContainText("Ignore");
  await shots(admin, "import-preview");
  // A write after the preview, seen when the page is opened again: refresh the preview before committing (D3).
  await bumpDataVersion();
  await admin.reload({ waitUntil: "networkidle" });
  await expect(admin.getByTestId("import-outdated")).toContainText("Data changed since this preview.");
  await expect(admin.getByTestId("import-commit")).toBeDisabled();
  await shots(admin, "import-outdated");
  await admin.getByTestId("import-refresh").click();
  await expect(admin.getByTestId("import-outdated")).toHaveCount(0);
  await expect(admin.getByTestId("import-commit")).toBeEnabled();
  // Another write lands between the preview and the commit: the commit stores a new summary and asks again.
  await bumpDataVersion();
  await admin.getByTestId("import-commit").click();
  await expect(admin.getByTestId("import-stale")).toContainText("Something was written since this preview.");
  await expect(admin.getByTestId("import-commit")).toContainText("Commit again");
  await admin.getByTestId("import-commit").click();
  await expect(admin.getByText("Import committed.")).toBeVisible();
  await expect(admin.getByTestId("skipped-rows")).toContainText("1 row was skipped");
  await shots(admin, "import-done");
  const orbit = await one<{ id: string; notes: string | null }>("SELECT id, notes FROM gtm.accounts WHERE account_key = 'orbit-synthetic.example'");
  expect(orbit).toBeTruthy();
  expect(orbit.notes ?? "").not.toContain("RX-00418");
  expect(await one<{ n: number }>("SELECT count(*)::int AS n FROM gtm.account_tags WHERE account_id = $1 AND tag_id = $2", [orbit.id, tag.id])).toEqual({ n: 1 });
  await open(admin, "/import");
  await expect(admin.getByTestId("import-batch").first()).toContainText("g4-synthetic-research.csv");
  await expect(admin.getByTestId("import-batch").first()).toContainText("committed");
});

test("review & data: No keeps a pair apart, Yes merges B into A", async () => {
  await open(admin, "/review");
  await expect(admin.getByTestId("data-health")).toBeVisible();
  const before = Number((await admin.getByTestId("pending-reviews").textContent())!.replace(/\D/g, ""));
  expect(before).toBeGreaterThan(1);
  await shots(admin, "review");
  await admin.getByTestId("review-no").click();
  await expect(admin.getByTestId("pending-reviews")).toHaveText(String(before - 1));
  const b = (await admin.getByTestId("review-b").locator("h2").textContent())!;
  await admin.getByTestId("review-yes").click();
  // Yes asks first, naming both records, and says it cannot be undone (D4).
  await expect(admin.getByTestId("review-confirm")).toContainText(b);
  await expect(admin.getByTestId("review-confirm")).toContainText("cannot be undone");
  await shots(admin, "review-confirm");
  await admin.getByTestId("confirm-yes").click();
  await expect(admin.getByTestId("pending-reviews")).toHaveText(String(before - 2));
  expect(await one<{ no: number; yes: number }>("SELECT count(*) FILTER (WHERE decision = 'no')::int AS no, count(*) FILTER (WHERE decision = 'yes')::int AS yes FROM gtm.merge_reviews WHERE decided_at IS NOT NULL")).toEqual({ no: 1, yes: 1 });
  expect(b.length).toBeGreaterThan(0);
});

test("detail: inline edit locks the field, Unlock removes it; status, outcome and next action", async () => {
  const a = pick((x) => x.accountKey.includes("|") && hasProspects(x));
  await open(admin, `/accounts/${a.id}`);
  const owner_ = admin.getByTestId("field-owner_pic");
  await owner_.getByRole("button", { name: "Edit Owner" }).click();
  await owner_.getByRole("textbox", { name: "Owner" }).fill("Synthetic Owner");
  await owner_.getByRole("button", { name: "Save" }).click();
  await expect(owner_).toContainText("Synthetic Owner");
  // Focus goes back to the field's Edit button after Save, and after Escape.
  await expect(owner_.getByRole("button", { name: "Edit Owner" })).toBeFocused();
  await owner_.getByRole("button", { name: "Edit Owner" }).press("Enter");
  await owner_.getByRole("textbox", { name: "Owner" }).press("Escape");
  await expect(owner_.getByRole("button", { name: "Edit Owner" })).toBeFocused();
  await expect(owner_.getByTestId("lock-owner_pic")).toBeVisible();
  expect(await one<{ locked: string[] }>("SELECT locked_fields AS locked FROM gtm.accounts WHERE id = $1", [a.id])).toEqual({ locked: expect.arrayContaining(["owner_pic"]) });
  await owner_.getByRole("button", { name: "Unlock Owner" }).click();
  await expect(owner_.getByTestId("lock-owner_pic")).toHaveCount(0);
  // Status: the account's own status (locked), outcome, next action.
  await admin.getByTestId("account-status-button").click();
  await admin.getByRole("menuitem", { name: "Qualified Lead" }).click();
  await expect(admin.getByTestId("status-chip")).toContainText("Qualified Lead");
  await expect(admin.getByTestId("status-chip").getByTestId("lock-own_status")).toBeVisible();
  await admin.getByLabel("Outcome", { exact: true }).selectOption("On hold");
  await expect(admin.getByTestId("field-outcome").getByTestId("lock-outcome")).toBeVisible();
  await admin.getByRole("button", { name: "Edit next action" }).click();
  await admin.getByLabel("Next action", { exact: true }).fill("Send the synthetic proposal");
  await admin.getByLabel("Due date", { exact: true }).fill(TODAY);
  await admin.getByTestId("field-next-action").getByRole("button", { name: "Save" }).click();
  await expect(admin.getByTestId("field-next-action")).toContainText("Send the synthetic proposal · today");
  expect(await one("SELECT own_status, outcome, next_action, next_action_due::text AS due FROM gtm.accounts WHERE id = $1", [a.id])).toEqual({ own_status: "Qualified Lead", outcome: "On hold", next_action: "Send the synthetic proposal", due: TODAY });
  // A prospect's own fields from the side panel.
  const p = data.prospects.find((x) => x.accountId === a.id)!;
  await open(admin, `/accounts/${a.id}?prospect=${p.id}`);
  const title = admin.getByTestId("prospect-edit").getByTestId("field-title");
  await title.getByRole("button", { name: "Edit Title" }).click();
  await title.getByRole("textbox", { name: "Title" }).fill("Head of Synthetic Data");
  await title.getByRole("textbox", { name: "Title" }).press("Enter");
  await expect(title).toContainText("Head of Synthetic Data");
  await expect(title.getByTestId("lock-title")).toBeVisible();
  await shots(admin, "account-detail-admin");
});

test("D13: an edit that takes another account's key asks first; cancel writes nothing, a STALE confirm re-checks, merge keeps the typed value", async () => {
  const target = pick((x) => !!x.website && x.accountKey === host(x.website));
  const edited = pick((x) => x.accountKey.includes("|") && !hasProspects(x));
  await open(admin, `/accounts/${edited.id}`);
  await admin.getByTestId("account-details").locator("summary").click();
  const site = admin.getByTestId("field-website");
  const edit = async () => {
    await site.getByRole("button", { name: "Edit Website" }).click();
    await site.getByRole("textbox", { name: "Website" }).fill(target.website!);
    await site.getByRole("button", { name: "Save" }).click();
    await expect(admin.getByTestId("merge-dialog")).toBeVisible();
  };
  await edit();
  await expect(admin.getByTestId("merge-dialog")).toContainText(`Merge into ${target.company}?`);
  await shots(admin, "merge-dialog");
  const v0 = await one<{ v: string }>("SELECT data_version::text AS v FROM gtm.app_meta");
  await admin.getByRole("button", { name: "Cancel, change nothing" }).click();
  await expect(admin.getByTestId("merge-dialog")).toHaveCount(0);
  expect(await one("SELECT data_version::text AS v FROM gtm.app_meta")).toEqual(v0);
  expect(await one("SELECT website FROM gtm.accounts WHERE id = $1", [edited.id])).toEqual({ website: edited.website });
  // Step 2 after another write: STALE, the dialog re-checks and asks again; the second confirmation merges.
  await edit();
  await bumpDataVersion();
  await admin.getByTestId("merge-confirm").click();
  await expect(admin.getByText("The data changed since this was proposed.")).toBeVisible();
  await admin.getByTestId("merge-confirm").click();
  await expect(admin).toHaveURL(new RegExp(`/accounts/${target.id}$`));
  await admin.waitForLoadState("networkidle");
  expect(await one<{ n: number }>("SELECT count(*)::int AS n FROM gtm.accounts WHERE id = $1", [edited.id])).toEqual({ n: 0 });
  const kept = await one<{ website: string; locked: string[] }>("SELECT website, locked_fields AS locked FROM gtm.accounts WHERE id = $1", [target.id]);
  expect(kept.website).toBe(target.website);
  expect(kept.locked).toContain("website");
  await admin.getByRole("tab", { name: /^Timeline/ }).click();
  await expect(admin.getByTestId("timeline-tab").locator('[data-type="merged"]').first()).toBeVisible();
});

test("notes: add, edit and delete a note; imported research has no controls", async () => {
  const a = pick(() => true);
  await open(admin, `/accounts/${a.id}?tab=timeline`);
  await admin.getByTestId("add-note").click();
  // Typed key by key (D1): focus must stay where the user types, field after field.
  await admin.getByTestId("entry-dialog").getByLabel("Title (optional)").pressSequentially("Synthetic title");
  await admin.getByLabel("Text").pressSequentially("Synthetic note: **call on Thursday**");
  await expect(admin.getByTestId("entry-dialog").getByLabel("Title (optional)")).toHaveValue("Synthetic title");
  await expect(admin.getByLabel("Text")).toHaveValue("Synthetic note: **call on Thursday**");
  // Tab stays in the dialog even after a click on plain text.
  await admin.getByTestId("entry-dialog").locator("h2").click();
  await admin.keyboard.press("Tab");
  expect(await admin.evaluate(() => !!document.activeElement?.closest('[data-testid="entry-dialog"]'))).toBe(true);
  await admin.keyboard.press("Shift+Tab");
  await admin.keyboard.press("Shift+Tab");
  expect(await admin.evaluate(() => !!document.activeElement?.closest('[data-testid="entry-dialog"]'))).toBe(true);
  await shots(admin, "note-dialog");
  await admin.getByTestId("entry-save").click();
  const note = admin.getByTestId("timeline-tab").getByTestId("timeline-item").filter({ hasText: "call on Thursday" });
  await expect(note.locator("strong")).toHaveText("call on Thursday");
  await note.getByTestId("entry-edit").click();
  await admin.getByLabel("Text").fill("Synthetic note: call on Friday");
  await admin.getByTestId("entry-save").click();
  const edited = admin.getByTestId("timeline-tab").getByTestId("timeline-item").filter({ hasText: "call on Friday" });
  await expect(edited).toBeVisible();
  await edited.getByTestId("entry-delete").click();
  await admin.getByTestId("entry-delete-confirm").click();
  await expect(admin.getByTestId("timeline-tab").getByTestId("timeline-item").filter({ hasText: "call on Friday" })).toHaveCount(0);
  await expect(admin.getByTestId("timeline-tab").locator('[data-type="note_deleted"]').first()).toBeVisible();
  // Research from an import (actor user:…, with an import batch) is read-only.
  const imported = data.events.find((e) => e.type === "research" && e.importBatchId && !picked.has(e.accountId) && !data.reviews.some((r) => r.bAccountId === e.accountId))!;
  await open(admin, `/accounts/${imported.accountId}?tab=timeline&research=1`);
  await expect(admin.getByTestId("timeline-tab").getByTestId("timeline-item").first()).toBeVisible();
  await expect(admin.getByTestId("timeline-tab").getByTestId("entry-edit")).toHaveCount(0);
});

test("list: bulk tag the selected rows with a new tag (AC-10); the tag filter finds them", async () => {
  await open(admin, "/accounts?sort=company&dir=asc");
  const rows = admin.getByTestId("select-row");
  await rows.nth(0).check();
  await rows.nth(1).check();
  await expect(admin.getByTestId("bulk-bar")).toContainText("2 selected");
  await shots(admin, "list-selection");
  await admin.getByTestId("bulk-add-tag").click();
  await admin.getByLabel("Tag to add").fill("E2E Bulk Synthetic");
  await admin.getByTestId("tag-create").click();
  await expect(admin.getByTestId("bulk-bar")).toContainText("Tagged 2 accounts.");
  const t = await one<{ id: string }>("SELECT id FROM gtm.campaign_tags WHERE name = 'E2E Bulk Synthetic'");
  expect(await one<{ n: number }>("SELECT count(*)::int AS n FROM gtm.timeline_events WHERE type = 'tag_added' AND payload->>'tagId' = $1", [t.id])).toEqual({ n: 2 });
  await open(admin, `/accounts?tags=${t.id}`);
  await expect(admin.getByTestId("list-total")).toHaveText("2");
});

test("AC-18: each user keeps their own column layout per mode, across a reload and a new sign-in", async ({ browser }) => {
  const head = async (p: Page) => (await p.getByTestId("list-table").locator("thead th").allTextContents()).map((t) => t.replace(/[↕↑↓]/g, "").trim());
  await open(viewer, "/accounts?mode=prospects");
  const prospectsBefore = await head(viewer);
  await open(viewer, "/accounts");
  await viewer.getByTestId("column-picker").click();
  await viewer.getByRole("checkbox", { name: "Show Country" }).uncheck();
  await viewer.getByRole("button", { name: "Move Status left" }).click();
  await expect(viewer.getByTestId("columns-state")).toHaveText("Kept");
  const layout = await head(viewer);
  expect(layout.join("|")).not.toMatch(/Country/i);
  await viewer.reload();
  expect(await head(viewer)).toEqual(layout);
  // Prospects mode keeps its own layout.
  await open(viewer, "/accounts?mode=prospects");
  expect(await head(viewer)).toEqual(prospectsBefore);
  // The admin's layout is untouched.
  await open(admin, "/accounts");
  expect((await head(admin)).join("|")).toMatch(/Country/i);
  // A new sign-in of the admin after changing theirs keeps it.
  await admin.getByTestId("column-picker").click();
  await admin.getByRole("checkbox", { name: "Show Industry" }).uncheck();
  await expect(admin.getByTestId("columns-state")).toHaveText("Kept");
  const page = await (await freshContext(browser)).newPage();
  await signIn(page, adminCreds);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  await open(page, "/accounts");
  expect((await head(page)).join("|")).not.toMatch(/Industry/i);
  await page.context().close();
  // Back to the defaults for the later checks.
  await admin.getByTestId("columns-reset").click();
  await expect(admin.getByTestId("columns-state")).toHaveText("Kept");
});

test("campaigns: create a campaign, then change its dates", async () => {
  await open(admin, "/campaigns");
  await admin.getByTestId("new-campaign").click();
  await admin.getByLabel("Campaign name").pressSequentially("E2E Synthetic Push");
  await expect(admin.getByLabel("Campaign name")).toHaveValue("E2E Synthetic Push");
  await admin.getByLabel("Start date").fill(TODAY);
  await shots(admin, "campaign-new");
  await admin.getByTestId("campaign-create").click();
  await expect(admin.getByTestId("campaign-dialog")).toHaveCount(0);
  const row = admin.getByTestId("campaign-row").filter({ hasText: "E2E Synthetic Push" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Edit dates of E2E Synthetic Push" }).click();
  await admin.getByTestId("campaign-dates-dialog").getByLabel("End date").fill(`${Number(TODAY.slice(0, 4)) + 1}-01-31`);
  await admin.getByTestId("campaign-dates-save").click();
  await expect(admin.getByTestId("campaign-dates-dialog")).toHaveCount(0);
  await expect(row).toContainText("31 Jan");
  expect(await one<{ n: number }>("SELECT count(*)::int AS n FROM gtm.campaign_audit a JOIN gtm.campaign_tags t ON t.id = a.tag_id WHERE t.name = 'E2E Synthetic Push'")).toEqual({ n: 3 }); // name + start at creation, end later
  await shots(admin, "campaigns-admin");
});

test("goals: edit a target, then mark the year's draft goals as final", async () => {
  const month = TODAY.slice(0, 7);
  await open(admin, "/goals");
  await admin.getByTestId(`goal-calls-target-${month}`).click();
  await admin.getByRole("textbox", { name: /^Calls target/ }).fill("7");
  await admin.getByRole("textbox", { name: /^Calls target/ }).press("Enter");
  await expect(admin.getByTestId(`goal-calls-target-${month}`)).toHaveText("7");
  expect(await one("SELECT target::int AS t FROM gtm.goals WHERE period = $1 AND metric = 'calls'", [month])).toEqual({ t: 7 });
  await shots(admin, "goals-admin");
  await admin.getByTestId("goals-final").click();
  await expect(admin.getByTestId("confirm-dialog")).toContainText("become final");
  await admin.getByTestId("confirm-yes").click();
  await expect(admin.getByText("draft targets")).toHaveCount(0);
  expect(await one<{ n: number }>("SELECT count(*)::int AS n FROM gtm.goals WHERE period LIKE $1 AND is_draft", [`${TODAY.slice(0, 4)}%`])).toEqual({ n: 0 });
});

test("users: approve a registration, set a temporary password (forced change), disable", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  const c = newCredentials("Tia Temporary");
  await register(page, c);
  await open(admin, "/admin/users");
  const pending = admin.getByTestId("pending-user").filter({ hasText: c.email });
  await expect(pending).toBeVisible();
  await shots(admin, "users-pending");
  await pending.getByTestId("approve-user").click();
  await expect(pending).toHaveCount(0);
  await signIn(page, c);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  // Temporary password: shown once; the old session is signed out; the next sign-in must change it.
  await open(admin, "/admin/users?tab=all");
  const row = admin.getByTestId("user-row").filter({ hasText: c.email });
  await row.getByTestId("temp-password").click();
  await expect(admin.getByTestId("temp-password-dialog")).toBeVisible();
  const temp = (await admin.getByTestId("temp-password-value").textContent())!.trim();
  expect(temp.length).toBeGreaterThanOrEqual(12);
  await shots(admin, "users-temp-password");
  // Only "Done, I've sent it" closes it (D2): not Escape, not a click beside it.
  await admin.keyboard.press("Escape");
  await admin.mouse.click(5, 5);
  await expect(admin.getByTestId("temp-password-dialog")).toBeVisible();
  await admin.getByTestId("temp-password-done").click();
  // The trigger re-rendered: focus lands on the row's name.
  await expect(admin.getByTestId("user-row").filter({ hasText: c.email }).locator("[data-row-heading]")).toBeFocused();
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page, { ...c, password: temp });
  await expect(page).toHaveURL(/\/account\/password$/);
  await expect(admin.getByTestId("user-row").filter({ hasText: c.email })).toContainText("temporary password");
  await shots(admin, "users-all");
  // Disable: pushed out at the next request.
  await admin.getByTestId("user-row").filter({ hasText: c.email }).getByTestId("disable-user").click();
  await expect(admin.getByTestId("confirm-dialog")).toContainText("signed out everywhere");
  await admin.getByTestId("confirm-yes").click();
  await expect(admin.getByTestId("user-row").filter({ hasText: c.email })).toContainText("disabled");
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await open(admin, "/admin/users?tab=log");
  await expect(admin.getByTestId("users")).toContainText("set temp password");
  await ctx.close();
});

test("export (G5, M6): the list hands its filter, search text and selection to the Export page; data export and recovery file download; recent exports list them", async () => {
  await open(admin, "/accounts?status=Meeting");
  await admin.getByTestId("list-search").fill("a");
  await admin.getByTestId("list-search").press("Enter");
  await expect(admin.getByText("match the search")).toBeVisible();
  await expect(admin.getByTestId("list-search")).toHaveAttribute("aria-busy", "false");
  const total = (await admin.getByTestId("list-total").textContent())!.replace(/\D/g, "");
  await admin.getByTestId("list-export").click();
  await admin.waitForURL("**/export");
  expect(admin.url()).not.toContain("q=");
  // S2: the handoff was taken once — gone from sessionStorage as soon as the page read it.
  await expect(admin.getByTestId("export-scope-filter")).toContainText("from the Accounts list");
  expect(await admin.evaluate(() => sessionStorage.getItem("gtm.export-handoff"))).toBeNull();
  await expect(admin.getByTestId("export-scope-filter")).toContainText(`Search: “a”`);
  await expect(admin.getByTestId("export-scope-filter")).toContainText("Status: Meeting");
  await expect(admin.getByTestId("export-data-button")).toContainText(`Download ${Number(total).toLocaleString("en-US")} account`);
  for (const width of [1280, 1024]) {
    await admin.setViewportSize({ width, height: 900 });
    await noHorizontalOverflow(admin, `export at ${width}`);
    // Nothing spills out of the two cards (long file name, command line).
    for (const card of ["export-data", "export-recovery"]) {
      const spill = await admin.getByTestId(card).evaluate((el) => [...el.querySelectorAll("*")].filter((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).length);
      expect(spill, `${card} at ${width}`).toBe(0);
    }
    await shot(admin, `g5-export-${width}`);
  }
  let download = admin.waitForEvent("download");
  await admin.getByTestId("export-data-button").click();
  expect((await download).suggestedFilename()).toMatch(/^gtm-export-\d{4}-\d{2}-\d{2}\.xlsx$/);
  await expect(admin.getByTestId("export-status")).toContainText(`Downloaded ${Number(total).toLocaleString("en-US")} account`);
  download = admin.waitForEvent("download");
  await admin.getByTestId("export-recovery-button").click();
  expect((await download).suggestedFilename()).toMatch(/^gtm-recovery-\d{4}-\d{2}-\d{2}\.xlsx$/);
  await expect(admin.getByTestId("export-log-row").first()).toContainText("recovery file · whole database");
  await expect(admin.getByTestId("export-log-row").nth(1)).toContainText(`data export · current filter · ${total} accounts`);
  // Selected rows: two rows picked on the list.
  await open(admin, "/accounts");
  await admin.getByTestId("select-row").nth(0).check();
  await admin.getByTestId("select-row").nth(1).check();
  await expect(admin.getByTestId("list-export")).toHaveText(/Export 2 selected/);
  await admin.getByTestId("list-export").click();
  await admin.waitForURL("**/export");
  await expect(admin.getByTestId("export-scope-selected")).toContainText("2 accounts picked on the Accounts list");
  await expect(admin.getByTestId("export-scope-selected")).toContainText(/2 accounts · \d+ prospects? · \d+ deals?/);
  await expect(admin.getByTestId("export-data-button")).toContainText("Download 2 accounts");
  // A reload finds nothing to take: Everything only, the other options disabled with a readable hint.
  await admin.reload({ waitUntil: "networkidle" });
  await expect(admin.getByTestId("export-scope-all").getByRole("radio")).toBeChecked();
  await expect(admin.getByTestId("export-scope-selected").getByRole("radio")).toBeDisabled();
  await expect(admin.getByTestId("export-scope-selected").getByRole("link", { name: "Accounts list" })).toBeVisible();
  // The Dashboard's admin Export link opens on Everything.
  await open(admin, "/");
  await admin.getByTestId("dashboard-export").click();
  await admin.waitForURL("**/export");
  await expect(admin.getByTestId("export-scope-all").getByRole("radio")).toBeChecked();
  await expect(admin.getByTestId("export-data-button")).toContainText(/Download [\d,]+ accounts/);
  await admin.setViewportSize({ width: 1280, height: 900 });
});

test("viewer: no write control anywhere; admin pages are not found; a replayed write action and the upload route answer 403", async () => {
  const a = pick(hasProspects);
  const p = data.prospects.find((x) => x.accountId === a.id)!;
  for (const url of ["/accounts", `/accounts/${a.id}`, `/accounts/${a.id}?prospect=${p.id}`, `/accounts/${a.id}?tab=timeline`, "/campaigns"]) {
    await open(viewer, url);
    await expect(viewer.getByTestId("sidebar")).toBeVisible();
    const names = await viewer.locator("button, a, [role=button]").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()));
    expect(names.filter((n) => /^(import|add note|tag|edit|unlock|delete|new campaign|mark as final|approve|reject|disable|temp password|add tag|remove tag)\b/i.test(n)), url).toEqual([]);
    await expect(viewer.getByTestId("select-row")).toHaveCount(0);
    await expect(viewer.getByTestId("account-status-button")).toHaveCount(0);
  }
  for (const url of ["/import", "/review", "/goals", "/admin/users", "/export"]) {
    await open(viewer, url);
    await expect(viewer.getByText("This page could not be found."), url).toBeVisible();
  }
  // Capture a real write action from the admin's browser, replay it with the viewer's session.
  await open(admin, `/accounts/${a.id}`);
  const req = admin.waitForRequest((r) => r.method() === "POST" && !!r.headers()["next-action"]);
  await admin.getByRole("button", { name: "Edit Owner" }).click();
  await admin.getByTestId("field-owner_pic").getByRole("textbox", { name: "Owner" }).fill("Admin Set");
  await admin.getByTestId("field-owner_pic").getByRole("button", { name: "Save" }).click();
  const r = await req;
  await expect(admin.getByTestId("field-owner_pic")).toContainText("Admin Set");
  const res = await viewer.request.post(r.url(), {
    headers: { "next-action": r.headers()["next-action"]!, "content-type": r.headers()["content-type"] ?? "text/plain;charset=UTF-8", accept: "text/x-component", origin: process.env.E2E_BASE_URL! },
    data: r.postData() ?? "",
  });
  const body = await res.text();
  expect(body).toContain('"status":403');
  expect(await one("SELECT owner_pic FROM gtm.accounts WHERE id = $1", [a.id])).toEqual({ owner_pic: "Admin Set" });
  const upload = await viewer.request.post("/api/import/upload", {
    headers: { origin: process.env.E2E_BASE_URL! },
    multipart: { file: { name: "viewer.csv", mimeType: "text/csv", buffer: Buffer.from("Company\nViewer Probe\n") } },
  });
  expect(upload.status()).toBe(403);
  const exported = await viewer.request.post("/api/export", { headers: { origin: process.env.E2E_BASE_URL!, "content-type": "application/json" }, data: JSON.stringify({ kind: "recovery" }) });
  expect(exported.status()).toBe(403);
  // The viewer still saves their own columns (userAction).
  await open(viewer, "/accounts");
  await viewer.getByTestId("column-picker").click();
  await viewer.getByTestId("columns-reset").click();
  await expect(viewer.getByTestId("columns-state")).toHaveText("Kept");
});

test("S5: pages carry a nonce CSP and nothing on the whole flow was refused by it", async () => {
  const res = await admin.goto("/accounts");
  const csp = res!.headers()["content-security-policy"] ?? "";
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(res!.headers()["strict-transport-security"]).toContain("max-age=");
  // Next.js put the nonce on its scripts: the page hydrated (a client control works).
  await admin.waitForLoadState("networkidle");
  await admin.getByTestId("column-picker").click();
  await expect(admin.getByTestId("columns-reset")).toBeVisible();
  for (const url of ["/login", "/register", "/pending"]) {
    const page = await (await freshContext(admin.context().browser()!)).newPage();
    watchCsp(page);
    await page.goto(url, { waitUntil: "networkidle" });
    await page.context().close();
  }
  expect(cspViolations).toEqual([]);
});
