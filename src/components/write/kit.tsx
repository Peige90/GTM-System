"use client";

// Shared pieces of the write UI (PLAN M5): every write calls a registered
// Server Action (src/server/actions, wrapped by adminAction/userAction) and
// refreshes the server-rendered page on success. Error texts come from the
// action result: service messages never carry data values (src/domain/errors.ts).
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import type { ActionResult } from "@/server/actions/wrap";
import { Icon } from "../ui/icons";

export type WriteError = { message: string; code?: string };

/** Runs one action at a time; `refresh` re-renders the page with the new data (default). */
export function useWrite() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<WriteError | null>(null);
  function run<T>(call: () => Promise<ActionResult<T>>, onOk?: (data: T) => void, opts: { refresh?: boolean; onError?: (e: WriteError) => boolean } = {}) {
    start(async () => {
      setError(null);
      const r = await call().catch(() => null);
      if (!r) return setError({ message: "Something went wrong. Try again." });
      if (!r.ok) {
        const e = { message: r.status === 401 ? "Your session ended. Sign in again." : r.error, code: r.code };
        if (!opts.onError?.(e)) setError(e);
        return;
      }
      onOk?.(r.data);
      if (opts.refresh !== false) router.refresh();
    });
  }
  return { pending, error, setError, run };
}

const BUTTON = {
  primary: "bg-neon text-forest hover:brightness-95",
  secondary: "border border-line bg-white text-forest hover:border-leaf-soft",
  danger: "border border-danger-line bg-white text-danger hover:bg-danger-bg",
  ghost: "text-leaf hover:underline",
} as const;

export function Button({
  children,
  tone = "secondary",
  size = "md",
  className = "",
  ...rest
}: { children: ReactNode; tone?: keyof typeof BUTTON; size?: "sm" | "md" } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const pad = tone === "ghost" ? "px-1" : size === "sm" ? "px-2.5 py-1 text-2xs" : "px-3.5 py-2 text-meta";
  return (
    <button type="button" {...rest} className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-xl font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${pad} ${BUTTON[tone]} ${className}`}>
      {children}
    </button>
  );
}

export function ErrorText({ error }: { error: WriteError | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-2xs font-medium text-danger" data-testid="write-error">
      {error.message}
    </p>
  );
}

/** Modal dialog: Escape and the backdrop close it; focus moves into it. */
export function Dialog({ title, eyebrow, children, onClose, testId, wide = false }: { title: ReactNode; eyebrow?: string; children: ReactNode; onClose: () => void; testId?: string; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    box.current?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-forest/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined} data-testid={testId} className={`max-h-[90dvh] w-full overflow-y-auto rounded-card bg-white p-7 shadow-[0_16px_48px_rgba(0,30,43,0.25)] ${wide ? "max-w-2xl" : "max-w-md"}`}>
        {eyebrow && <p className="eyebrow text-neon">{eyebrow}</p>}
        <h2 className="mt-1 font-serif text-card-title leading-tight text-forest">{title}</h2>
        <div className="mt-4 space-y-4 text-meta text-body">{children}</div>
      </div>
    </div>
  );
}

const INPUT = "w-full rounded-xl border border-line bg-white px-3 py-2 text-meta text-forest outline-none placeholder:text-cool-gray focus:border-leaf-soft focus:ring-2 focus:ring-mint-line";
export const inputClass = INPUT;

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="eyebrow text-cool-gray">{label}</span>
      <span className="mt-1 block">{children}</span>
      {hint && <span className="mt-1 block text-2xs text-cool-gray">{hint}</span>}
    </label>
  );
}

/** A small "edit" pencil next to a value. */
export function EditIcon({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className="rounded-md p-0.5 text-cool-gray opacity-70 hover:bg-admin-bg hover:text-forest hover:opacity-100">
      <Icon name="edit" size={13} />
    </button>
  );
}
