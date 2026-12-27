// Line icons (24px grid, stroke = currentColor) for the sidebar and filters.
import type { SVGProps } from "react";

const paths = {
  dashboard: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
  accounts: "M4 20V6l8-3 8 3v14M9 20v-4h6v4M8 9h2M14 9h2M8 13h2M14 13h2",
  campaigns: "M5 21V4M5 4h11l-2 4 2 4H5",
  import: "M12 15V4M8 8l4-4 4 4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
  review: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v3a6 6 0 0 0 6 6h3",
  goals: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z",
  export: "M12 4v11M8 11l4 4 4-4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
  users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7M22 21a7 7 0 0 0-4-6.3",
  filter: "M4 5h16M7 12h10M10 19h4",
  chevron: "M6 9l6 6 6-6",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  lock: "M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3",
  close: "M6 6l12 12M18 6L6 18",
  columns: "M4 4h16v16H4zM10 4v16M15 4v16",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  plus: "M12 5v14M5 12h14",
  tag: "M3 12V4h8l10 10-8 8zM7.5 7.5h.01",
  check: "M5 12l5 5 9-10",
  note: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5",
  merge: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v3a6 6 0 0 0 6 6h3",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...rest}>
      <path d={paths[name]} />
    </svg>
  );
}
