"use client";

import Link from "@/components/app-link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { AuthMessage, AuthTitle, Field, GoogleButton, OrDivider, PrimaryButton, RememberMe, type AuthNotice } from "./ui";
import { postAuth, startGoogleSignIn, type AuthCallResult } from "./post-auth";

const NOT_ACTIVE: AuthNotice = { tone: "amber", title: "Your account is waiting for approval or is turned off.", body: "An admin approves every new account. No email is sent; ask your admin." };
const TEMP_EXPIRED: AuthNotice = { tone: "danger", title: "Your temporary password has expired.", body: "It was valid for 24 hours. Ask your admin for a new one." };

/** Sign-in messages of the Pen frame "Auth Messages". Wrong email and wrong password share one message. */
function noticeFor(r: Exclude<AuthCallResult, { ok: true }>): AuthNotice {
  // BANNED_USER is the admin plugin's own check; pending and disabled accounts are both banned (PLAN §3.5).
  if (r.code === "ACCOUNT_NOT_ACTIVE" || r.code === "BANNED_USER") return NOT_ACTIVE;
  if (r.code === "TEMP_PASSWORD_EXPIRED") return TEMP_EXPIRED;
  if (r.code === "TEMPORARILY_LOCKED") return { tone: "amber", title: "This email is locked for a while.", body: "Too many wrong passwords. Try again later, or ask your admin." };
  if (r.status === 429) return { tone: "amber", title: "Too many attempts from this network.", body: "Wait a minute, then try again." };
  if (r.status === 401 || r.status === 400) return { tone: "danger", title: "Email or password is incorrect.", body: "Check both and try again." };
  return { tone: "danger", title: r.message };
}

/**
 * The `error` code Better Auth puts on /login after a Google round trip. Only
 * known codes get their own text; the description it also sends is never shown.
 */
export function googleNotice(code: string): AuthNotice {
  if (code === "ACCOUNT_NOT_ACTIVE" || code === "BANNED_USER") return NOT_ACTIVE;
  if (code === "TEMP_PASSWORD_EXPIRED") return TEMP_EXPIRED;
  if (code === "REGISTRATION_PAUSED") return { tone: "amber", title: "We're not taking new requests right now.", body: "Many people are already waiting for approval. Try again later." };
  if (code === "GOOGLE_EMAIL_NOT_VERIFIED" || code === "account_not_linked" || code === "email_not_verified") {
    return { tone: "danger", title: "Google has not verified this email address.", body: "Use a Google account with a verified email, or sign in with your password." };
  }
  return { tone: "danger", title: "Google sign-in did not finish.", body: "Try again, or sign in with your email and password." };
}

export function LoginForm({ google, errorCode }: { google: boolean; errorCode: string | null }) {
  const router = useRouter();
  const [notice, setNotice] = useState<AuthNotice | null>(() => (errorCode ? googleNotice(errorCode) : null));
  const [pending, setPending] = useState(false);

  // The message stays on screen; a reload should not show it again.
  useEffect(() => {
    if (errorCode) router.replace("/login");
  }, [errorCode, router]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setNotice(null);
    const result = await postAuth("/sign-in/email", {
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
      rememberMe: form.get("rememberMe") === "on",
    });
    if (result.ok) {
      router.replace("/");
      router.refresh();
      return;
    }
    setPending(false);
    setNotice(noticeFor(result));
  }

  async function onGoogle(e: MouseEvent<HTMLButtonElement>) {
    const box = e.currentTarget.form?.elements.namedItem("rememberMe");
    const rememberMe = box instanceof HTMLInputElement ? box.checked : true;
    setPending(true);
    setNotice(null);
    const result = await startGoogleSignIn(rememberMe);
    if (result.ok) return;
    setPending(false);
    setNotice(noticeFor(result));
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <AuthTitle title="Sign in">Accounts, prospects and campaigns in one place. Sign in to continue.</AuthTitle>
      <AuthMessage notice={notice} />
      {google && (
        <>
          <GoogleButton label="Sign in with Google" pending={pending} onClick={onGoogle} />
          <OrDivider />
        </>
      )}
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required maxLength={128} hint="Forgot your password? Ask your admin for a temporary one." />
      <RememberMe />
      <PrimaryButton pending={pending}>{pending ? "Signing in…" : "Sign in"}</PrimaryButton>
      <p className="text-center text-meta text-cool-gray">
        New here?{" "}
        <Link href="/register" className="font-semibold text-leaf-soft hover:underline">
          Register
        </Link>
      </p>
    </form>
  );
}
