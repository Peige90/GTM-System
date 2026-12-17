import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { changePasswordAction } from "@/server/actions/account";
import { requireUser } from "@/server/auth/guards";

export default async function ChangePasswordPage() {
  const actor = await requireUser({ allowPasswordChange: true });
  return (
    <section className="max-w-[420px]">
      <p className="eyebrow text-cool-gray">Account</p>
      <h1 className="mb-6 text-heading">Change password</h1>
      <ChangePasswordForm action={changePasswordAction} required={actor.mustChangePassword} />
    </section>
  );
}
