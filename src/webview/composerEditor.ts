import type { ContextChip } from "../chat/items.ts";

export const COMPOSER_TOKEN_CLASS = "composer-token";
const ZWSP = "\u200b";

export interface ComposerTriggerQuery {
  query: string;
  range: Range;
}

export interface SerializedComposer {
  text: string;
  mentions: ContextChip[];
}

export type ComposerLayoutPart =
  | { type: "text"; text: string }
  | { type: "mention"; chip: ContextChip };

function isToken(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.classList.contains(COMPOSER_TOKEN_CLASS);
}

function normalizedText(value: string): string {
  return value.replaceAll(ZWSP, "");
}

function selectionInRoot(root: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (!root.contains(range.endContainer)) {
    return null;
  }
  return range;
}

/** Plain text before the caret, with each inline chip as U+FFFC. */
export function textBeforeCaret(root: HTMLElement): string | null {
  const range = selectionInRoot(root);
  if (!range) {
    return null;
  }
  const endContainer = range.endContainer;
  const endOffset = range.endOffset;
  let result = "";
  let done = false;

  const visit = (node: Node): void => {
    if (done) {
      return;
    }
    if (node === endContainer) {
      if (node.nodeType === Node.TEXT_NODE) {
        result += normalizedText(node.textContent?.slice(0, endOffset) ?? "");
      }
      done = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      result += normalizedText(node.textContent ?? "");
      return;
    }
    if (node.nodeName === "BR") {
      result += "\n";
      return;
    }
    if (isToken(node)) {
      result += "\uFFFC";
      return;
    }
    for (const child of node.childNodes) {
      visit(child);
      if (done) {
        return;
      }
    }
  };

  for (const child of root.childNodes) {
    visit(child);
    if (done) {
      break;
    }
  }
  return result;
}

function resolveTextOffset(root: HTMLElement, target: number): { node: Node; offset: number } | null {
  let index = 0;

  const visit = (node: Node): { node: Node; offset: number } | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? "";
      const text = normalizedText(raw);
      if (target <= index + text.length) {
        const local = target - index;
        if (local <= 0) {
          return { node, offset: 0 };
        }
        let seen = 0;
        for (let i = 0; i < raw.length; i += 1) {
          if (raw[i] === ZWSP) {
            continue;
          }
          seen += 1;
          if (seen === local) {
            return { node, offset: i + 1 };
          }
        }
        return { node, offset: raw.length };
      }
      index += text.length;
      return null;
    }
    if (node.nodeName === "BR") {
      if (target <= index) {
        return { node: root, offset: Array.from(root.childNodes).indexOf(node as ChildNode) };
      }
      if (target === index + 1) {
        const next = (node as ChildNode).nextSibling;
        if (next) {
          return { node: next, offset: 0 };
        }
        return { node: root, offset: root.childNodes.length };
      }
      index += 1;
      return null;
    }
    if (isToken(node)) {
      if (target <= index) {
        return { node: root, offset: Array.from(root.childNodes).indexOf(node as ChildNode) };
      }
      if (target <= index + 1) {
        const next = (node as ChildNode).nextSibling;
        if (next) {
          return { node: next, offset: 0 };
        }
        return { node: root, offset: root.childNodes.length };
      }
      index += 1;
      return null;
    }
    for (const child of node.childNodes) {
      const found = visit(child);
      if (found) {
        return found;
      }
    }
    return null;
  };

  for (const child of root.childNodes) {
    const found = visit(child);
    if (found) {
      return found;
    }
  }
  if (target === index) {
    return { node: root, offset: root.childNodes.length };
  }
  return null;
}

function rangeFromTextSpan(root: HTMLElement, start: number, end: number): Range | null {
  const startPos = resolveTextOffset(root, start);
  const endPos = resolveTextOffset(root, end);
  if (!startPos || !endPos) {
    return null;
  }
  const range = document.createRange();
  try {
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
  } catch {
    return null;
  }
  return range;
}

