"use client";

// Review & data: Yes merges B into A (asked first: it cannot be undone), No
// keeps them apart and is remembered (D8). review#decideAction; the page then
// shows the next pending pair. The page keys this component by review id, so
// the buttons stay disabled until the next pair has arrived.
import { useState } from "react";
import { decideAction } from "@/server/actions/review";
import { Icon } from "../ui/icons";
import { Button, Confirm, ErrorText, useWrite } from "../write/kit";

export function ReviewDecision({ reviewId, kind, aName, bName }: { reviewId: string; kind: "account" | "prospect"; aName: string; bName: string }) {
  const w = useWrite();
  const [ask, setAsk] = useState(false);
  const [done, setDone] = useState<"yes" | "no" | null>(null);
  const busy = w.pending || done !== null;
  const decide = (answer: "yes" | "no") => w.run(() => decideAction(reviewId, answer), () => (setDone(answer), setAsk(false)));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white px-5 py-4" data-testid="review-decision">
      <p className="max-w-2xl text-meta text-body">
        {kind === "account"
          ? "Yes moves B’s prospects, tags and timeline into A; B’s key becomes an alias of A so future imports land on A. No is remembered and this pair won’t be suggested again."
          : "Yes moves B’s tags and timeline into A; B’s LinkedIn and email become aliases of A. No is remembered and this pair won’t be suggested again."}
      </p>
      <div className="flex items-center gap-2">
        <Button onClick={() => decide("no")} disabled={busy} data-testid="review-no">
          <Icon name="close" size={14} /> No, keep separate
        </Button>
        <Button tone="primary" onClick={() => setAsk(true)} disabled={busy} data-testid="review-yes">
          <Icon name="merge" size={14} /> Yes, merge into A
        </Button>
      </div>
      <p role="status" aria-live="polite" className="w-full text-2xs font-medium text-leaf" data-testid="review-announce">
        {done === "yes" ? `Merged ${bName} into ${aName}. Loading the next pair…` : done === "no" ? "Kept apart. Loading the next pair…" : ""}
      </p>
      <ErrorText error={w.error} />
      {ask && (
        <Confirm title={`Merge ${bName} into ${aName}?`} confirmLabel="Merge, cannot be undone" pending={w.pending} error={w.error} onCancel={() => setAsk(false)} onConfirm={() => decide("yes")} testId="review-confirm">
          <p>
            {bName} is merged into {aName} and removed. This cannot be undone: the two cannot be separated again. {aName} keeps its key and its values; its empty fields take {bName}’s.
          </p>
        </Confirm>
      )}
    </div>
  );
}
