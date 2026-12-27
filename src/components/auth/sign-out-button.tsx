"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { clearExportHandoff } from "../export/handoff";
import { postAuth } from "./post-auth";

export function SignOutButton({ tone = "light" }: { tone?: "light" | "dark" }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        clearExportHandoff();
        await postAuth("/sign-out", {});
        router.replace("/login");
        router.refresh();
      }}
      className={
        tone === "dark"
          ? "rounded-lg border border-white/20 px-2 py-1 text-2xs font-medium text-white hover:bg-white/10 disabled:opacity-60"
          : "rounded-xl border border-line px-3 py-1.5 text-meta font-medium text-forest hover:bg-admin-bg disabled:opacity-60"
      }
    >
      Sign out
    </button>
  );
}
