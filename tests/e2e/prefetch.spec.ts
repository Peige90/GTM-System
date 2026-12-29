// No link prefetches (29/12, smoke AC-4 navigate p95 1.1 s on production): every page reads the session,
// so each prefetch was a full server render. After a page loads the browser must make no RSC request at
// all, and a sidebar click makes exactly one. Synthetic e2e data only.
import { expect, test, type Page, type Request } from "@playwright/test";
import { ensureSeed, signedInPage } from "./support/app";

let admin: Page;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  await ensureSeed();
  admin = await signedInPage(browser, "admin");
});

test.afterAll(async () => {
  await admin?.context().close();
});

const isRsc = (r: Request) => r.headers()["rsc"] === "1";

test("admin pages with many links make no prefetch request; a sidebar click makes one RSC request", async () => {
  const base = process.env.E2E_BASE_URL!;
  const rsc: string[] = [];
  const on = (r: Request) => { if (isRsc(r)) rsc.push(`${new URL(r.url()).pathname} prefetch=${r.headers()["next-router-prefetch"] ?? "-"}`); };
  admin.on("request", on);
  try {
    for (const [path, marker] of [["/", "dashboard"], ["/accounts", "list-accounts"], ["/campaigns", "campaigns"]] as const) {
      rsc.length = 0;
      await admin.goto(new URL(path, base).toString(), { waitUntil: "load" });
      await admin.getByTestId(marker).waitFor();
      await admin.mouse.move(400, 400);
      await admin.getByTestId("sidebar").locator('a[href="/import"]').hover();
      await admin.waitForTimeout(2500);
      expect(rsc, `after loading ${path}`).toEqual([]);
    }
    rsc.length = 0;
    await admin.getByTestId("sidebar").locator('a[href="/accounts"]').first().click();
    await admin.getByTestId("list-accounts").waitFor();
    await admin.waitForTimeout(1500);
    expect(rsc).toEqual(["/accounts prefetch=-"]);
  } finally {
    admin.off("request", on);
  }
});