export function mentionQueryAtCaret(root: HTMLElement): ComposerTriggerQuery | undefined {
  const before = textBeforeCaret(root);
  if (before === null) {
    return undefined;
  }
  const match = /(^|[\s(\uFFFC])@([^@\n]*)$/.exec(before);
  if (!match) {
    return undefined;
  }
  const query = match[2] ?? "";
  const atIndex = before.length - query.length - 1;
  const range = rangeFromTextSpan(root, atIndex, before.length);
  if (!range) {
    return undefined;
  }
  return { query, range };
}

export function commandQueryAtCaret(root: HTMLElement): ComposerTriggerQuery | undefined {
  const before = textBeforeCaret(root);
  if (before === null) {
    return undefined;
  }
  const match = /(^|\n)\/([a-zA-Z0-9_-]*)$/.exec(before);
  if (!match) {
    return undefined;
  }
  const query = match[2] ?? "";
  const slashIndex = before.length - query.length - 1;
  const range = rangeFromTextSpan(root, slashIndex, before.length);
  if (!range) {
    return undefined;
  }
  return { query, range };
}

export function chipFromToken(element: HTMLElement): ContextChip | null {
  const id = element.dataset.mentionId;
  const kind = element.dataset.kind as ContextChip["kind"] | undefined;
  const label = element.dataset.label;
  if (!id || !kind || !label) {
    return null;
  }
  const path = element.dataset.path;
  const detail = element.dataset.detail;
  const rangeStart = element.dataset.rangeStart;
  const rangeEnd = element.dataset.rangeEnd;
  return {
    id,
    kind,
    label,
    ...(detail ? { detail } : {}),
    ...(path ? { path } : {}),
    ...(rangeStart && rangeEnd
      ? { range: { start: Number(rangeStart), end: Number(rangeEnd) } }
      : {}),
  };
}

export function serializeComposer(root: HTMLElement): SerializedComposer {
  const mentions: ContextChip[] = [];
  const parts: string[] = [];

  const pushText = (chunk: string): void => {
    if (chunk.length === 0) {
      return;
    }
    const last = parts[parts.length - 1];
    if (last !== undefined && !/\s$/.test(last) && !/^\s/.test(chunk) && last !== "\n") {
      parts.push(" ");
    }
    parts.push(chunk);
  };

  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText(normalizedText(node.textContent ?? ""));
    } else if (node.nodeName === "BR") {
      parts.push("\n");
    } else if (isToken(node)) {
      const chip = chipFromToken(node);
      if (chip) {
        mentions.push(chip);
      }
    }
  }

  return { text: parts.join("").replace(/\n{3,}/g, "\n\n").trim(), mentions };
}

function appendLayoutText(parts: ComposerLayoutPart[], chunk: string): void {
  if (chunk.length === 0) {
    return;
  }
  const last = parts[parts.length - 1];
  if (last?.type === "text") {
    last.text += chunk;
    return;
  }
  parts.push({ type: "text", text: chunk });
}

function walkComposerLayout(node: Node, parts: ComposerLayoutPart[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    appendLayoutText(parts, normalizedText(node.textContent ?? ""));
    return;
  }
  if (node.nodeName === "BR") {
    appendLayoutText(parts, "\n");
    return;
  }
  if (isToken(node)) {
    const chip = chipFromToken(node);
    if (chip) {
      parts.push({ type: "mention", chip });
    }
    return;
  }
  for (const child of node.childNodes) {
    walkComposerLayout(child, parts);
  }
}

/** Composer text and inline chips in reading order, for the sent user bubble. */
// AI-assisted: serialize @ file chips at their original positions
export function serializeComposerLayout(root: HTMLElement): ComposerLayoutPart[] {
  const parts: ComposerLayoutPart[] = [];
  for (const child of root.childNodes) {
    walkComposerLayout(child, parts);
  }
  const first = parts[0];
  if (first?.type === "text") {
    first.text = first.text.replace(/^\s+/, "");
    if (first.text.length === 0) {
      parts.shift();
    }
  }
  const last = parts[parts.length - 1];
  if (last?.type === "text") {
    last.text = last.text.replace(/\s+$/, "");
    if (last.text.length === 0) {
      parts.pop();
    }
  }
  return parts;
}

