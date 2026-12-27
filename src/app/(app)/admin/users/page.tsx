// Users (SPEC §3.1, PLAN M5.10, Pen frame "Users"), admin only: tabs Pending
// (approve / reject, reject all) / All (temporary password, role, disable /
// enable) / Log. Every action is one services/users transaction.
import { MultiSelect } from "@/components/filters/multi-select";
import { withParams } from "@/components/links";
import { PendingUserActions, RejectAllWaiting, UserRowActions } from "@/components/admin/user-actions";
import { formatInstant } from "@/components/ui/format";
import { ariaSort, Badge, Card, PageHeader, Segmented, SortHeader, nextSort } from "@/components/ui/primitives";
import { UsersQuery } from "@/domain/filters";
import { requireAdmin } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { listUsers, recentUserAudit } from "@/server/queries/users";

const all = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const one = (v: string | string[] | undefined) => all(v).at(-1);

const STATUS_TONE = { approved: "neon", pending: "amber", disabled: "danger" } as const;

export default async function UsersPage({ searchParams }: PageProps<"/admin/users">) {
  const actor = await requireAdmin();
  const ctx = readCtx(actor);
  const sp = await searchParams;
  const tab = one(sp.tab) === "all" ? "all" : one(sp.tab) === "log" ? "log" : "pending";
  const parsed = UsersQuery.safeParse({ role: all(sp.role), status: all(sp.status), sort: one(sp.sort), dir: one(sp.dir) });
  const q = parsed.success ? parsed.data : UsersQuery.parse({});
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => all(v).map((x) => [k, x] as [string, string]))).toString();
  const [pending, users, audit] = await Promise.all([
    listUsers(ctx, { status: ["pending"], sort: "name", dir: "asc" }),
    tab === "all" ? listUsers(ctx, q) : Promise.resolve([]),
    tab === "log" ? recentUserAudit(ctx) : Promise.resolve([]),
  ]);
  const href = (changes: Record<string, string | string[] | undefined>) => withParams(query, changes, "/admin/users");

  return (
    <div className="space-y-5" data-testid="users">
      <PageHeader title="Users">People register themselves and wait for approval. Viewers can read everything but cannot import, export or edit.</PageHeader>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          items={[
            { label: <>Waiting <Badge tone="amber">{pending.length}</Badge></>, href: href({ tab: undefined }), active: tab === "pending", testId: "tab-pending" },
            { label: "All users", href: href({ tab: "all" }), active: tab === "all", testId: "tab-all" },
            { label: "Audit log", href: href({ tab: "log" }), active: tab === "log", testId: "tab-log" },
          ]}
        />
        {tab === "pending" && <RejectAllWaiting ids={pending.map((u) => u.id)} />}
      </div>
      {tab === "pending" && (
        <Card className="divide-y divide-line">
          {pending.map((u) => (
            <div key={u.id} className="flex items-center justify-between gap-3 px-5 py-3" data-testid="pending-user">
              <div>
                <p className="font-medium text-forest">{u.name}</p>
                <p className="text-2xs text-cool-gray">
                  {u.email} · registered {formatInstant(u.createdAt, ctx.tz, { time: true })}
                </p>
              </div>
              <PendingUserActions userId={u.id} name={u.name} />
            </div>
          ))}
          {pending.length === 0 && <p className="px-5 py-6 text-center text-meta text-cool-gray">Nobody is waiting for approval.</p>}
        </Card>
      )}
      {tab === "all" && (
        <Card className="overflow-x-auto p-2">
          <div className="flex gap-2 px-3 py-2">
            <MultiSelect label="Role" param="role" options={["admin", "viewer"].map((r) => ({ value: r, label: r, count: null }))} selected={q.role} basePath="/admin/users" query={query} reset={[]} />
            <MultiSelect label="Status" param="status" options={["pending", "approved", "disabled"].map((s) => ({ value: s, label: s, count: null }))} selected={q.status} basePath="/admin/users" query={query} reset={[]} />
          </div>
          <table className="w-full text-meta" data-testid="users-table">
            <thead>
              <tr className="text-left">
                {(
                  [
                    ["name", "Name"],
                    ["role", "Role"],
                    ["status", "Status"],
                    ["lastSignIn", "Last sign-in"],
                  ] as const
                ).map(([k, label]) => (
                  <th key={k} scope="col" aria-sort={ariaSort(q.sort === k, q.dir)} className="px-3 py-2">
                    <SortHeader label={label} href={href({ sort: k, dir: nextSort(q, k, k === "lastSignIn").dir })} active={q.sort === k} dir={q.dir} />
                  </th>
                ))}
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-t border-line" data-testid="user-row">
                  <td className="px-3 py-2">
                    <p className="font-medium text-forest outline-none focus-visible:ring-2 focus-visible:ring-mint-line" data-row-heading tabIndex={-1}>
                      {u.name}
                    </p>
                    <p className="text-2xs text-cool-gray">{u.id === actor.userId ? "you" : u.email}</p>
                  </td>
                  <td className="px-3 py-2 capitalize">{u.role}</td>
                  <td className="px-3 py-2">
                    <Badge tone={STATUS_TONE[u.status]}>{u.status}</Badge>
                    {u.mustChangePassword && <span className="ml-2 text-2xs text-amber">temporary password</span>}
                  </td>
                  <td className="px-3 py-2 text-cool-gray">{u.lastSignIn ? formatInstant(u.lastSignIn, ctx.tz, { time: true }) : "—"}</td>
                  <td className="px-3 py-2 text-right">
                    <UserRowActions user={u} isSelf={u.id === actor.userId} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {tab === "log" && (
        <Card className="divide-y divide-line">
          {audit.map((a) => (
            <div key={a.id} className="flex justify-between gap-3 px-5 py-2.5 text-meta">
              <span>
                <span className="font-medium text-forest">{a.actorName}</span> · {a.action.replaceAll("_", " ")}
                {a.targetLabel ? ` · ${a.targetLabel}` : ""}
              </span>
              <span className="text-2xs text-cool-gray">{formatInstant(a.createdAt, ctx.tz, { time: true })}</span>
            </div>
          ))}
          {audit.length === 0 && <p className="px-5 py-6 text-center text-meta text-cool-gray">No entries yet.</p>}
        </Card>
      )}
    </div>
  );
}
