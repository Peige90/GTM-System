// Browser-side calls to the Better Auth HTTP endpoints. Sign-in and sign-up go
// over HTTP (not a Server Action) so the per-IP rate limit applies.

export type AuthCallResult = { ok: true } | { ok: false; status: number; code?: string; message: string };

export async function postAuth(path: string, body: Record<string, unknown>): Promise<AuthCallResult> {
  let res: Response;
  try {
    res = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, status: 0, message: "Network error. Check your connection and try again." };
  }
  if (res.ok) return { ok: true };
  const data = (await res.json().catch(() => null)) as { code?: string; message?: string } | null;
  if (res.status === 429 && data?.code !== "TEMPORARILY_LOCKED") {
    return { ok: false, status: 429, message: "Too many attempts. Wait a minute and try again." };
  }
  return { ok: false, status: res.status, code: data?.code, message: data?.message ?? "Something went wrong. Try again." };
}

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";

/**
 * Starts the Google redirect flow: the server answers with Google's authorize
 * URL (state and PKCE kept server-side) and the browser goes there. The
 * Remember-me choice travels in `additionalData`; the server turns it into its
 * signed dont_remember cookie. On success the browser is leaving the page.
 */
export async function startGoogleSignIn(rememberMe: boolean): Promise<AuthCallResult> {
  let res: Response;
  try {
    res = await fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/login", disableRedirect: true, additionalData: { rememberMe } }),
      credentials: "same-origin",
    });
  } catch {
    return { ok: false, status: 0, message: "Network error. Check your connection and try again." };
  }
  const data = (await res.json().catch(() => null)) as { url?: unknown; code?: string; message?: string } | null;
  if (res.status === 429) return { ok: false, status: 429, message: "Too many attempts. Wait a minute and try again." };
  if (!res.ok || typeof data?.url !== "string" || !data.url.startsWith(`${GOOGLE_AUTHORIZE}?`)) {
    return { ok: false, status: res.status, code: data?.code, message: "Google sign-in is not available right now. Use your email and password." };
  }
  window.location.assign(data.url);
  return { ok: true };
}
