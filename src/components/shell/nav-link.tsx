"use client";

import Link from "@/components/app-link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Sidebar link; highlighted when the current path is this section. */
export function NavLink({ href, children, exact = false }: { href: string; children: ReactNode; exact?: boolean }) {
  const path = usePathname();
  const active = exact ? path === href : path === href || path.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex items-center gap-3 rounded-xl px-3 py-2 text-ui transition ${active ? "bg-white/[0.11] font-medium text-white" : "text-white/85 hover:bg-white/[0.07] hover:text-white"}`}
    >
      {children}
    </Link>
  );
}
