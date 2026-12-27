// Google sign-in and Remember me on the login page (user decision 27/12). The
// main server has fake GOOGLE_CLIENT_ID/SECRET, the second one (E2E_NO_GOOGLE_URL)
// none. The browser is stopped at accounts.google.com: nothing reaches Google.
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext } from "@playwright/test";
import { SESSION_EXPIRES_IN_S } from "../../src/server/auth/policy";
import { adminSql, freshContext, newCredentials, register, shot } from "./support/app";

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";

async function stubGoogle(ctx: BrowserContext): Promise<string[]> {
  const seen: string[] = [];
  await ctx.route("https://accounts.google.com/**", async (route) => {
    seen.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/html", body: "<p>google stub</p>" });
  });
  return seen;
}

test("login: Sign in with Google is shown when configured, Remember me is ticked by default", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Remember me/ })).toBeChecked();
  await shot(page, "auth-login-google");
  await page.goto("/register");
  await expect(page.getByRole("button", { name: "Sign up with Google" })).toBeVisible();
  await ctx.close();
});

test("login without GOOGLE_CLIENT_ID/SECRET: no Google button, the endpoint answers 404", async ({ browser }) => {
  const other = process.env.E2E_NO_GOOGLE_URL!;
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await page.goto(`${other}/login`);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Google/ })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Remember me/ })).toBeChecked();
  await page.goto(`${other}/register`);
  await expect(page.getByRole("button", { name: /Google/ })).toHaveCount(0);
  const res = await page.request.post(`${other}/api/auth/sign-in/social`, {
    headers: { origin: other },
    data: { provider: "google", callbackURL: "/", errorCallbackURL: "/login", disableRedirect: true },
  });
  expect(res.status()).toBe(404);
  await ctx.close();
});

for (const remember of [true, false]) {
  test(`the Google button goes to Google's authorize page (Remember me ${remember ? "ticked" : "unticked"})`, async ({ browser }) => {
    const ctx = await freshContext(browser);
    const seen = await stubGoogle(ctx);
    const page = await ctx.newPage();
    const violations: string[] = [];
    page.on("console", (m) => /Content Security Policy/i.test(m.text()) && violations.push(m.text()));
    await page.goto("/login");
    if (!remember) await page.getByRole("checkbox", { name: /Remember me/ }).uncheck();
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    await expect(page.getByText("google stub")).toBeVisible();
    const url = new URL(seen[0]!);
    expect(url.origin + url.pathname).toBe(GOOGLE_AUTHORIZE);
    expect(url.searchParams.get("redirect_uri")).toBe(`${process.env.E2E_BASE_URL}/api/auth/callback/google`);
    expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const cookies = await ctx.cookies(process.env.E2E_BASE_URL);
    const dontRemember = cookies.find((c) => c.name === "better-auth.dont_remember");
    if (remember) expect(dontRemember).toBeUndefined();
    else expect(dontRemember).toMatchObject({ httpOnly: true, expires: -1 });
    expect(violations).toEqual([]);
    await ctx.close();
  });
}

test("Remember me on email sign-in: ticked → 30-day cookie, unticked → cookie ends with the browser session", async ({ browser }) => {
  const c = newCredentials("Remy Remember");
  const setup = await freshContext(browser);
  await register(await setup.newPage(), c);
  await adminSql.approve(c.email);
  await setup.close();
  for (const remember of [true, false]) {
    const ctx = await freshContext(browser);
    const page = await ctx.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(c.email);
    await page.getByLabel("Password").fill(c.password);
    if (!remember) await page.getByRole("checkbox", { name: /Remember me/ }).uncheck();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByTestId("dashboard")).toBeVisible();
    const session = (await ctx.cookies()).find((k) => k.name === "better-auth.session_token")!;
    if (remember) expect(Math.abs(session.expires - (Date.now() / 1000 + SESSION_EXPIRES_IN_S))).toBeLessThan(120);
    else expect(session.expires).toBe(-1);
    await ctx.close();
  }
});

test("a Google error code on /login shows a fixed message and is removed from the address", async ({ browser }) => {
  const ctx = await freshContext(browser);
  const page = await ctx.newPage();
  await page.goto("/login?error=GOOGLE_EMAIL_NOT_VERIFIED&error_description=%3Cb%3Einjected%3C%2Fb%3E");
  await expect(page.getByTestId("auth-message")).toContainText("Google has not verified this email address.");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("injected")).toHaveCount(0);
  await page.goto("/login?error=ACCOUNT_NOT_ACTIVE");
  await expect(page.getByTestId("auth-message")).toContainText("waiting for approval");
  await ctx.close();
});

test("the Google client secret never reaches the browser or the server log", async ({ browser }) => {
  const secret = process.env.E2E_GOOGLE_CLIENT_SECRET!;
  const ctx = await freshContext(browser);
  await stubGoogle(ctx);
  const page = await ctx.newPage();
  const bodies: string[] = [];
  page.on("response", async (r) => {
    if (r.url().startsWith(process.env.E2E_BASE_URL!)) bodies.push(await r.text().catch(() => ""));
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(page.getByText("google stub")).toBeVisible();
  expect(bodies.length).toBeGreaterThan(0);
  expect(bodies.some((b) => b.includes(secret))).toBe(false);
  expect(await readFile(process.env.E2E_SERVER_LOG!, "utf8")).not.toContain(secret);
  await ctx.close();
});
