// diff-speed entry: a faster drop-in for makefun-diff 1.0.0.
// Written from scratch from the rule stated in the kit (RULES.txt and the
// house baseline's index.js header). No vendor code is copied or imported.
//
// Idea: intern every distinct line to a small integer id (two maps, so a
// last line without "\n" never collides with the same text WITH "\n"),
// trim the common prefix/suffix on the integer arrays, then run Myers's
// greedy search over Int32Arrays with one V array per edit distance d
// (kept as history so the script can be walked back). The tie-break is
// make.fun's: on a tie the deletion wins. Patch rendering follows the
// stated rule (3 kept lines of context, hunks merge within 6 kept lines,
// "%" after a line with no trailing newline, header line alone when the
// texts are identical).

/** A text's lines, cut after every "\n" only, interned to integer ids.
 *  Returns { ids, parts, lines, endsNL } where parts are the split pieces
 *  (line text without its "\n"), lines is the line count and endsNL says
 *  whether the text ends with "\n". A line's id is shared between the two
 *  texts of one run() call through the two maps; ids from the unterminated
 *  map are negative so they can never equal a terminated line's id. */
function intern(text, mapT, mapU) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  // Lines: every part but the last carries "\n"; the last part is a line
  // only when it is non-empty (text without a final newline).
  const lines = parts[last] === '' ? last : parts.length;
  const ids = new Int32Array(lines);
  let nextT = mapT.size;
  let nextU = mapU.size;
  for (let i = 0; i < lines; i++) {
    const p = parts[i];
    if (i === last) {
      // The one line that ends its text with no newline.
      let id = mapU.get(p);
      if (id === undefined) {
        id = -1 - nextU;
        mapU.set(p, id);
        nextU++;
      }
      ids[i] = id;
    } else {
      let id = mapT.get(p);
      if (id === undefined) {
        id = nextT;
        mapT.set(p, id);
        nextT++;
      }
      ids[i] = id;
    }
  }
  return { ids, parts, lines, endsNL: parts[last] === '' };
}

/**
 * Myers's greedy search on the middle slices a[a0..a1), b[b0..b1).
 * Returns the run list [{ kind, count }] with kind 0 = keep, 1 = delete,
 * 2 = insert, covering exactly those slices, following the reference rule:
 * furthest point per diagonal, deletion on a tie, no edge pruning, every
 * equal run followed as far as it goes, first path to reach both ends.
 *
 * Revision 3: the V history is back to one array per distance (the flat
 * buffer's doubling copies cost more than they saved), but keeps the
 * x+1 encoding — a fresh typed array is already zero-filled, so 0 marks
 * an unreachable diagonal with no fill pass — the edge diagonals handled
 * outside the inner k loop, and the snakes over 0-based slices.
 */
