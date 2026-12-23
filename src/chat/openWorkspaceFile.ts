import * as vscode from "vscode";

function selectionRange(
  document: vscode.TextDocument,
  line: number,
  endLine?: number,
): vscode.Range {
  const startLine = Math.min(line - 1, Math.max(0, document.lineCount - 1));
  const end = Math.min(Math.max(startLine, (endLine ?? line) - 1), Math.max(0, document.lineCount - 1));
  const start = new vscode.Position(startLine, 0);
  const endPosition = new vscode.Position(end, document.lineAt(end).text.length);
  return new vscode.Range(start, endPosition);
}

/**
 * Open an on-disk file with the user's default editor, including custom editors
 * such as a Markdown editor chosen for `*.md`.
 */
// AI-assisted: vscode.open respects editorAssociations; showTextDocument always forces the text editor
export async function openWorkspaceFile(
  uri: vscode.Uri,
  line?: number,
  endLine?: number,
): Promise<void> {
  const options: vscode.TextDocumentShowOptions = {
    preview: false,
    viewColumn: vscode.ViewColumn.Active,
  };
  let range: vscode.Range | undefined;
  if (line && line > 0) {
    const document = await vscode.workspace.openTextDocument(uri);
    range = selectionRange(document, line, endLine);
    options.selection = range;
  }
  await vscode.commands.executeCommand("vscode.open", uri, options);
  if (!range) {
    return;
  }
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.toString() !== uri.toString()) {
    return;
  }
  editor.selection = new vscode.Selection(range.start, range.end);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}
