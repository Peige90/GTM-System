"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { withParams } from "../links";

export type CampaignChoice = { value: string; label: string };

/** Dashboard campaign selector (SPEC §3.2 "Chọn campaign"): applies to every section but the goals strip. */
export function CampaignSelector({ value, choices, query }: { value: string; choices: CampaignChoice[]; query: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <label className="inline-flex items-center gap-2">
      <span className="sr-only">Campaign</span>
      <select
        data-testid="campaign-selector"
        value={value}
        disabled={pending}
        onChange={(e) => start(() => router.push(withParams(query, { campaign: e.target.value === "running" ? undefined : e.target.value }, "/"), { scroll: false }))}
        className="max-w-[520px] rounded-xl border border-white/20 bg-white/10 px-3 py-1.5 text-ui font-semibold text-white outline-none focus:border-neon [&>option]:text-forest"
      >
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}
