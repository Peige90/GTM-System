// difflib.SequenceMatcher(None, a, b).ratio() (Python 3.9), used by PY
// similar_accounts (563). Ratcliff/Obershelp: longest matching block, then
// recurse left and right; ratio = 2·M / (len(a) + len(b)). isjunk is None;
// autojunk ("popular" elements of b, only when len(b) >= 200) is kept for
// exactness. Sequences are code points, like Python strings. Pure module.

/** difflib.SequenceMatcher(None, a, b).ratio(). */
export function sequenceRatio(a: string, b: string): number {
  const A = [...a];
  const B = [...b];
  const total = A.length + B.length;
  if (total === 0) return 1;

  const b2j = new Map<string, number[]>();
  B.forEach((c, j) => {
    const list = b2j.get(c);
    if (list) list.push(j);
    else b2j.set(c, [j]);
  });
  if (B.length >= 200) {
    const ntest = Math.floor(B.length / 100) + 1;
    for (const [c, idxs] of [...b2j]) if (idxs.length > ntest) b2j.delete(c);
  }

  // find_longest_match without junk: the two "extend over junk" loops never run.
  const longest = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of b2j.get(A[i]!) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    while (besti > alo && bestj > blo && A[besti - 1] === B[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && A[besti + bestsize] === B[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  };

  let matches = 0;
  const queue: [number, number, number, number][] = [[0, A.length, 0, B.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return (2 * matches) / total;
}
