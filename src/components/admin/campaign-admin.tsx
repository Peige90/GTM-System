"use client";

// Campaigns (PLAN M5.8, AC-24), admin: create a campaign (a tag with run
// dates; an existing plain tag of that name gets the dates) and edit the dates
// of a campaign. Each change is written to campaign_audit.
import { useState } from "react";
import { createCampaignAction, setDatesAction } from "@/server/actions/campaigns";
import type { Campaign } from "@/server/queries/campaigns";
import { formatDay } from "../ui/format";
import { Card } from "../ui/primitives";
import { Button, Dialog, ErrorText, Field, inputClass, useWrite } from "../write/kit";

function DatesForm({ start, end, setStart, setEnd }: { start: string; end: string; setStart: (v: string) => void; setEnd: (v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Start">
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={inputClass} aria-label="Start date" required />
      </Field>
      <Field label="End (optional)" hint="Results count until 30 days after the end.">
        <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={inputClass} aria-label="End date" />
      </Field>
    </div>
  );
}

export function NewCampaignButton() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const w = useWrite();
  return (
    <>
      <Button tone="primary" onClick={() => setOpen(true)} data-testid="new-campaign">
        New campaign
      </Button>
      {open && (
        <Dialog title="New campaign" eyebrow="Campaigns" onClose={() => setOpen(false)} testId="campaign-dialog">
          <Field label="Name" hint="An existing tag with this name becomes the campaign.">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className={inputClass} aria-label="Campaign name" />
          </Field>
          <DatesForm start={start} end={end} setStart={setStart} setEnd={setEnd} />
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              tone="primary"
              disabled={w.pending || !name.trim() || !start}
              data-testid="campaign-create"
              onClick={() => w.run(() => createCampaignAction(name, { start, end: end || null }), () => (setOpen(false), setName(""), setStart(""), setEnd("")))}
            >
              Create
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function DatesRow({ c }: { c: Campaign }) {
  const [editing, setEditing] = useState(false);
  const [start, setStart] = useState(c.startDate ?? "");
  const [end, setEnd] = useState(c.endDate ?? "");
  const w = useWrite();
  const save = () =>
    w.run(() => (c.startDate ? setDatesAction(c.id, { start, end: end || null }) : createCampaignAction(c.name, { start, end: end || null })), () => setEditing(false));
  return (
    <li className="py-2.5" data-testid="campaign-dates-row">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="font-medium text-forest">{c.name}</span>
          <span className="ml-2 text-2xs text-cool-gray">{c.startDate ? `${formatDay(c.startDate)} – ${c.endDate ? formatDay(c.endDate) : "open"}` : "no dates (legacy tag)"}</span>
        </span>
        {!editing && (
          <Button size="sm" onClick={() => setEditing(true)} aria-label={`${c.startDate ? "Edit dates of" : "Give dates to"} ${c.name}`}>
            {c.startDate ? "Edit dates" : "Give dates"}
          </Button>
        )}
      </div>
      {editing && (
        <div className="mt-2 max-w-md space-y-2">
          <DatesForm start={start} end={end} setStart={setStart} setEnd={setEnd} />
          <ErrorText error={w.error} />
          <div className="flex gap-2">
            <Button size="sm" tone="primary" disabled={w.pending || !start} onClick={save} data-testid="campaign-dates-save">
              Save dates
            </Button>
            <Button size="sm" tone="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function CampaignDates({ campaigns }: { campaigns: Campaign[] }) {
  return (
    <Card className="p-5" data-testid="campaign-dates">
      <h2 className="font-sans text-ui font-semibold text-forest">Run dates</h2>
      <p className="text-2xs text-cool-gray">Changing the dates changes which meetings and QL count for the campaign. Every change is kept in the campaign history.</p>
      <ul className="mt-2 divide-y divide-line">
        {campaigns.map((c) => (
          <DatesRow key={c.id} c={c} />
        ))}
      </ul>
    </Card>
  );
}
