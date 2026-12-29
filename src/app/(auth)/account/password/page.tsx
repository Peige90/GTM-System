import Link from "@/components/app-link";
import { Suspense } from "react";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { changePasswordAction } from "@/server/actions/account";
import { requireUser } from "@/server/auth/guards";

// Pen frame "Change Password": the auth card, also when the password change is
// forced by a temporary password. The guard reads the session per request.
async function ChangePassword() {
  const actor = await requireUser({ allowPasswordChange: true });
  return (
    <>
      <ChangePasswordForm action={changePasswordAction} required={actor.mustChangePassword} />
      {!actor.mustChangePassword && (
        <Link href="/" className="mt-4 block text-center text-meta font-medium text-leaf-soft hover:underline">
          Back to the dashboard
        </Link>
      )}
    </>
  );
}

export default function ChangePasswordPage() {
  return (
    <Suspense fallback={<p className="text-meta text-cool-gray">Loading…</p>}>
      <ChangePassword />
    </Suspense>
  );
}
