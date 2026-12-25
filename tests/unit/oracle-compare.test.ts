// The P-1 comparator accepts a registered deviation (D6, D12, D17) only when its
// rule holds; anything else is a mismatch (G1 review: int/float was absorbed).
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate, runPort } from "../oracle/compare";
import { type Case, type Typed, T } from "../oracle/typed";

const XLSX = path.resolve(import.meta.dirname, "../oracle/synthetic/xlsx");
const sizeBand = (arg: Typed, dev?: "D6"): Case => ({ fn: "size_band", args: [arg], ...(dev ? { dev } : {}) });

describe("parity comparator", () => {
  it("D6 needs the tag and PY's result on the '.0' text", async () => {
    expect(await evaluate(sizeBand(T.float(250), "D6"), T.str("51-200"))).toMatchObject({ status: "deviation", d6: true });
    expect((await evaluate(sizeBand(T.float(250)), T.str("51-200"))).status).toBe("mismatch");
    expect((await evaluate(sizeBand(T.float(250), "D6"), T.str("11-50"))).status).toBe("mismatch");
    expect((await evaluate(sizeBand(T.int(250), "D6"), T.str("51-200"))).status).toBe("mismatch");
    expect((await evaluate(sizeBand(T.int(250)), T.str("201-500"))).status).toBe("exact");
  });

  it("counts reader cells that PY read as a float and the port as an equal number", async () => {
    const cs: Case = { fn: "read_table_rows", args: [T.path(path.join(XLSX, "dimension_correct.xlsx"))] };
    const port = await runPort(cs.fn, cs.args);
    expect(await evaluate(cs, port)).toMatchObject({ status: "exact", floatCells: 0 });
    const asFloat = JSON.parse(JSON.stringify(port).replace('{"t":"num","v":250}', '{"t":"float","v":250}')) as Typed;
    expect(await evaluate(cs, asFloat)).toMatchObject({ status: "deviation", floatCells: 1 });
    const other = JSON.parse(JSON.stringify(port).replace('{"t":"num","v":250}', '{"t":"float","v":251}')) as Typed;
    expect((await evaluate(cs, other)).status).toBe("mismatch");
  });

  it("D17 needs the tag and a PY table inside the port's table", async () => {
    const args = [T.path(path.join(XLSX, "dimension_a1.xlsx"))];
    const table = (header: string): Typed => T.list([{ t: "tuple", v: [T.str("Research"), T.list([T.str(header)]), T.dict({}), T.list([])] }]);
    expect(await evaluate({ fn: "read_table_rows", args, dev: "D17" }, table("Company"))).toMatchObject({ status: "deviation", d17: true });
    expect((await evaluate({ fn: "read_table_rows", args, dev: "D17" }, table("Website"))).status).toBe("mismatch");
    expect((await evaluate({ fn: "read_table_rows", args }, table("Company"))).status).toBe("mismatch");
  });

  it("D12: only an extra last_touch column is accepted", async () => {
    const cs: Case = { fn: "map_headers", args: [T.list([T.str("Company"), T.str("Last touch")])] };
    const py = (k: string): Typed => ({ t: "dict", v: [[T.int(0), T.str(k)]] });
    expect(await evaluate(cs, py("company"))).toMatchObject({ status: "deviation", d12: 1 });
    expect((await evaluate(cs, py("website"))).status).toBe("mismatch");
  });
});
