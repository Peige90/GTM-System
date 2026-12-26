// H1 (review G-R) + user decision 26/12: a search term never reaches the server
// log or a URL, neither when it is rejected (NUL) nor when the database refuses
// the query; the search runs by POST (Server Action).
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { findLeaks, MARKERS } from "../support/pii-canary";
import { ensureSeed, owner, signedInPage } from "./support/app";

test("a failing search logs a code, never the search text; the text is never in a URL", async ({ browser }) => {
  test.setTimeout(60_000);
  await ensureSeed();
  const page = await signedInPage(browser, "viewer");
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto("/accounts");
  // A NUL in the search is refused by the filter schema (400), not run.
  await page.getByTestId("list-search").fill(`${MARKERS[2]}\u0000`);
  await page.getByTestId("list-search").press("Enter");
  await expect(page.getByText("The search could not run.")).toBeVisible();
  await owner.query("REVOKE SELECT ON gtm.accounts FROM gtm_app");
  try {
    await page.getByTestId("list-search").fill(MARKERS[0]);
    await page.getByTestId("list-search").press("Enter");
    await expect.poll(async () => readFile(process.env.E2E_SERVER_LOG!, "utf8")).toContain('"code":"42501"');
  } finally {
    await owner.query("GRANT SELECT ON gtm.accounts TO gtm_app");
  }
  const log = await readFile(process.env.E2E_SERVER_LOG!, "utf8");
  expect(findLeaks("server log", log)).toEqual([]);
  expect(log).not.toContain("Failed query");
  expect(findLeaks("request urls", requests.join("\n"))).toEqual([]);
  await page.context().close();
});
