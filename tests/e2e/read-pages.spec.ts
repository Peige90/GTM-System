// Read pages on the synthetic dataset: a viewer sees every read page with no
// write control (AC-20 UI part), numbers open lists of exactly that size
// (AC-17, AC-22, AC-24), the list keeps its state in the URL (AC-4), and key
// elements use the CV tokens (AC-14). Screenshots go to test-results/screens.
import { expect, test, type Page } from "@playwright/test";
import type { SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { ensureSeed, number, owner, shot, signedInPage } from "./support/app";

let data: SyntheticDataset;
let viewer: Page;
let admin: Page;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  data = await ensureSeed();
  viewer = await signedInPage(browser, "viewer");
  admin = await signedInPage(browser, "admin");
});

test.afterAll(async () => {
  await viewer?.context().close();
  await admin?.context().close();
});

const WRITE_WORDS = /import|export|approve|reject|disable|enable|unlock|edit|delete|add |new campaign|mark as final|save|merge|bulk|temporary password/i;

async function expectNoWriteControls(page: Page) {
  const controls = page.locator("button, a, [role=button], input[type=submit]");
  const names = await controls.evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()));
  expect(names.filter((n) => WRITE_WORDS.test(n) && !/^Remove filter/.test(n))).toEqual([]);
  // No form posts anywhere on a read page (search and pickers only change the URL).
  await expect(page.locator("form")).toHaveCount(0);
}

test("viewer: every read page renders, without write controls or admin navigation", async () => {
  const account = data.accounts.find((a) => data.deals.some((d) => d.accountId === a.id) && data.prospects.some((p) => p.accountId === a.id))!;
  const pages: [string, string][] = [
    ["/", "dashboard"],
    ["/accounts", "list-accounts"],
    ["/accounts?mode=prospects", "list-prospects"],
    [`/accounts/${account.id}`, "account-detail"],
    [`/accounts/${account.id}?tab=deals`, "deals-tab"],
    [`/accounts/${account.id}?tab=timeline`, "timeline-tab"],
    ["/campaigns", "campaigns"],
  ];
  for (const [url, id] of pages) {
    await viewer.goto(url);
    await expect(viewer.getByTestId(id), url).toBeVisible();
    await expect(viewer.getByTestId("admin-nav")).toHaveCount(0);
    await expectNoWriteControls(viewer);
  }
});

test("viewer: admin pages answer not found and show no data", async () => {
  for (const [url, id] of [["/goals", "goals"], ["/admin/users", "users"]] as const) {
    await viewer.goto(url);
    await expect(viewer.getByText("This page could not be found.")).toBeVisible();
    await expect(viewer.getByTestId(id)).toHaveCount(0);
  }
});

