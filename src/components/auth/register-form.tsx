"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormError, Field, PrimaryButton } from "./ui";
import { postAuth } from "./post-auth";

const MIN = 12;
const MAX = 128;

export function RegisterForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirmPassword") ?? "")) {
      setError("The passwords do not match.");
      return;
    }
    setPending(true);
    setError(null);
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
    setError(result.message);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <h1 className="text-card-title font-semibold">Create an account</h1>
      <Field label="Name" name="name" autoComplete="name" required maxLength={100} />
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="new-password" required minLength={MIN} maxLength={MAX} />
      <Field label="Confirm password" name="confirmPassword" type="password" autoComplete="new-password" required minLength={MIN} maxLength={MAX} />
      <p className="text-meta text-cool-gray">At least {MIN} characters. An admin approves new accounts before you can sign in.</p>
      <FormError message={error} />
      <PrimaryButton pending={pending}>{pending ? "Creating…" : "Register"}</PrimaryButton>
      <p className="text-center text-meta text-cool-gray">
        Have an account?{" "}
        <Link href="/login" className="font-medium text-leaf hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
