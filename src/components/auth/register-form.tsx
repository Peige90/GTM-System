"use client";

import Link from "@/components/app-link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthMessage, AuthTitle, Field, GoogleButton, OrDivider, PrimaryButton, type AuthNotice } from "./ui";
import { postAuth, startGoogleSignIn, type AuthCallResult } from "./post-auth";

const MIN = 12;
const MAX = 128;

/** Registration messages of the Pen frame "Auth Messages". */
function noticeFor(r: Exclude<AuthCallResult, { ok: true }>): AuthNotice {
  if (r.code === "REGISTRATION_PAUSED") return { tone: "amber", title: "We're not taking new requests right now.", body: "Many people are already waiting for approval. Try again later." };
  if (r.status === 429) return { tone: "amber", title: "Too many requests from this network.", body: "Wait 10 minutes, then try again." };
  if (r.code === "USER_ALREADY_EXISTS" || r.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || r.status === 422) {
    return { tone: "danger", title: "An account with this email already exists.", body: "Sign in instead, or ask your admin if you can't." };
  }
  if (r.code === "PASSWORD_TOO_SHORT") return { tone: "danger", title: `Use at least ${MIN} characters.`, body: "Longer is better; a short sentence works well." };
  return { tone: "danger", title: r.message };
}

export function RegisterForm({ google }: { google: boolean }) {
  const router = useRouter();
  const [notice, setNotice] = useState<AuthNotice | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password.length < MIN) {
      setNotice({ tone: "danger", title: `Use at least ${MIN} characters.`, body: "Longer is better; a short sentence works well." });
      return;
    }
    setPending(true);
    setNotice(null);
    const result = await postAuth("/sign-up/email", {
      name: String(form.get("name") ?? "").trim(),
      email: String(form.get("email") ?? "").trim(),
      password,
    });
    if (result.ok) {
      router.push("/pending");
      return;
    }
    setPending(false);
    setNotice(noticeFor(result));
  }

  // A new Google account is pending too: the callback lands on /login with the waiting-for-approval message.
  async function onGoogle() {
    setPending(true);
    setNotice(null);
    const result = await startGoogleSignIn(true);
    if (result.ok) return;
    setPending(false);
    setNotice(noticeFor(result));
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <AuthTitle title="Request access">Fill in your details to request access. An admin approves every account before you can sign in.</AuthTitle>
      <AuthMessage notice={notice} />
      {google && (
        <>
          <GoogleButton label="Sign up with Google" pending={pending} onClick={onGoogle} />
          <OrDivider />
        </>
      )}
      <Field label="Full name" name="name" autoComplete="name" required maxLength={100} />
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={MIN} maxLength={MAX} hint={`At least ${MIN} characters`} />
      <PrimaryButton pending={pending}>{pending ? "Sending…" : "Request access"}</PrimaryButton>
      <p className="text-center text-meta text-cool-gray">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-leaf-soft hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
