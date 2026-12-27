"use client";

// Campaigns (PLAN M5.8, AC-24), admin: create a campaign (a tag with run
// dates; an existing plain tag of that name gets the dates) and edit the dates
// of a campaign from its row. Each change is written to campaign_audit.
import { useState } from "react";
import { createCampaignAction, setDatesAction } from "@/server/actions/campaigns";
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

/** "Edit dates" (a campaign) or "Give dates" (a legacy tag) in the campaign's table row. */
export function CampaignDatesButton({ campaign }: { campaign: { id: string; name: string; startDate: string | null; endDate: string | null } }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(campaign.startDate ?? "");
  const [end, setEnd] = useState(campaign.endDate ?? "");
  const w = useWrite();
  const dated = campaign.startDate !== null;
  const save = () =>
    w.run(() => (dated ? setDatesAction(campaign.id, { start, end: end || null }) : createCampaignAction(campaign.name, { start, end: end || null })), () => setOpen(false));
  return (
    <>
      <button
        type="button"
        onClick={() => (setStart(campaign.startDate ?? ""), setEnd(campaign.endDate ?? ""), setOpen(true))}
        className="font-medium text-leaf hover:underline"
        aria-label={`${dated ? "Edit dates of" : "Give dates to"} ${campaign.name}`}
        data-testid="campaign-dates"
      >
        {dated ? "Edit dates" : "Give dates"}
      </button>
      {open && (
        <Dialog title={dated ? `Run dates · ${campaign.name}` : `Give dates to ${campaign.name}`} eyebrow="Campaigns" onClose={() => setOpen(false)} testId="campaign-dates-dialog">
          <p>{dated ? "Changing the dates changes which meetings and QL count for this campaign." : "With dates, this tag becomes a campaign: results count only inside its run."} Every change is kept in the campaign history.</p>
          <DatesForm start={start} end={end} setStart={setStart} setEnd={setEnd} />
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button tone="primary" disabled={w.pending || !start} onClick={save} data-testid="campaign-dates-save">
              Save dates
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
