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
}: { children: ReactNode; tone?: keyof typeof BUTTON; size?: "sm" | "md"; ref?: React.Ref<HTMLButtonElement> } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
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

/**
 * Modal dialog. Focus moves into it once when it opens (not on every render, so
 * typing is never interrupted), Tab stays inside it, and focus returns to the
 * element that opened it — or, when that element is gone or disabled,
 * to `returnFocus()` or the page heading. Escape and the backdrop close it
 * unless `dismissable` is false (then only its own buttons do).
 */
export function Dialog({
  title,
  eyebrow,
  children,
  onClose,
  testId,
  wide = false,
  dismissable = true,
  returnFocus,
}: {
  title: ReactNode;
  eyebrow?: string;
  children: ReactNode;
  onClose: () => void;
  testId?: string;
  wide?: boolean;
  dismissable?: boolean;
  /** Where focus goes on close when the opener is gone or disabled (default: the page's h1). */
  returnFocus?: () => HTMLElement | null | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  const fallback = useRef(returnFocus);
  const close = useRef(onClose);
  const canDismiss = useRef(dismissable);
  useEffect(() => {
    close.current = onClose;
    canDismiss.current = dismissable;
    fallback.current = returnFocus;
  });
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusables = () => [...(box.current?.querySelectorAll<HTMLElement>("input, textarea, select, button, a[href]") ?? [])].filter((e) => !e.hasAttribute("disabled"));
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && canDismiss.current) {
        e.preventDefault();
        close.current();
      }
      if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        // Focus outside the dialog (e.g. after a click on plain text): back to its first or last control.
        if (!box.current?.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // After the dialog's own re-render settles: the opener, else a stable element.
      requestAnimationFrame(() => {
        if (opener?.isConnected && !opener.matches(":disabled") && opener !== document.body) return opener.focus();
        const target = fallback.current?.() ?? document.querySelector<HTMLElement>("main h1");
        if (!target) return;
        if (!target.matches("a, button, input, select, textarea, [tabindex]")) target.tabIndex = -1;
        target.focus();
      });
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-forest/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && canDismiss.current && close.current()}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined} data-testid={testId} className={`max-h-[90dvh] w-full overflow-y-auto rounded-card bg-white p-7 outline-none shadow-[0_16px_48px_rgba(0,30,43,0.25)] ${wide ? "max-w-2xl" : "max-w-md"}`}>
        {eyebrow && <p className="eyebrow text-leaf">{eyebrow}</p>}
        <h2 className="mt-1 font-serif text-card-title leading-tight text-forest">{title}</h2>
        <div className="mt-4 space-y-4 text-meta text-body">{children}</div>
      </div>
    </div>
  );
}

/** A yes/no question before an action that is hard or impossible to take back (`tone` danger for destructive ones). */
export function Confirm({
  title,
  children,
  confirmLabel,
  tone = "primary",
  pending,
  error,
  onConfirm,
  onCancel,
  testId,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger";
  pending: boolean;
  error: WriteError | null;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}) {
  return (
    <Dialog title={title} onClose={onCancel} testId={testId ?? "confirm-dialog"}>
      {children}
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button tone={tone} onClick={onConfirm} disabled={pending} data-testid="confirm-yes">
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

/** Closes a popover (menu, picker) on Escape and on a click outside `box`. */
export function useDismiss(open: boolean, box: React.RefObject<HTMLElement | null>, close: () => void) {
  const fn = useRef(close);
  useEffect(() => {
    fn.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && fn.current();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && fn.current();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, box]);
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
export function EditIcon({ label, onClick, ref }: { label: string; onClick: () => void; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" onClick={onClick} aria-label={label} className="rounded-md p-0.5 text-cool-gray opacity-70 hover:bg-admin-bg hover:text-forest hover:opacity-100">
      <Icon name="edit" size={13} />
    </button>
  );
}

/**
 * Returns focus to a trigger when the editor or popover it opened closes
 * (Save, Cancel, Escape, a pick), unless the user has moved focus elsewhere.
 */
export function useFocusOnClose<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) {
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) ref.current?.focus();
    }
    was.current = open;
  }, [open]);
  return ref;
}
