"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postAuth } from "./post-auth";

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        await postAuth("/sign-out", {});
        router.replace("/login");
        router.refresh();
      }}
      className="rounded-xl border border-line px-3 py-1.5 text-meta font-medium text-forest hover:bg-admin-bg disabled:opacity-60"
    >
      Sign out
    </button>
  );
}
