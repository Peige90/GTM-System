import type { InputHTMLAttributes, MouseEvent, ReactNode } from "react";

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

/** "Sign in with Google" (no Pen frame has it: the secondary-button style of the auth card, Google's "G" mark). */
export function GoogleButton({ label, pending, onClick }: { label: string; pending?: boolean; onClick: (e: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button
      type="button"
      disabled={pending}
      onClick={onClick}
      className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-line bg-white px-4 py-2.5 text-ui font-semibold text-forest transition hover:bg-admin-bg disabled:opacity-60"
    >
      <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
        <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
      </svg>
      {label}
    </button>
  );
}

export function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-2xs text-cool-gray" aria-hidden>
      <span className="h-px flex-1 bg-line" />
      or
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

/** "Remember me", ticked by default (user decision 27/12): 30 days on this device; unticked, until the browser closes. */
export function RememberMe() {
  return (
    <label className="flex items-start gap-2.5">
      <input type="checkbox" name="rememberMe" defaultChecked className="mt-0.5 size-4 shrink-0 accent-neon" />
      <span>
        <span className="block text-meta font-semibold text-forest">Remember me</span>
        <span className="block text-2xs text-cool-gray">Stay signed in for 30 days on this device.</span>
      </span>
    </label>
  );
}
