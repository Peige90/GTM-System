import Link from "next/link";
import { SignOutButton } from "@/components/auth/sign-out-button";

// Static shell only. Layouts do not re-run on client navigation, so every
// page.tsx under (app) calls requireUser()/requireAdmin() itself.
// Every page here reads the session at request time, so navigations into the
// group cannot be instant; opt out of the dev-time instant-navigation check.
export const instant = false;

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="min-h-dvh bg-paper">
      <header className="flex items-center justify-between border-b border-line bg-white px-8 py-4">
        <Link href="/" className="leading-tight">
          <span className="eyebrow block text-forest">GTM System</span>
          <span className="font-serif text-row-title text-forest">Pipeline</span>
        </Link>
        <nav className="flex items-center gap-3">
          <Link href="/account/password" className="text-meta font-medium text-leaf hover:underline">
            Change password
          </Link>
          <SignOutButton />
        </nav>
      </header>
      <main className="px-8 py-10">{children}</main>
    </div>
  );
}
