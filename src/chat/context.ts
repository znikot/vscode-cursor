import * as vscode from "vscode";
import * as path from "node:path";
import { nextItemId, type ContextChip } from "./items.ts";

export interface ContextOptions {
  maxChars: number;
}

function workspaceRelative(uri: vscode.Uri): string {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (folder) {
    return path.relative(folder.uri.fsPath, uri.fsPath) || path.basename(uri.fsPath);
  }
  return uri.fsPath;
}

function clamp(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  return { text: `${text.slice(0, maxChars)}\n… (truncated)`, truncated: true };
}

/** Chip for the current selection of the active editor. */
export function selectionChip(editor: vscode.TextEditor, options: ContextOptions): ContextChip | undefined {
  const selection = editor.selection;
  if (selection.isEmpty) {
    return undefined;
  }
  const raw = editor.document.getText(selection);
  if (raw.trim().length === 0) {
    return undefined;
  }
  const { text } = clamp(raw, options.maxChars);
  const start = selection.start.line + 1;
  const end = selection.end.line + 1;
  const relative = workspaceRelative(editor.document.uri);
  return {
    id: nextItemId("ctx"),
    kind: "selection",
    label: `${path.basename(relative)}:${start === end ? start : `${start}-${end}`}`,
    detail: `${relative}:${start === end ? start : `${start}-${end}`}`,
    path: editor.document.uri.fsPath,
    range: { start, end },
    language: editor.document.languageId,
    text,
  };
}

/** Chip for a whole file (content is referenced, not inlined). */
export function fileChip(uri: vscode.Uri, editor?: vscode.TextEditor): ContextChip {
  const relative = workspaceRelative(uri);
  const line = editor && editor.document.uri.toString() === uri.toString() ? editor.selection.active.line + 1 : undefined;
  return {
    id: nextItemId("ctx"),
    kind: "file",
    label: path.basename(relative),
    detail: line ? `${relative}:${line}` : relative,
    path: uri.fsPath,
    ...(line ? { range: { start: line, end: line } } : {}),
    language: editor?.document.languageId,
  };
}

/** Chip with workspace diagnostics for one file, or for the whole workspace. */
export async function diagnosticsChip(uri: vscode.Uri | undefined, options: ContextOptions): Promise<ContextChip> {
  const all = vscode.languages.getDiagnostics();
  const relevant = uri ? all.filter(([diagnosticUri]) => diagnosticUri.toString() === uri.toString()) : all;
  const lines: string[] = [];
  for (const [diagnosticUri, diagnostics] of relevant) {
    const shown = diagnostics.filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning).slice(0, 50);
    if (shown.length === 0) {
      continue;
    }
    lines.push(workspaceRelative(diagnosticUri));
    for (const diagnostic of shown) {
      const severity = vscode.DiagnosticSeverity[diagnostic.severity] ?? "Info";
      lines.push(`  ${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1} ${severity}: ${diagnostic.message}`);
    }
  }
  const { text } = clamp(lines.join("\n"), options.maxChars);
  return {
    id: nextItemId("ctx"),
    kind: "diagnostics",
    label: uri ? `Diagnostics: ${path.basename(uri.fsPath)}` : "Workspace diagnostics",
    detail: `${lines.length} line(s)`,
    ...(uri ? { path: uri.fsPath } : {}),
    text: text.length > 0 ? text : "(no warnings or errors)",
  };
}

/** Render a chip into an ACP text content block. */
export function chipToPromptSection(chip: ContextChip): string {
  if (chip.kind === "file") {
    const location = chip.detail ?? chip.label;
    return `Referenced file: ${location}`;
  }
  if (chip.kind === "diagnostics") {
    return `Diagnostics context:\n${chip.text ?? ""}`;
  }
  const header = `Selected ${chip.language ?? "code"} from ${chip.detail ?? chip.label}`;
  return `${header}\n\`\`\`${chip.language ?? ""}\n${chip.text ?? ""}\n\`\`\``;
}
