import { Sidebar } from "@/components/shell/sidebar";

// App shell: forest sidebar + content (PLAN M5.2). Layouts do not re-run on
// client navigation, so every page.tsx under (app) calls
// requireUser()/requireAdmin() itself; the sidebar's own guard call only
// decides what it shows.
// Every page here reads the session at request time, so navigations into the
// group cannot be instant; opt out of the dev-time instant-navigation check.
export const instant = false;

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh bg-paper">
      <Sidebar />
      <main className="min-w-0 flex-1 px-8 py-8">{children}</main>
    </div>
  );
}
