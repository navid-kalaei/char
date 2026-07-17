// A dumb, dependency-free line diff for the /admin/prompts version comparison
// (R2 "diff between any two versions"). Prompt templates are small (tens of lines),
// so a classic O(n·m) LCS is more than fast enough and needs no diff library.
//
// Returns a flat list of rows in display order; each row is one line tagged
// `equal` | `add` (only in B) | `del` (only in A). The UI colours add/del.

export type DiffOp = "equal" | "add" | "del";
export interface DiffRow {
  op: DiffOp;
  text: string;
}

/** Line-level LCS diff of `a` (old) → `b` (new). */
export function lineDiff(a: string, b: string): DiffRow[] {
  const A = a.split("\n");
  const B = b.split("\n");
  const n = A.length;
  const m = B.length;

  // Flat (n+1)×(m+1) LCS table (avoids nested-array indexed-access churn); lcs at
  // (i,j) = length of the longest common subsequence of A[i..] and B[j..].
  const width = m + 1;
  const lcs = new Array<number>((n + 1) * width).fill(0);
  const at = (i: number, j: number): number => lcs[i * width + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] = A[i] === B[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const ai = A[i] ?? "";
    const bj = B[j] ?? "";
    if (ai === bj) {
      rows.push({ op: "equal", text: ai });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      rows.push({ op: "del", text: ai });
      i++;
    } else {
      rows.push({ op: "add", text: bj });
      j++;
    }
  }
  while (i < n) rows.push({ op: "del", text: A[i++] ?? "" });
  while (j < m) rows.push({ op: "add", text: B[j++] ?? "" });
  return rows;
}
