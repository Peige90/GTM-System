// Account rollup (SPEC §4.1, PLAN §3.3, M3b services/rollup): the account's
// status is the highest of its own status and its prospects' statuses; its
// last touch is the latest of its own last touch and its prospects'. Pure: the
// service writes the result in the same transaction as every related write,
// and check-invariants recomputes it with SQL.
import { rank } from "./status-history";
import type { IsoDate } from "./time";
import type { Status } from "./vocab";

export type RollupInput = {
  ownStatus: Status;
  ownLastTouch: IsoDate | null;
  prospects: readonly { id: string; status: Status; lastTouch: IsoDate | null }[];
};

export type RollupResult = {
  status: Status;
  lastTouch: IsoDate | null;
  /** Where the rolled-up status comes from: the account itself (ties go to the account) or a prospect (first in input order). */
  statusSource: { kind: "own" } | { kind: "prospect"; prospectId: string };
};

export function rollup(input: RollupInput): RollupResult {
  let status = input.ownStatus;
  let statusSource: RollupResult["statusSource"] = { kind: "own" };
  let lastTouch = input.ownLastTouch;
  for (const p of input.prospects) {
    if (rank(p.status) > rank(status)) {
      status = p.status;
      statusSource = { kind: "prospect", prospectId: p.id };
    }
    // ISO dates compare correctly as strings.
    if (p.lastTouch && (!lastTouch || p.lastTouch > lastTouch)) lastTouch = p.lastTouch;
  }
  return { status, lastTouch, statusSource };
}