function myersRuns(a, b, a0, a1, b0, b1) {
  const N = a1 - a0;
  const M = b1 - b0;
  if (N === 0 && M === 0) return [];
  if (N === 0) return [{ kind: 2, count: M }];
  if (M === 0) return [{ kind: 1, count: N }];

  // 0-based views of the middle slices, so the snakes index plainly.
  const aa = a.subarray(a0, a1);
  const bb = b.subarray(b0, b1);

  // vs[d] is the V array for edit distance d: index k+d stores x+1
  // (0 = that diagonal is unreachable; fresh arrays are zero-filled).
  const vs = [];
  const v0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < N && y < M && aa[x] === bb[y]) { x++; y++; }
  v0[0] = x + 1;
  vs.push(v0);
  if (x >= N && y >= M) return [{ kind: 0, count: N }];

  let D = -1;
  let Kend = 0;
  outer: for (let d = 1; d <= N + M; d++) {
    const cur = new Int32Array(2 * d + 1);
    const prev = vs[d - 1];
    // Edge diagonal k = -d: only an insertion is possible.
    {
      const sIns = prev[0];
      if (sIns !== 0 && sIns - 1 - (-d + 1) < M) {
        let nx = sIns - 1;
        let ny = nx + d;
        while (nx < N && ny < M && aa[nx] === bb[ny]) { nx++; ny++; }
        cur[0] = nx + 1;
        if (nx >= N && ny >= M) { vs.push(cur); D = d; Kend = -d; break outer; }
      }
    }
    // Interior diagonals, k from -d+2 to d-2.
    for (let k = -d + 2, ki = 2; k <= d - 2; k += 2, ki += 2) {
      const sDel = prev[ki - 2]; // diagonal k-1 sits at k-1+d-1 = ki-2
      const sIns = prev[ki]; // diagonal k+1 sits at k+1+d-1 = ki
      const canDel = sDel !== 0 && sDel <= N; // x_prev = sDel-1 < N
      const canIns = sIns !== 0 && sIns - 1 - (k + 1) < M;
      if (!canDel && !canIns) continue;
      // Deletion wins the tie (del x = sDel, ins x = sIns-1).
      let nx = canDel && (!canIns || sDel >= sIns - 1) ? sDel : sIns - 1;
      let ny = nx - k;
      while (nx < N && ny < M && aa[nx] === bb[ny]) { nx++; ny++; }
      cur[ki] = nx + 1;
      if (nx >= N && ny >= M) { vs.push(cur); D = d; Kend = k; break outer; }
    }
    // Edge diagonal k = d: only a deletion is possible.
    {
      const sDel = prev[2 * d - 2];
      if (sDel !== 0 && sDel <= N) {
        let nx = sDel;
        let ny = nx - d;
        while (nx < N && ny < M && aa[nx] === bb[ny]) { nx++; ny++; }
        cur[2 * d] = nx + 1;
        if (nx >= N && ny >= M) { vs.push(cur); D = d; Kend = d; break outer; }
      }
    }
    vs.push(cur);
  }
  if (D < 0) throw new Error('diff: search ended without reaching both ends');

  // Walk the script back from (N, M), collecting runs in reverse.
  const rev = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let k = Kend;
  for (let d = D; d >= 1; d--) {
    const prev = vs[d - 1];
    const xEnd = vs[d][k + d] - 1;
    let isDel;
    let xPre;
    if (k === -d) {
      isDel = false;
      xPre = prev[0] - 1;
    } else if (k === d) {
      isDel = true;
      xPre = prev[2 * d - 2];
    } else {
      const sDel = prev[k + d - 2];
      const sIns = prev[k + d];
      const canDel = sDel !== 0 && sDel <= N;
      const canIns = sIns !== 0 && sIns - 1 - (k + 1) < M;
      if (canDel && (!canIns || sDel >= sIns - 1)) {
        isDel = true;
        xPre = sDel;
      } else {
        isDel = false;
        xPre = sIns - 1;
      }
    }
    push(0, xEnd - xPre); // the snake's kept lines
    push(isDel ? 1 : 2, 1); // the one edit
    k = isDel ? k - 1 : k + 1;
  }
  push(0, vs[0][0] - 1); // the d=0 snake from the start
  rev.reverse();
  return rev;
}

/** A line as the patch writes it: op, the line, a newline, "%" on its own
 *  line when the line ended its text with no newline. */
function written(op, parts, i, lines, endsNL) {
  const last = i === lines - 1;
  if (last && !endsNL) return `${op}${parts[i]}\n%\n`;
  return `${op}${parts[i]}\n`;
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const mapT = new Map();
  const mapU = new Map();
  const A = intern(input.old, mapT, mapU);
  const B = intern(input.new, mapT, mapU);
  const a = A.ids;
  const b = B.ids;
  const n = A.lines;
  const m = B.lines;

  // Common prefix, then common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: 0, count: prefix });
  runs.push(...myersRuns(a, b, prefix, n - suffix, prefix, m - suffix));
  if (suffix > 0) runs.push({ kind: 0, count: suffix });

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === 0) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === 1) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', A.parts, at, n, A.endsNL));
      for (let i = 0; i < c.dels; i++) out.push(written('-', A.parts, c.o + i, n, A.endsNL));
      for (let i = 0; i < c.ins; i++) out.push(written('+', B.parts, c.p + i, m, B.endsNL));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', A.parts, at, n, A.endsNL));
  }
  return out.join('');
}
