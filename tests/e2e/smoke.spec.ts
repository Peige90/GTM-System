// Smoke: the production build serves the login page, the proxy sends a
// signed-out browser to /login, and the app reaches its database as gtm_app
// (the cron route runs its cleanup). Later gates add the AC-13/14/20/… flows.
import { expect, test } from "@playwright/test";

test("login page renders", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();
});

test("signed-out visit to the dashboard lands on /login", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("the app reaches its database (cron cleanup as gtm_app)", async ({ request }) => {
  expect((await request.get("/api/cron/daily")).status()).toBe(401);
  const ok = await request.get("/api/cron/daily", { headers: { authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  expect(ok.status()).toBe(200);
});
