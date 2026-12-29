import Link from "@/components/app-link";
import { AuthTitle } from "@/components/auth/ui";

// Public page: no guard (registry: public).
export default function PendingPage() {
  return (
    <div className="space-y-5">
      <span className="flex size-11 items-center justify-center rounded-xl bg-mint text-leaf-soft" aria-hidden>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
          <path d="M6 3h12M6 21h12M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9s10 4 10 9" />
        </svg>
      </span>
      <AuthTitle title="Waiting for approval">Your request was sent. An admin approves every new account; there is no email, so ask your admin to approve it.</AuthTitle>
      <div className="rounded-xl border border-line bg-paper px-4 py-3">
        <p className="text-meta font-semibold text-forest">You can&apos;t sign in yet</p>
        <p className="mt-0.5 text-2xs text-cool-gray">Ask your admin to approve your account, then sign in again.</p>
      </div>
      <Link href="/login" className="block rounded-xl border border-line px-4 py-2.5 text-center text-ui font-semibold text-forest hover:bg-admin-bg">
        Back to sign in
      </Link>
    </div>
  );
}
