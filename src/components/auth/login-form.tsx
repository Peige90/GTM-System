"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthMessage, AuthTitle, Field, PrimaryButton, type AuthNotice } from "./ui";
import { postAuth, type AuthCallResult } from "./post-auth";

/** Sign-in messages of the Pen frame "Auth Messages". Wrong email and wrong password share one message. */
function noticeFor(r: Exclude<AuthCallResult, { ok: true }>): AuthNotice {
  // BANNED_USER is the admin plugin's own check; pending and disabled accounts are both banned (PLAN §3.5).
  if (r.code === "ACCOUNT_NOT_ACTIVE" || r.code === "BANNED_USER") return { tone: "amber", title: "Your account is waiting for approval or is turned off.", body: "An admin approves every new account. No email is sent; ask your admin." };
  if (r.code === "TEMP_PASSWORD_EXPIRED") return { tone: "danger", title: "Your temporary password has expired.", body: "It was valid for 24 hours. Ask your admin for a new one." };
  if (r.code === "TEMPORARILY_LOCKED") return { tone: "amber", title: "This email is locked for a while.", body: "Too many wrong passwords. Try again later, or ask your admin." };
  if (r.status === 429) return { tone: "amber", title: "Too many attempts from this network.", body: "Wait a minute, then try again." };
  if (r.status === 401 || r.status === 400) return { tone: "danger", title: "Email or password is incorrect.", body: "Check both and try again." };
  return { tone: "danger", title: r.message };
}

export function LoginForm() {
  const router = useRouter();
  const [notice, setNotice] = useState<AuthNotice | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setNotice(null);
    const result = await postAuth("/sign-in/email", {
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
      rememberMe: true,
    });
    if (result.ok) {
      router.replace("/");
      router.refresh();
      return;
    }
    setPending(false);
    setNotice(noticeFor(result));
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <AuthTitle title="Sign in">Accounts, prospects and campaigns in one place. Sign in to continue.</AuthTitle>
      <AuthMessage notice={notice} />
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required maxLength={128} hint="Forgot your password? Ask your admin for a temporary one." />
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
