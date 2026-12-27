// E2E support (G-R): seeds the synthetic dataset through the owner connection
// of the throwaway database, and plays the admin service (approve, disable,
// promote) in SQL until services/users.ts exists (G4). Synthetic data only.
import { randomBytes, randomInt } from "node:crypto";
import path from "node:path";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";
import { seedGoals } from "../../../scripts/lib/seed-goals-core";
import { generateDataset, type SyntheticDataset } from "../../../scripts/lib/synthetic/dataset";
import { assertSeedableDatabase, loadDataset } from "../../../scripts/lib/synthetic/load";
import { systemClock, today } from "../../../src/domain/time";

const ownerUrl = process.env.E2E_OWNER_URL;
if (!ownerUrl) throw new Error("E2E_OWNER_URL is not set: run e2e through `pnpm test:e2e`.");
export const owner = new Pool({ connectionString: ownerUrl, max: 2 });

export const TODAY = today(systemClock, "Asia/Ho_Chi_Minh");

/** Loads the synthetic dataset for today's date once; later calls only regenerate the same dataset in memory. */
export async function ensureSeed(): Promise<SyntheticDataset> {
  const dataset = generateDataset({ today: TODAY });
  const { rows } = await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM gtm.accounts");
  if (rows[0]!.n > 0) return dataset;
  const c = await owner.connect();
  try {
    await c.query("BEGIN");
    await assertSeedableDatabase(c);
    await loadDataset(c, dataset);
    await seedGoals(c, Number(TODAY.slice(0, 4)));
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  await owner.query("ANALYZE");
  return dataset;
}

/** Same statements services/users.ts will run for these actions (PLAN §3.5). */
export const adminSql = {
  approve: (email: string) => owner.query("UPDATE gtm.auth_user SET status = 'approved', banned = false, ban_reason = NULL WHERE email = $1", [email]),
  makeAdmin: (email: string) => owner.query("UPDATE gtm.auth_user SET role = 'admin' WHERE email = $1", [email]),
  disable: (email: string) => owner.query("UPDATE gtm.auth_user SET status = 'disabled', banned = true, ban_reason = 'disabled' WHERE email = $1", [email]),
};

/** A browser with its own client IP, so the per-IP rate limits of one test never affect another. */
export async function freshContext(browser: Browser): Promise<BrowserContext> {
  const ip = `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${randomInt(1, 250)}`;
  return browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip }, viewport: { width: 1440, height: 1000 } });
}

export type Credentials = { name: string; email: string; password: string };
export function newCredentials(name: string): Credentials {
  return { name, email: `${name.toLowerCase().replace(/\s+/g, "-")}-${randomBytes(3).toString("hex")}@example.test`, password: `Pw-${randomBytes(12).toString("hex")}` };
}

export async function register(page: Page, c: Credentials): Promise<void> {
  await page.goto("/register");
  await page.getByLabel("Full name").fill(c.name);
  await page.getByLabel("Email").fill(c.email);
  await page.getByLabel("Password").fill(c.password);
  await page.getByRole("button", { name: "Request access" }).click();
  await expect(page).toHaveURL(/\/pending$/);
}

export async function signIn(page: Page, c: Credentials): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(c.email);
  await page.getByLabel("Password").fill(c.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** A signed-in page for a new approved user of the given role. */
export async function signedInPage(browser: Browser, role: "admin" | "viewer"): Promise<Page> {
  const page = await (await freshContext(browser)).newPage();
  const c = newCredentials(role === "admin" ? "Avery Admin" : "Vera Viewer");
  await register(page, c);
  await adminSql.approve(c.email);
  if (role === "admin") await adminSql.makeAdmin(c.email);
  await signIn(page, c);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  return page;
}

/** Full-page screenshot kept for the gate report (test-results/ is git-ignored). */
export async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.resolve("test-results/screens", `${name}.png`), fullPage: true });
}

export const number = (s: string | null) => Number((s ?? "").replace(/[^\d]/g, ""));
