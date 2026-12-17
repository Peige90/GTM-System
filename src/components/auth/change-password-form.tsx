"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import type { ActionResult } from "@/server/actions/wrap";
import { FormError, Field, PrimaryButton } from "./ui";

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
    return <p className="rounded-lg border border-mint-line bg-mint px-3 py-2 text-meta text-leaf">Password changed.</p>;
  }
  return (
    <form action={formAction} className="space-y-4">
      {required && (
        <p className="rounded-lg bg-amber-bg px-3 py-2 text-meta text-amber">
          You signed in with a temporary password. Choose a new password to continue.
        </p>
      )}
      <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} />
      <Field label="New password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
      <Field label="Confirm new password" name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
      <FormError message={state && !state.ok ? state.error : null} />
      <PrimaryButton pending={pending}>{pending ? "Saving…" : "Change password"}</PrimaryButton>
    </form>
  );
}
