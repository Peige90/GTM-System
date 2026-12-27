// AC-13 (local): register → pending cannot sign in → approved can → disabled is
// pushed out on the next click. AC-14: auth card uses the CV tokens.
import { expect, test } from "@playwright/test";
import { adminSql, freshContext, newCredentials, register, shot, signIn } from "./support/app";

test("signed-out visitors are sent to /login from every page", async ({ page }) => {
  for (const path of ["/", "/accounts", "/accounts/00000000-0000-4000-8000-000000000000", "/campaigns", "/goals", "/admin/users", "/account/password"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login$/);
  }
});

test("a forged session cookie opens nothing", async ({ browser }) => {
  const ctx = await freshContext(browser);
  await ctx.addCookies([{ name: "better-auth.session_token", value: "forged.value", url: process.env.E2E_BASE_URL! }]);
  const page = await ctx.newPage();
  await page.goto("/accounts");
  await expect(page).toHaveURL(/\/login$/);
  await ctx.close();
});

test("AC-13: register, wait, get approved, sign in, get disabled", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  const c = newCredentials("Nina New");
  await register(page, c);
  await expect(page.getByRole("heading", { name: "Waiting for approval" })).toBeVisible();
  await shot(page, "auth-pending");

  await signIn(page, c);
  await expect(page.getByTestId("auth-message")).toContainText("waiting for approval");
  await expect(page).toHaveURL(/\/login$/);
  await shot(page, "auth-login-not-active");

  await adminSql.approve(c.email);
  await signIn(page, c);
  await expect(page.getByTestId("dashboard")).toBeVisible();

  await adminSql.disable(c.email);
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page, c);
  await expect(page.getByTestId("auth-message")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await ctx.close();
});

test("wrong password shows one message that does not say which part is wrong", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await signIn(page, newCredentials("Nobody Here"));
  await expect(page.getByTestId("auth-message")).toContainText("Email or password is incorrect.");
  await ctx.close();
});

test("AC-14: auth pages use the CV tokens", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await page.goto("/login");
  const card = page.getByTestId("auth-card");
  await expect(card).toHaveCSS("border-radius", "28px");
  await expect(card).toHaveCSS("border-color", "rgb(221, 230, 227)");
  await expect(page.locator("html")).toHaveCSS("background-color", "rgb(249, 251, 250)");
  const title = page.getByRole("heading", { name: "Sign in" });
  await expect(title).toHaveCSS("font-family", /Source Serif 4/);
  await expect(title).toHaveCSS("color", "rgb(0, 30, 43)");
  const button = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(button).toHaveCSS("background-color", "rgb(61, 186, 126)");
  // Forest on neon (review design 1): white was 2.5:1.
  await expect(button).toHaveCSS("color", "rgb(0, 30, 43)");
  await expect(button).toHaveCSS("border-radius", "12px");
  await expect(button).toHaveCSS("font-family", /Inter/);
  const eyebrow = card.getByText("GTM System");
  await expect(eyebrow).toHaveCSS("text-transform", "uppercase");
  await expect(eyebrow).toHaveCSS("letter-spacing", "1.6px");
  await expect(eyebrow).toHaveCSS("font-size", "11px");
  await shot(page, "auth-login");
  await page.goto("/register");
  await shot(page, "auth-register");
  await ctx.close();
});