export function clearComposer(root: HTMLElement): void {
  root.textContent = "";
  syncComposerEmptyState(root);
}

export function isComposerUndoKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
): boolean {
  if (event.altKey || !(event.metaKey || event.ctrlKey) || event.shiftKey) {
    return false;
  }
  return event.key === "z" || event.key === "Z";
}

export function isComposerRedoKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
): boolean {
  if (event.altKey || !(event.metaKey || event.ctrlKey)) {
    return false;
  }
  const key = event.key.toLowerCase();
  return (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey && !event.metaKey);
}

/** Webviews: stop VS Code from eating undo; use the browser undo stack on the composer. */
export function applyComposerHistory(root: HTMLElement, direction: "undo" | "redo"): boolean {
  root.focus();
  const command = direction === "undo" ? "undo" : "redo";
  let ok = false;
  try {
    ok = document.execCommand(command, false);
  } catch {
    ok = false;
  }
  if (ok) {
    syncComposerEmptyState(root);
  }
  return ok;
}

export function insertPlainText(root: HTMLElement, text: string): void {
  root.focus();
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && typeof document.execCommand === "function") {
    try {
      if (document.execCommand("insertText", false, text)) {
        syncComposerEmptyState(root);
        return;
      }
    } catch {
      // fall through
    }
  }
  if (!selection || selection.rangeCount === 0) {
    root.appendChild(document.createTextNode(text));
    syncComposerEmptyState(root);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  range.insertNode(document.createTextNode(text));
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  syncComposerEmptyState(root);
}

export function replaceTextRange(root: HTMLElement, start: number, end: number, text: string): void {
  const range = rangeFromTextSpan(root, start, end);
  if (!range) {
    insertPlainText(root, text);
    return;
  }
  range.deleteContents();
  if (text.length > 0) {
    range.insertNode(document.createTextNode(text));
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  syncComposerEmptyState(root);
}

/** Place the caret where typing should continue after `node` (inside text nodes for IME). */
export function placeCaretAfter(node: Node): void {
  const range = document.createRange();
  if (node.nodeType === Node.TEXT_NODE) {
    range.setStart(node, node.textContent?.length ?? 0);
  } else {
    range.setStartAfter(node);
  }
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function insertLineBreak(root: HTMLElement): void {
  root.focus();
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    root.appendChild(document.createElement("br"));
    syncComposerEmptyState(root);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const br = document.createElement("br");
  range.insertNode(br);
  const spacer = document.createTextNode(ZWSP);
  br.after(spacer);
  placeCaretAfter(spacer);
  syncComposerEmptyState(root);
}

export function insertMentionToken(root: HTMLElement, token: HTMLElement, replaceRange: Range): void {
  replaceRange.deleteContents();
  replaceRange.insertNode(token);
  const spacer = document.createTextNode(` ${ZWSP}`);
  token.after(spacer);
  placeCaretAfter(spacer);
  syncComposerEmptyState(root);
}

export function applyMentionQueryText(root: HTMLElement, range: Range, text: string): void {
  range.deleteContents();
  const textNode = document.createTextNode(text);
  range.insertNode(textNode);
  placeCaretAfter(textNode);
  syncComposerEmptyState(root);
}

export function syncComposerEmptyState(root: HTMLElement): void {
  const { text, mentions } = serializeComposer(root);
  root.classList.toggle("is-empty", text.length === 0 && mentions.length === 0);
}

export function resizeComposer(root: HTMLElement): void {
  root.style.height = "auto";
  root.style.height = `${Math.min(Math.max(root.scrollHeight, 52), 200)}px`;
}
