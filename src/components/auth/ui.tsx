import type { InputHTMLAttributes, ReactNode } from "react";

export function Field({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-meta font-medium text-forest">{label}</span>
      <input
        {...input}
        className="w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-ui text-forest outline-none placeholder:text-cool-gray focus:border-leaf-soft focus:ring-2 focus:ring-mint-line"
      />
    </label>
  );
}

export function PrimaryButton({ children, pending }: { children: ReactNode; pending?: boolean }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-xl bg-neon px-4 py-2.5 text-ui font-semibold text-forest transition hover:brightness-95 disabled:opacity-60"
    >
      {children}
    </button>
  );
}

export function FormError({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-danger-line bg-danger-bg px-3 py-2 text-meta text-danger">
      {message}
    </p>
  );
}
