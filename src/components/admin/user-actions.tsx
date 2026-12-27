"use client";

// Users (PLAN M5.10, Pen frames "Users", "Users · Temporary Password"): approve,
// reject (one or every waiting person), disable / enable, change role, and a
// temporary password shown once in a dialog with a copy button. Each is one
// services/users transaction (sessions revoked where §3.5 says so).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { approveAction, changeRoleAction, disableAction, enableAction, rejectAction, rejectManyAction, setTempPasswordAction } from "@/server/actions/users";
import { Button, Dialog, ErrorText, useWrite } from "../write/kit";

export function PendingUserActions({ userId, name }: { userId: string; name: string }) {
  const w = useWrite();
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <Button tone="danger" size="sm" disabled={w.pending} onClick={() => w.run(() => rejectAction(userId))} aria-label={`Reject ${name}`}>
          Reject
        </Button>
        <Button tone="primary" size="sm" disabled={w.pending} onClick={() => w.run(() => approveAction(userId))} aria-label={`Approve ${name} as viewer`} data-testid="approve-user">
          Approve as viewer
        </Button>
      </div>
      <ErrorText error={w.error} />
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
        <Dialog title={`Reject ${ids.length} registration${ids.length === 1 ? "" : "s"}?`} onClose={() => setConfirm(false)}>
          <p>Their accounts are deleted; they can register again.</p>
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirm(false)}>Keep them</Button>
            <Button tone="danger" disabled={w.pending} onClick={() => w.run(() => rejectManyAction(ids), () => setConfirm(false))}>
              Reject all
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

export function UserRowActions({ user, isSelf }: { user: { id: string; name: string; role: "admin" | "viewer"; status: "pending" | "approved" | "disabled" }; isSelf: boolean }) {
  const [temp, setTemp] = useState<{ password: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const w = useWrite();
  const router = useRouter();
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
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" disabled={w.pending} onClick={() => w.run(() => setTempPasswordAction(user.id), (d) => setTemp(d), { refresh: false })} aria-label={`Temporary password for ${user.name}`} data-testid="temp-password">
          Temp password
        </Button>
        <Button size="sm" disabled={w.pending} onClick={() => w.run(() => changeRoleAction(user.id, user.role === "admin" ? "viewer" : "admin"))} aria-label={`${user.role === "admin" ? "Make viewer" : "Make admin"}: ${user.name}`}>
          {user.role === "admin" ? "Make viewer" : "Make admin"}
        </Button>
        <Button tone="danger" size="sm" disabled={w.pending} onClick={() => w.run(() => disableAction(user.id))} aria-label={`Disable ${user.name}`} data-testid="disable-user">
          Disable
        </Button>
      </div>
      <ErrorText error={w.error} />
      {temp && (
        <Dialog
          title={`Send this to ${user.name}`}
          eyebrow="Temporary password"
          testId="temp-password-dialog"
          onClose={closeTemp}
        >
          <p>Shown only once. It works for 24 hours, and {user.name} must choose a new password at the next sign-in. All of their sessions were signed out.</p>
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-admin-bg px-4 py-3">
            <code className="break-all font-mono text-ui text-forest" data-testid="temp-password-value">
              {temp.password}
            </code>
            <Button
              tone="primary"
              size="sm"
              onClick={() => navigator.clipboard?.writeText(temp.password).then(() => setCopied(true), () => setCopied(false))}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="text-2xs text-cool-gray">Expires {new Date(temp.expiresAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · logged in the audit log (without the password).</p>
          <Button
            className="w-full"
            onClick={closeTemp}
            data-testid="temp-password-done"
          >
            Done, I&apos;ve sent it
          </Button>
        </Dialog>
      )}
    </div>
  );
}
