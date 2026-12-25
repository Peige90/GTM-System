// H1 (review G-R): a search term never reaches the server log, neither when it
// is rejected (NUL) nor when the database refuses the query mid-render.
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { findLeaks, MARKERS } from "../support/pii-canary";
import { ensureSeed, owner, signedInPage } from "./support/app";

test("a failing page render logs a code, never the search text", async ({ browser }) => {
  test.setTimeout(60_000);
  await ensureSeed();
  const page = await signedInPage(browser, "viewer");
  const q = encodeURIComponent(MARKERS[2]);
  await page.goto(`/accounts?q=${q}%00`);
  await expect(page.getByText("This list address has filters the app does not understand.")).toBeVisible();
  await owner.query("REVOKE SELECT ON gtm.accounts FROM gtm_app");
  try {
    await page.goto(`/accounts?q=${q}`);
    await page.goto(`/accounts?mode=prospects&q=${encodeURIComponent(MARKERS[0])}`);
    await expect.poll(async () => readFile(process.env.E2E_SERVER_LOG!, "utf8")).toContain('"code":"42501"');
  } finally {
    await owner.query("GRANT SELECT ON gtm.accounts TO gtm_app");
  }
  const log = await readFile(process.env.E2E_SERVER_LOG!, "utf8");
  expect(findLeaks("server log", log)).toEqual([]);
  expect(log).not.toContain("Failed query");
  await page.context().close();
});
