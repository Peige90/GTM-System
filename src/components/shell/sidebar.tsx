// Forest sidebar (PLAN M5.2, Pen frame "Sidebar"): Dashboard, Accounts,
// Campaigns for everyone; the Administration group only for admins.
import Link from "@/components/app-link";
import { Suspense } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { requireUser } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { sidebarCounts } from "@/server/queries/meta";
import { initials } from "../ui/format";
import { Icon, type IconName } from "../ui/icons";
import { NavLink } from "./nav-link";

function Item({ icon, label, badge }: { icon: IconName; label: string; badge?: number }) {
  return (
    <>
      <Icon name={icon} />
      <span className="min-w-0 flex-1 truncate whitespace-nowrap">{label}</span>
      {badge ? <span className="rounded-lg bg-neon px-1.5 text-2xs font-semibold leading-5 text-forest">{badge}</span> : null}
    </>
  );
}

async function SidebarNav() {
  const actor = await requireUser({ allowPasswordChange: true });
  const counts = actor.role === "admin" ? await sidebarCounts(readCtx(actor)) : null;
  return (
    <>
      <nav aria-label="Main" className="mt-8 space-y-1">
        <NavLink href="/" exact>
          <Item icon="dashboard" label="Dashboard" />
        </NavLink>
        <NavLink href="/accounts">
          <Item icon="accounts" label="Accounts" />
        </NavLink>
        <NavLink href="/campaigns">
          <Item icon="campaigns" label="Campaigns" />
        </NavLink>
      </nav>
      {counts && (
        <nav aria-label="Administration" data-testid="admin-nav" className="mt-4 space-y-1 border-t border-white/10 pt-3">
          <p className="eyebrow px-3 pb-1 text-white/70">Administration</p>
          <NavLink href="/import">
            <Item icon="import" label="Import" />
          </NavLink>
          <NavLink href="/review">
            <Item icon="review" label="Review & data" badge={counts.pendingReviews} />
          </NavLink>
          <NavLink href="/goals">
            <Item icon="goals" label="Goals" />
          </NavLink>
          <NavLink href="/export">
            <Item icon="export" label="Export" />
          </NavLink>
          <NavLink href="/admin/users">
            <Item icon="users" label="Users" badge={counts.pendingUsers} />
          </NavLink>
        </nav>
      )}
      <div className="mt-auto rounded-2xl bg-white/[0.07] p-3">
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-full bg-neon text-meta font-semibold text-forest">{initials(actor.name)}</span>
          <div className="min-w-0 leading-tight">
            <p className="truncate text-meta font-medium text-white">{actor.name}</p>
            <p className="text-2xs text-white/75">{actor.role === "admin" ? "Admin" : "Viewer"}</p>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <Link href="/account/password" className="text-2xs font-medium text-white/75 hover:text-white hover:underline">
            Change password
          </Link>
          <SignOutButton tone="dark" />
        </div>
      </div>
    </>
  );
}

export function Sidebar() {
  return (
    <aside data-testid="sidebar" className="on-dark sticky top-0 flex h-dvh w-[232px] shrink-0 flex-col bg-sidebar px-4 py-7 text-white">
      <Link href="/" className="px-2 leading-tight">
        <span className="eyebrow block text-white/70">GTM System</span>
        <span className="font-serif text-card-title text-white">Pipeline</span>
      </Link>
      <Suspense fallback={<div className="mt-8 h-32" />}>
        <SidebarNav />
      </Suspense>
    </aside>
  );
}
