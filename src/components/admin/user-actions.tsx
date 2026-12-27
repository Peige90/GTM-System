"use client";

// Users (PLAN M5.10, Pen frames "Users", "Users · Temporary Password"): approve,
// reject (one or every waiting person), disable / enable, change role, and a
// temporary password shown once in a dialog with a copy button. Each is one
// services/users transaction (sessions revoked where §3.5 says so). Every
// action that cannot simply be undone asks first and says what it does.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { approveAction, changeRoleAction, disableAction, enableAction, rejectAction, rejectManyAction, setTempPasswordAction } from "@/server/actions/users";
import { Button, Confirm, Dialog, ErrorText, useWrite } from "../write/kit";

export function PendingUserActions({ userId, name }: { userId: string; name: string }) {
  const [ask, setAsk] = useState(false);
  const w = useWrite();
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <Button tone="danger" size="sm" disabled={w.pending} onClick={() => setAsk(true)} aria-label={`Reject ${name}`}>
          Reject
        </Button>
        <Button tone="primary" size="sm" disabled={w.pending} onClick={() => w.run(() => approveAction(userId))} aria-label={`Approve ${name} as viewer`} data-testid="approve-user">
          Approve as viewer
        </Button>
      </div>
      <ErrorText error={w.error} />
      {ask && (
        <Confirm title={`Reject ${name}?`} confirmLabel="Reject" tone="danger" pending={w.pending} error={w.error} onCancel={() => setAsk(false)} onConfirm={() => w.run(() => rejectAction(userId), () => setAsk(false))}>
          <p>The registration is deleted; {name} cannot sign in and would have to register again. This is kept in the audit log.</p>
        </Confirm>
      )}
    </div>
  );
}

export function RejectAllWaiting({ ids }: { ids: string[] }) {
  const [confirm, setConfirm] = useState(false);
  const w = useWrite();
  if (!ids.length) return null;
  return (
    <>
      <Button tone="danger" size="sm" onClick={() => setConfirm(true)} data-testid="reject-all">
        Reject all waiting
      </Button>
      {confirm && (
        <Confirm
          title={`Reject ${ids.length} registration${ids.length === 1 ? "" : "s"}?`}
          confirmLabel="Reject all"
          tone="danger"
          pending={w.pending}
          error={w.error}
          onCancel={() => setConfirm(false)}
          onConfirm={() => w.run(() => rejectManyAction(ids), () => setConfirm(false))}
        >
          <p>Every waiting registration is deleted. Those people cannot sign in and would have to register again. Each rejection is kept in the audit log.</p>
        </Confirm>
      )}
    </>
  );
}

type Ask = "role" | "disable" | null;

export function UserRowActions({ user, isSelf }: { user: { id: string; name: string; role: "admin" | "viewer"; status: "pending" | "approved" | "disabled" }; isSelf: boolean }) {
  const [temp, setTemp] = useState<{ password: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [ask, setAsk] = useState<Ask>(null);
  const w = useWrite();
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  // The row's name: where focus goes when the dialog's trigger is disabled or re-rendered.
  const rowHeading = () => box.current?.closest("tr")?.querySelector<HTMLElement>("[data-row-heading]");
  // The page refreshes only once the dialog is closed, so the password stays on screen until then.
  const closeTemp = () => {
    setTemp(null);
    setCopied(false);
    router.refresh();
  };
  // Your own account: another admin disables, demotes or resets it (services/users refuses it too, SELF_CHANGE).
  if (user.status === "pending" || isSelf) return null;
  if (user.status === "disabled") {
    return (
      <div className="flex flex-col items-end gap-1">
        <Button size="sm" disabled={w.pending} onClick={() => w.run(() => enableAction(user.id))} aria-label={`Enable ${user.name}`}>
          Enable
        </Button>
        <ErrorText error={w.error} />
      </div>
    );
  }
  const toRole = user.role === "admin" ? "viewer" : "admin";
  return (
    <div ref={box} className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" disabled={w.pending} onClick={() => w.run(() => setTempPasswordAction(user.id), (d) => setTemp(d), { refresh: false })} aria-label={`Temporary password for ${user.name}`} data-testid="temp-password">
          Temp password
        </Button>
        <Button size="sm" disabled={w.pending} onClick={() => setAsk("role")} aria-label={`${toRole === "admin" ? "Make admin" : "Make viewer"}: ${user.name}`} data-testid="change-role">
          {toRole === "admin" ? "Make admin" : "Make viewer"}
        </Button>
        <Button tone="danger" size="sm" disabled={w.pending} onClick={() => setAsk("disable")} aria-label={`Disable ${user.name}`} data-testid="disable-user">
          Disable
        </Button>
      </div>
      <ErrorText error={w.error} />
      {ask === "role" && (
        <Confirm
          title={toRole === "admin" ? `Make ${user.name} an admin?` : `Make ${user.name} a viewer?`}
          confirmLabel={toRole === "admin" ? "Make admin" : "Make viewer"}
          pending={w.pending}
          error={w.error}
          onCancel={() => setAsk(null)}
          onConfirm={() => w.run(() => changeRoleAction(user.id, toRole), () => setAsk(null))}
        >
          <p>
            {toRole === "admin"
              ? `${user.name} will be able to import, edit, merge, manage users and change goals.`
              : `${user.name} will only read: no import, edit, review or user management.`}{" "}
            Their sessions are signed out so the new role applies at once.
          </p>
        </Confirm>
      )}
      {ask === "disable" && (
        <Confirm title={`Disable ${user.name}?`} confirmLabel="Disable" tone="danger" pending={w.pending} error={w.error} onCancel={() => setAsk(null)} onConfirm={() => w.run(() => disableAction(user.id), () => setAsk(null))}>
          <p>{user.name} is signed out everywhere now and cannot sign in until an admin enables the account again.</p>
        </Confirm>
      )}
      {temp && (
        <Dialog title={`Send this to ${user.name}`} eyebrow="Temporary password" testId="temp-password-dialog" onClose={closeTemp} dismissable={false} returnFocus={rowHeading}>
          <p>Shown only once. It works for 24 hours, and {user.name} must choose a new password at the next sign-in. All of their sessions were signed out.</p>
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-admin-bg px-4 py-3">
            <code className="break-all font-mono text-ui text-forest" data-testid="temp-password-value">
              {temp.password}
            </code>
            <Button tone="primary" size="sm" onClick={() => navigator.clipboard?.writeText(temp.password).then(() => setCopied(true), () => setCopied(false))}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="text-2xs text-cool-gray">Expires {new Date(temp.expiresAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · logged in the audit log (without the password).</p>
          <Button className="w-full" onClick={closeTemp} data-testid="temp-password-done">
            Done, I&apos;ve sent it
          </Button>
        </Dialog>
      )}
    </div>
  );
}
