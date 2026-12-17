"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormError, Field, PrimaryButton } from "./ui";
import { postAuth } from "./post-auth";

export function LoginForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setError(null);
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
    // Wrong email and wrong password share one message.
    setError(result.status === 401 || result.status === 400 ? "Invalid email or password." : result.message);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <h1 className="text-card-title font-semibold">Sign in</h1>
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required maxLength={128} />
      <FormError message={error} />
      <PrimaryButton pending={pending}>{pending ? "Signing in…" : "Sign in"}</PrimaryButton>
      <p className="text-center text-meta text-cool-gray">
        No account?{" "}
        <Link href="/register" className="font-medium text-leaf hover:underline">
          Register
        </Link>
      </p>
    </form>
  );
}
