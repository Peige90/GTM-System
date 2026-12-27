"use client";

// Review & data: Yes merges B into A, No keeps them apart and is remembered
// (D8). review#decideAction; the page then shows the next pending pair.
import { decideAction } from "@/server/actions/review";
import { Icon } from "../ui/icons";
import { Button, ErrorText, useWrite } from "../write/kit";

export function ReviewDecision({ reviewId, kind }: { reviewId: string; kind: "account" | "prospect" }) {
  const w = useWrite();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white px-5 py-4" data-testid="review-decision">
      <p className="max-w-2xl text-meta text-body">
        {kind === "account"
          ? "Yes moves B’s prospects, tags and timeline into A; B’s key becomes an alias of A so future imports land on A. No is remembered and this pair won’t be suggested again."
          : "Yes moves B’s tags and timeline into A; B’s LinkedIn and email become aliases of A. No is remembered and this pair won’t be suggested again."}
      </p>
      <div className="flex items-center gap-2">
        <Button onClick={() => w.run(() => decideAction(reviewId, "no"))} disabled={w.pending} data-testid="review-no">
          <Icon name="close" size={14} /> No, keep separate
        </Button>
        <Button tone="primary" onClick={() => w.run(() => decideAction(reviewId, "yes"))} disabled={w.pending} data-testid="review-yes">
          <Icon name="merge" size={14} /> Yes, merge into A
        </Button>
      </div>
      <ErrorText error={w.error} />
    </div>
  );
}
