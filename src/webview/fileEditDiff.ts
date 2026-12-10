export type DiffPreviewRow =
  | { kind: "add"; text: string }
  | { kind: "del"; text: string }
  | { kind: "context"; text: string }
  | { kind: "ellipsis" };

export interface FileEditDiffResult {
  add: number;
  del: number;
  rows: DiffPreviewRow[];
  truncated: boolean;
  oversized?: boolean;
  /** 1-based line in `newText` where the first change appears (for editor reveal). */
  firstChangeLine?: number;
}

const DEFAULT_CONTEXT = 2;
const DEFAULT_MAX_ROWS = 30;
/** Skip inline LCS above this line count — use Open diff instead. */
const MAX_DIFF_LINES = 2_500;
const MAX_DIFF_CELLS = 2_000_000;

type DiffOp = { type: "equal" | "insert" | "delete"; line: string };

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  return text.split("\n");
}

function diffLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const n = oldLines.length;
  const m = newLines.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (oldLines[i - 1] === newLines[j - 1]) {
        dp[i]![j] = dp[i - 1]![j - 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
      }
    }
  }
  const stack: DiffOp[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      stack.push({ type: "equal", line: oldLines[i - 1]! });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i]![j - 1]! >= dp[i - 1]![j]!)) {
      stack.push({ type: "insert", line: newLines[j - 1]! });
      j -= 1;
    } else {
      stack.push({ type: "delete", line: oldLines[i - 1]! });
      i -= 1;
    }
  }
  stack.reverse();
  return stack;
}

function mergeRanges(ranges: [number, number][]): [number, number][] {
  if (ranges.length === 0) {
    return [];
  }
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [sorted[0]!];
  for (let index = 1; index < sorted.length; index += 1) {
    const range = sorted[index]!;
    const last = out[out.length - 1]!;
    if (range[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      out.push(range);
    }
  }
  return out;
}

/** Line-level diff for file-edit cards: stats plus hunk rows with context (not full files). */
export function buildFileEditDiffPreview(
  oldText: string | undefined,
  newText: string,
  options?: { context?: number; maxRows?: number },
): FileEditDiffResult {
  const context = options?.context ?? DEFAULT_CONTEXT;
  const maxRows = options?.maxRows ?? DEFAULT_MAX_ROWS;
  const newLines = splitLines(newText);

  if (oldText === undefined) {
    let truncated = false;
    const rows: DiffPreviewRow[] = [];
    const limit = Math.min(newLines.length, maxRows);
    for (let index = 0; index < limit; index += 1) {
      rows.push({ kind: "add", text: newLines[index]! });
    }
    if (newLines.length > maxRows) {
      rows.push({ kind: "ellipsis" });
      truncated = true;
    }
    return { add: newLines.length, del: 0, rows, truncated, firstChangeLine: newLines.length > 0 ? 1 : undefined };
  }

  const oldLines = splitLines(oldText);
  if (
    oldLines.length > MAX_DIFF_LINES ||
    newLines.length > MAX_DIFF_LINES ||
    oldLines.length * newLines.length > MAX_DIFF_CELLS
  ) {
    return {
      add: 0,
      del: 0,
      rows: [{ kind: "context", text: "File is too large to preview here — use Review." }],
      truncated: true,
      oversized: true,
      firstChangeLine: newLines.length > 0 ? 1 : undefined,
    };
  }
  const ops = diffLineOps(oldLines, newLines);
  let add = 0;
  let del = 0;
  let newLineCursor = 0;
  let firstChangeLine: number | undefined;
  const changeIndexes: number[] = [];
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]!;
    if (op.type === "equal") {
      newLineCursor += 1;
    } else if (op.type === "insert") {
      add += 1;
      if (firstChangeLine === undefined) {
        firstChangeLine = newLineCursor + 1;
      }
      newLineCursor += 1;
    } else {
      del += 1;
      if (firstChangeLine === undefined) {
        firstChangeLine = Math.max(1, newLineCursor + 1);
      }
    }
    if (op.type !== "equal") {
      changeIndexes.push(index);
    }
  }

  if (changeIndexes.length === 0) {
    return { add: 0, del: 0, rows: [], truncated: false, firstChangeLine: newLines.length > 0 ? 1 : undefined };
  }

  const ranges = changeIndexes.map((changeIndex) => [
    Math.max(0, changeIndex - context),
    Math.min(ops.length - 1, changeIndex + context),
  ] as [number, number]);
  const merged = mergeRanges(ranges);

  const rows: DiffPreviewRow[] = [];
  let truncated = false;
  let prevEnd = -1;

  outer: for (const [start, end] of merged) {
    if (rows.length > 0 && start > prevEnd + 1) {
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      rows.push({ kind: "ellipsis" });
    }
    for (let index = start; index <= end; index += 1) {
      if (rows.length >= maxRows) {
        truncated = true;
        break outer;
      }
      const op = ops[index]!;
      if (op.type === "equal") {
        rows.push({ kind: "context", text: op.line });
      } else if (op.type === "insert") {
        rows.push({ kind: "add", text: op.line });
      } else {
        rows.push({ kind: "del", text: op.line });
      }
    }
    prevEnd = end;
  }

  if (!truncated) {
    const lastRange = merged[merged.length - 1]!;
    truncated = changeIndexes.some((changeIndex) => changeIndex > lastRange[1]);
  }

  if (truncated && rows[rows.length - 1]?.kind !== "ellipsis") {
    rows.push({ kind: "ellipsis" });
  }

  return { add, del, rows, truncated, firstChangeLine };
}

/** 1-based line in the post-edit file where the first insert appears (for editor reveal). */
export function firstChangeLineInNewFile(oldText: string | undefined, newText: string): number | undefined {
  const oldLines = splitLines(oldText ?? "");
  const newLines = splitLines(newText);
  if (newLines.length === 0) {
    return undefined;
  }
  if (
    oldLines.length > MAX_DIFF_LINES ||
    newLines.length > MAX_DIFF_LINES ||
    oldLines.length * newLines.length > MAX_DIFF_CELLS
  ) {
    return 1;
  }
  const ops = diffLineOps(oldLines, newLines);
  let newLine = 0;
  for (const op of ops) {
    if (op.type === "equal") {
      newLine += 1;
    } else if (op.type === "insert") {
      return newLine + 1;
    }
  }
  if (oldLines.length === 0 && newLines.length > 0) {
    return 1;
  }
  return newLine > 0 ? newLine : 1;
}