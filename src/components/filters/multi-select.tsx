"use client";

// Multi-value picker with search and counts (SPEC §3.3 "Filter theo cột").
// The URL is the state: choosing a value pushes a new URL, the server page
// re-renders with the filter, and every other picker / chip of the same field
// reads the same URL, so the header filter and the chip bar stay one.
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { withParams } from "../links";
import { Icon } from "../ui/icons";

export type PickerOption = { value: string; label: string; count: number | null };

type Props = {
  label: string;
  param: string;
  options: PickerOption[];
  selected: string[];
  basePath: string;
  /** Current query string (without `?`). */
  query: string;
  /** "button" in the filter bar, "icon" in a column header. */
  variant?: "button" | "icon";
  hint?: string;
  /** Params removed together with this one (e.g. `page`). */
  reset?: string[];
};

export function MultiSelect({ label, param, options, selected, basePath, query, variant = "button", hint, reset = ["page"] }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [needle, setNeedle] = useState("");
  const [pending, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** Column-header pickers open in a fixed layer, so the table's scroll box cannot clip them. */
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (variant === "icon" && !(box.current && e.target instanceof Node && box.current.contains(e.target))) setOpen(false);
    };
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, variant]);

  // Ticks show at once and add up while the server re-renders the page.
  const [current, setCurrent] = useOptimistic(selected);
  const chosen = new Set(current);
  const toggle = (value: string) => {
    const next = chosen.has(value) ? current.filter((v) => v !== value) : [...current, value];
    const changes: Record<string, string[] | undefined> = { [param]: next };
    for (const r of reset) changes[r] = undefined;
    start(() => {
      setCurrent(next);
      router.push(withParams(query, changes, basePath), { scroll: false });
    });
  };
  const shown = options.filter((o) => o.label.toLowerCase().includes(needle.trim().toLowerCase()));

  return (
    <div ref={box} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={variant === "icon" ? `Filter ${label}` : undefined}
        data-testid={`filter-${param}`}
        ref={button}
        onClick={() => {
          const r = button.current?.getBoundingClientRect();
          if (r) setAt({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 296)) });
          setOpen((o) => !o);
        }}
        className={
          variant === "icon"
            ? `rounded p-0.5 ${current.length ? "text-leaf" : "text-cool-gray"} hover:text-forest`
            : `inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-meta font-medium ${current.length ? "border-mint-line bg-mint text-leaf" : "border-line bg-white text-forest"} hover:border-leaf-soft`
        }
      >
        {variant === "icon" ? (
          <Icon name="filter" size={14} />
        ) : (
          <>
            {label}
            {current.length > 0 && <span className="rounded bg-white px-1 text-2xs">{current.length}</span>}
            <Icon name="chevron" size={14} />
          </>
        )}
      </button>
      {open && (
        <div
          role="group"
          aria-label={label}
          style={variant === "icon" && at ? { position: "fixed", top: at.top, left: at.left } : undefined}
          className="absolute left-0 z-30 mt-2 w-72 rounded-2xl border border-line bg-white p-2 normal-case tracking-normal shadow-[0_8px_24px_rgba(0,30,43,0.12)]">
          {options.length > 7 && (
            <input
              autoFocus
              value={needle}
              onChange={(e) => setNeedle(e.target.value)}
              placeholder={`Search ${options.length} ${label.toLowerCase()}`}
              className="mb-2 w-full rounded-xl border border-line bg-admin-bg px-3 py-1.5 text-meta text-forest outline-none focus:border-leaf-soft"
            />
          )}
          <ul className={`max-h-72 overflow-y-auto ${pending ? "opacity-60" : ""}`}>
            {shown.map((o) => (
              <li key={o.value}>
                <label className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-meta font-normal ${chosen.has(o.value) ? "bg-mint text-forest" : "text-body hover:bg-admin-bg"}`}>
                  <input type="checkbox" checked={chosen.has(o.value)} onChange={() => toggle(o.value)} className="accent-neon" />
                  <span className="flex-1 truncate">{o.label}</span>
                  {o.count !== null && <span className="tabular-nums text-2xs text-cool-gray">{o.count.toLocaleString("en-US")}</span>}
                </label>
              </li>
            ))}
            {shown.length === 0 && <li className="px-2 py-1.5 text-meta text-cool-gray">No match</li>}
          </ul>
          {hint && <p className="mt-1 px-2 text-2xs text-cool-gray">{hint}</p>}
        </div>
      )}
    </div>
  );
}
