import type { InputHTMLAttributes, ReactNode } from "react";

// Auth card pieces in the Pen frames "Login", "Register", "Pending Approval",
// "Change Password" and "Auth Messages" (CV tokens, SPEC §5).

export function AuthTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-heading leading-tight">{title}</h1>
      {children && <p className="mt-2 text-ui leading-relaxed text-body">{children}</p>}
    </div>
  );
}

export function Field({ label, hint, ...input }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-meta font-semibold text-forest">{label}</span>
      <input
        {...input}
        className="w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-ui text-forest outline-none placeholder:text-cool-gray focus:border-leaf-soft focus:bg-white focus:ring-2 focus:ring-mint-line"
      />
      {hint && <span className="mt-1.5 block text-2xs text-cool-gray">{hint}</span>}
    </label>
  );
}

export function PrimaryButton({ children, pending }: { children: ReactNode; pending?: boolean }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-xl bg-neon px-4 py-3 text-ui font-semibold text-forest transition hover:brightness-95 disabled:opacity-60"
    >
      {children}
    </button>
  );
}

export type AuthNotice = { tone: "danger" | "amber" | "mint"; title: string; body?: string };

const TONES = {
  danger: "border-danger-line bg-danger-bg text-danger",
  amber: "border-amber-bg bg-amber-bg text-amber",
  mint: "border-mint-line bg-mint text-leaf",
} as const;

/** Message above the form (Pen frame "Auth Messages"): a bold line and a hint. */
export function AuthMessage({ notice }: { notice: AuthNotice | null }) {
  if (!notice) return null;
  return (
    <div role={notice.tone === "mint" ? "status" : "alert"} data-testid="auth-message" className={`rounded-xl border px-4 py-3 ${TONES[notice.tone]}`}>
      <p className="text-meta font-semibold">{notice.title}</p>
      {notice.body && <p className="mt-0.5 text-2xs text-body">{notice.body}</p>}
    </div>
  );
}

export function FormError({ message }: { message: string | null | undefined }) {
  return <AuthMessage notice={message ? { tone: "danger", title: message } : null} />;
}
