"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import type { ActionResult } from "@/server/actions/wrap";
import { AuthMessage, AuthTitle, FormError, Field, PrimaryButton } from "./ui";

type Props = {
  action: (prev: unknown, formData: FormData) => Promise<ActionResult<{ changed: true }>>;
  required: boolean;
};

export function ChangePasswordForm({ action, required }: Props) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(action, null);
  const changed = state?.ok === true;
  useEffect(() => {
    if (!changed) return;
    router.replace("/");
    router.refresh();
  }, [changed, router]);
  if (changed) {
    return <AuthMessage notice={{ tone: "mint", title: "Password changed." }} />;
  }
  return (
    <form action={formAction} className="space-y-4">
      {required ? (
        <AuthTitle title="Set a new password">You signed in with a temporary password. Choose a new one to continue.</AuthTitle>
      ) : (
        <AuthTitle title="Change password">Enter your current password, then the new one.</AuthTitle>
      )}
      <FormError message={state && !state.ok ? state.error : null} />
      <Field label={required ? "Temporary password" : "Current password"} name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} />
      <Field label="New password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
      <Field label="Confirm new password" name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} hint="At least 12 characters. Other sessions are signed out." />
      <PrimaryButton pending={pending}>{pending ? "Saving…" : required ? "Save and continue" : "Change password"}</PrimaryButton>
    </form>
  );
}