test("dashboard sections are in SPEC §3.2 order", async () => {
  await viewer.goto("/");
  const ids = ["goal-calls", "campaign-selector", "dashboard-filters", "action-Overdue", "follow-up", "research", "funnel", "dormant", "campaign-results"];
  await expect(viewer.getByTestId("campaign-results")).toBeVisible();
  const order = await viewer.locator("[data-testid]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  const at = ids.map((i) => order.indexOf(i));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
});

test("every number on the dashboard opens a list with exactly that many rows", async () => {
  test.setTimeout(240_000);
  await viewer.goto("/");
  await expect(viewer.getByTestId("campaign-results")).toBeVisible();
  const drills = await viewer.locator("[data-drill]").evaluateAll((els) => els.map((e) => ({ href: e.getAttribute("href")!, text: e.textContent })));
  expect(drills.length).toBeGreaterThan(80);
  // Same href, same number: check each distinct link once.
  const unique = new Map(drills.map((d) => [d.href, number(d.text)]));
  for (const [href, n] of unique) {
    await viewer.goto(href);
    await expect(viewer.getByTestId("list-total"), href).toHaveText(n.toLocaleString("en-US"));
  }
});

test("the campaign selector changes every section but the goals strip (AC-24)", async () => {
  await viewer.goto("/");
  await expect(viewer.getByTestId("campaign-selector")).toHaveValue("running");
  await expect(viewer.getByTestId("campaign-results")).toBeVisible();
  const calls = await viewer.getByTestId("goal-calls").textContent();
  const funnel = await viewer.getByTestId("funnel").textContent();
  await viewer.getByTestId("campaign-selector").selectOption("all");
  await expect(viewer).toHaveURL(/campaign=all/);
  await expect(viewer.getByTestId("funnel")).toContainText("3,407 of 3,407");
  expect(await viewer.getByTestId("goal-calls").textContent()).toBe(calls);
  expect(await viewer.getByTestId("funnel").textContent()).not.toBe(funnel);
});

test("list: filters, chips, sort and paging live in the URL and survive a reload (AC-4)", async () => {
  await viewer.goto("/accounts");
  const total = viewer.getByTestId("list-total");
  await expect(total).toHaveText("3,407");
  // Filter from the bar, and the column header shows the same choice.
  await viewer.getByTestId("list-filters").getByTestId("filter-status").click();
  await viewer.getByRole("checkbox", { name: /^Meeting/ }).check();
  await expect(viewer).toHaveURL(/status=Meeting/);
  const meeting = data.accounts.filter((a) => a.status === "Meeting").length;
  await expect(total).toHaveText(String(meeting));
  await expect(viewer.getByTestId("filter-chips")).toContainText("Status: Meeting");
  await viewer.keyboard.press("Escape");
  await expect(viewer.getByRole("checkbox", { name: /^Meeting/ })).toHaveCount(0);
  await viewer.getByTestId("list-table").getByTestId("filter-status").click();
  await expect(viewer.getByTestId("list-table").getByRole("checkbox", { name: /^Meeting/ })).toBeChecked();
  await viewer.getByTestId("list-total").click();
  // Sort by the header, then flip it.
  await viewer.getByTestId("sort-company").click();
  await expect(viewer).toHaveURL(/sort=company&dir=asc/);
  await viewer.getByTestId("sort-company").click();
  await expect(viewer).toHaveURL(/sort=company&dir=desc/);
  await expect(viewer.locator("th[aria-sort=descending]")).toHaveCount(1);
  // Page two, reload, same state.
  await viewer.getByRole("link", { name: "Next page" }).click();
  await expect(viewer).toHaveURL(/page=2/);
  const firstRow = await viewer.getByTestId("list-row").first().textContent();
  const url = viewer.url();
  await viewer.reload();
  expect(viewer.url()).toBe(url);
  await expect(total).toHaveText(String(meeting));
  expect(await viewer.getByTestId("list-row").first().textContent()).toBe(firstRow);
  // Removing the chip clears the filter.
  await viewer.getByRole("link", { name: "Remove filter Status: Meeting" }).click();
  await expect(total).toHaveText("3,407");
});

test("list: two tags give two chips; filters follow the URL, the search text never does (user decision 26/12)", async () => {
  await viewer.goto("/accounts");
  await viewer.getByTestId("list-filters").getByTestId("filter-tags").click();
  const boxes = viewer.getByTestId("list-filters").getByRole("checkbox");
  // Two quick ticks: the second must not lose the first.
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(viewer.getByTestId("filter-chips").getByText(/^Tag: /)).toHaveCount(2);
  await viewer.goto("/accounts?mode=prospects");
  await viewer.getByTestId("list-search").fill("Person 0001");
  await expect(viewer.getByTestId("list-total")).not.toHaveText("1,338");
  await expect(viewer.getByText(/prospects match the search$/)).toBeVisible();
  expect(new URL(viewer.url()).search).not.toMatch(/(^|[?&])q=/);
  expect(viewer.url()).not.toContain("Person");
  // A filter change keeps the search; the URL still carries filters only.
  await viewer.getByTestId("list-filters").getByTestId("filter-status").click();
  await viewer.getByTestId("list-filters").getByRole("checkbox").first().check();
  await expect(viewer).toHaveURL(/status=/);
  expect(viewer.url()).not.toMatch(/[?&]q=/);
  await expect(viewer.getByTestId("list-search")).toHaveValue("Person 0001");
  // Clearing the box shows the whole filtered list again.
  await viewer.getByTestId("list-search").fill("");
  await viewer.getByTestId("list-search").press("Enter");
  await expect(viewer.getByText(/prospects match$/)).toBeVisible();
  // An old link with q= is ignored: the full list shows.
  await viewer.goto("/accounts?mode=prospects&q=Person+0001");
  await expect(viewer.getByTestId("list-total")).toHaveText("1,338");
});

test("detail: prospect panel, timeline filter and research sources", async () => {
  const twoSources = data.researchSources.find((s) => data.researchSources.filter((x) => x.eventId === s.eventId).length === 2)!;
  const event = data.events.find((e) => e.id === twoSources.eventId)!;
  await viewer.goto(`/accounts/${event.accountId}?tab=timeline`);
  await expect(viewer.getByTestId("timeline-item").first()).toBeVisible();
  await viewer.getByTestId("only-research").click();
  await expect(viewer).toHaveURL(/research=1/);
  const items = viewer.getByTestId("timeline-tab").getByTestId("timeline-item");
  await expect(items.first()).toHaveAttribute("data-type", "research");
  await expect(items.first()).toContainText("synthetic_chatgpt_fintech_au.csv");
  await expect(items.first()).toContainText("synthetic_claude_followup.csv");
  const person = data.prospects[0]!;
  await viewer.goto(`/accounts/${person.accountId}`);
  await viewer.getByTestId("prospect-row").filter({ hasText: person.fullName }).click();
  await expect(viewer.getByTestId("side-panel")).toContainText(`${person.fullName} · timeline`);
});

test("markdown in notes is sanitized", async () => {
  const id = data.accounts[1]!.id;
  const body = "![tracker](https://tracker.example/pixel.png) **bold** <img src=x onerror=\"window.__xss=1\"> <script>window.__xss=1</script> [bad](javascript:window.__xss=1) [ok](https://example.com/a)";
  await owner.query(
    "INSERT INTO gtm.timeline_events (account_id, type, payload, source_label, actor) VALUES ($1, 'note', $2, 'Manual', $3)",
    [id, JSON.stringify({ title: "Sanitize", body, link: null }), `user:${data.adminUserId}`],
  );
  await viewer.goto(`/accounts/${id}?tab=timeline`);
  const note = viewer.getByTestId("timeline-item").filter({ hasText: "Sanitize" });
  await expect(note.locator("strong")).toHaveText("bold");
  await expect(note.locator("img, script")).toHaveCount(0);
  await expect(note).toContainText("tracker");
  await expect(note.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(note.locator('a[href="https://example.com/a"]')).toHaveCount(1);
  expect(await viewer.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test("admin: administration pages render, with their write controls (G4)", async () => {
  await admin.goto("/");
  await expect(admin.getByTestId("admin-nav")).toBeVisible();
  await expect(admin.getByTestId("admin-nav")).toContainText("32");
  await admin.goto("/goals");
  await expect(admin.getByTestId("goals-table").locator("tbody tr")).toHaveCount(13);
  await expect(admin.getByTestId("goals-final")).toBeVisible();
  for (const [tab, id] of [["", "tab-pending"], ["?tab=all", "users-table"], ["?tab=log", "tab-log"]] as const) {
    await admin.goto(`/admin/users${tab}`);
    await expect(admin.getByTestId(id)).toBeVisible();
  }
  await admin.goto("/admin/users?tab=all");
  await expect(admin.getByRole("button", { name: /^Disable / }).first()).toBeVisible();
});

test("AC-14: computed styles match the CV tokens", async () => {
  await viewer.goto("/");
  // Sidebar and campaign bar: the approved Pen green, one token (--color-sidebar).
  await expect(viewer.getByTestId("sidebar")).toHaveCSS("background-color", "rgb(18, 58, 43)");
  await expect(viewer.getByTestId("campaign-bar")).toHaveCSS("background-color", "rgb(18, 58, 43)");
  expect(await viewer.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-sidebar").trim())).toBe("#123a2b");
  await expect(viewer.locator("html")).toHaveCSS("background-color", "rgb(249, 251, 250)");
  const title = viewer.getByRole("heading", { level: 1 });
  await expect(title).toHaveCSS("font-family", /Source Serif 4/);
  await expect(title).toHaveCSS("font-size", "40px");
  await expect(title).toHaveCSS("letter-spacing", "-1px");
  const card = viewer.getByTestId("funnel");
  await expect(card).toHaveCSS("border-radius", "28px");
  await expect(card).toHaveCSS("border-color", "rgb(221, 230, 227)");
  await expect(card.locator("[data-drill]").nth(1)).toHaveCSS("font-family", /Source Serif 4/);
  const eyebrow = card.getByText("Target", { exact: true });
  await expect(eyebrow).toHaveCSS("text-transform", "uppercase");
  await expect(eyebrow).toHaveCSS("letter-spacing", "1.6px");
  await viewer.goto("/accounts?status=Qualified+Lead");
  const chip = viewer.locator('[data-status="Qualified Lead"]').first();
  await expect(chip).toHaveCSS("background-color", "rgb(0, 30, 43)");
  await expect(chip).toHaveCSS("color", "rgb(61, 186, 126)");
  await expect(chip).toHaveCSS("border-radius", "8px");
  await viewer.goto(`/accounts/${data.accounts[0]!.id}`);
  await expect(viewer.getByText(data.accounts[0]!.accountKey, { exact: true })).toHaveCSS("font-family", /Source Code Pro/);
});

test("keyboard focus is visible; every admin menu item is a readable link (Export arrived with G5, nothing says soon)", async () => {
  await admin.goto("/");
  await expect(admin.getByTestId("admin-nav").getByText("soon")).toHaveCount(0);
  await expect(admin.getByTestId("admin-nav").locator('[aria-disabled="true"]')).toHaveCount(0);
  const exportLink = admin.getByTestId("admin-nav").getByRole("link", { name: "Export" });
  await expect(exportLink).toHaveAttribute("href", "/export");
  // Let the browser resolve the colour (Tailwind writes color-mix / color(srgb …)): paint it over the sidebar and read the pixel.
  const ratio = await exportLink.evaluate((e) => {
    const pixel = (fill: string) => {
      const c = document.createElement("canvas").getContext("2d")!;
      c.fillStyle = getComputedStyle(document.querySelector('[data-testid="sidebar"]')!).backgroundColor;
      c.fillRect(0, 0, 1, 1);
      c.fillStyle = fill;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.map((x) => x / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [l1, l2] = [lum(pixel(getComputedStyle(e).color)), lum(pixel("transparent"))];
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
  await admin.keyboard.press("Tab");
  await admin.keyboard.press("Tab");
  expect(await admin.evaluate(() => getComputedStyle(document.activeElement as HTMLElement).outlineStyle)).toBe("solid");
});

test("odd addresses do not break pages (review L1)", async () => {
  await viewer.goto("/accounts?page=99999");
  await expect(viewer.getByTestId("list-row").first()).toBeVisible();
  await expect(viewer.getByText(/Rows 3,401–3,407 of 3,407/)).toBeVisible();
  const id = data.accounts[0]!.id;
  await viewer.goto(`/accounts/${id}?tab=timeline&tpage=1.5&${Array.from({ length: 30 }, () => "type=created").join("&")}`);
  await expect(viewer.getByTestId("timeline-item").first()).toBeVisible();
  await viewer.goto(`/accounts/${id}?tab=timeline&tpage=-4`);
  await expect(viewer.getByTestId("timeline-item").first()).toBeVisible();
  for (const year of ["1800", "9999", "abcd"]) {
    await admin.goto(`/goals?year=${year}`);
    await expect(admin.getByTestId("goals-table")).toBeVisible();
  }
});

test("Follow up now shows a few rows and opens the full lists with the same counts", async () => {
  await viewer.goto("/?campaign=all");
  const box = viewer.getByTestId("follow-up");
  await expect(box.getByTestId("todo-row")).toHaveCount(8);
  expect(await box.locator("ul").evaluate((e) => getComputedStyle(e).overflowY)).not.toBe("auto");
  for (const name of ["Follow up now accounts", "Follow up now prospects"]) {
    const link = box.getByRole("link", { name });
    const n = Number((await link.textContent())!.replace(/\D/g, ""));
    await link.click();
    await expect(viewer.getByTestId("list-total")).toHaveText(n.toLocaleString("en-US"));
    await viewer.goBack();
  }
});

test("upcoming campaigns say not started, not small sample", async () => {
  await viewer.goto("/campaigns?state=upcoming");
  const row = viewer.getByTestId("campaign-row").first();
  await expect(row).toContainText("not started");
  await expect(row).not.toContainText("small sample");
});

test("screenshots at 1280 and 1024 wide", async () => {
  test.setTimeout(120_000);
  const account = data.accounts.find((a) => data.prospects.filter((p) => p.accountId === a.id).length > 1)!;
  for (const width of [1280, 1024]) {
    for (const [page, url, name] of [
      [admin, "/", "dashboard"],
      [viewer, "/accounts", "accounts-list"],
      [viewer, `/accounts/${account.id}`, "account-detail"],
      [viewer, "/campaigns", "campaigns"],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url, { waitUntil: "networkidle" });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} at ${width}`).toBeLessThanOrEqual(0);
      // Header labels stay on one line and are not cut; a wide table scrolls inside its box with a cue.
      const headers = await page.locator("thead th").evaluateAll((ths) =>
        ths.map((th) => ({ text: th.textContent?.trim() ?? "", lines: Math.round(th.getBoundingClientRect().height / parseFloat(getComputedStyle(th).lineHeight || "16")), cut: th.scrollWidth > th.clientWidth + 1 })),
      );
      for (const h of headers) {
        expect(h.cut, `${name} at ${width}: ${h.text}`).toBe(false);
        expect(h.lines, `${name} at ${width}: ${h.text}`).toBeLessThanOrEqual(2);
      }
      for (const box of await page.locator('[data-testid="list-scroll"], [data-testid="campaign-scroll"]').all()) {
        const wide = await box.evaluate((e) => e.scrollWidth > e.clientWidth + 1);
        await expect(box.locator("xpath=following-sibling::*[@data-testid='scroll-cue']"), `${name} at ${width}`).toHaveCount(wide ? 1 : 0);
      }
      if (name === "dashboard") {
        const label = admin.getByTestId("admin-nav").getByText("Review & data");
        expect(await label.evaluate((e) => e.scrollWidth <= e.clientWidth), `sidebar label at ${width}`).toBe(true);
      }
      await shot(page, `${name}-${width}`);
    }
  }
  await admin.setViewportSize({ width: 1440, height: 1000 });
  await viewer.setViewportSize({ width: 1440, height: 1000 });
});

test("screenshots for the gate report", async () => {
  test.setTimeout(120_000);
  const account = data.accounts.find((a) => a.status !== a.ownStatus && data.prospects.filter((p) => p.accountId === a.id).length > 1)!;
  const person = data.prospects.find((p) => p.accountId === account.id)!;
  const shots: [Page, string, string][] = [
    [admin, "/", "dashboard-admin"],
    [viewer, "/", "dashboard-viewer"],
    [admin, "/?campaign=all&cdim=country&ccount=prospect", "dashboard-country-prospects"],
    [viewer, "/accounts?status=Meeting", "accounts-list"],
    [viewer, "/accounts?mode=prospects", "prospects-list"],
    [viewer, `/accounts/${account.id}?prospect=${person.id}`, "account-detail"],
    [viewer, `/accounts/${account.id}?tab=timeline`, "account-timeline"],
    [viewer, "/campaigns", "campaigns"],
    [admin, "/goals", "goals"],
    [admin, "/admin/users", "users-pending"],
    [admin, "/admin/users?tab=all", "users-all"],
    [viewer, "/account/password", "change-password"],
  ];
  for (const [page, url, name] of shots) {
    await page.goto(url, { waitUntil: "networkidle" });
    await shot(page, name);
  }
});
