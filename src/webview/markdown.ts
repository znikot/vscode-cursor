import { marked } from "marked";
import DOMPurify from "dompurify";
import { linkifyMentions } from "./linkifyMentions.ts";

marked.setOptions({ gfm: true, breaks: true });

export function renderMarkdown(text: string): string {
  const html = marked.parse(linkifyMentions(text), { async: false }) as string;
  const sanitized = DOMPurify.sanitize(html, {
    FORBID_TAGS: ["style", "script", "iframe", "form", "input", "button"],
    FORBID_ATTR: ["style", "onerror", "onload"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  });
  return wrapMarkdownTables(sanitized);
}

/** Scroll wide GFM tables inside the bubble instead of widening the chat panel. */
function wrapMarkdownTables(html: string): string {
  if (!html.includes("<table")) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const table of template.content.querySelectorAll("table")) {
    if (table.parentElement?.classList.contains("md-table-scroll")) {
      continue;
    }
    const wrap = document.createElement("div");
    wrap.className = "md-table-scroll";
    table.replaceWith(wrap);
    wrap.appendChild(table);
  }
  return template.innerHTML;
}

interface StreamMarkdownState {
  body: HTMLElement;
  text: string;
  streaming: boolean;
  rafId?: number;
}

const streamMarkdownById = new Map<string, StreamMarkdownState>();

function paintAssistantMarkdown(state: StreamMarkdownState): void {
  state.body.innerHTML = renderMarkdown(state.text);
}

function cancelScheduledPaint(state: StreamMarkdownState): void {
  if (state.rafId !== undefined) {
    cancelAnimationFrame(state.rafId);
    state.rafId = undefined;
  }
}

export function clearAssistantMarkdownThrottle(id: string): void {
  const state = streamMarkdownById.get(id);
  if (!state) {
    return;
  }
  cancelScheduledPaint(state);
  streamMarkdownById.delete(id);
}

export function clearAllAssistantMarkdownThrottles(): void {
  for (const state of streamMarkdownById.values()) {
    cancelScheduledPaint(state);
  }
  streamMarkdownById.clear();
}

export function renderAssistantMarkdown(
  body: HTMLElement,
  id: string,
  text: string,
  streaming: boolean,
): void {
  let state = streamMarkdownById.get(id);
  if (!state) {
    state = { body, text, streaming };
    streamMarkdownById.set(id, state);
  } else {
    state.body = body;
    state.text = text;
    state.streaming = streaming;
  }

  if (!streaming) {
    cancelScheduledPaint(state);
    paintAssistantMarkdown(state);
    streamMarkdownById.delete(id);
    return;
  }

  if (state.rafId !== undefined) {
    return;
  }

  state.rafId = requestAnimationFrame(() => {
    state.rafId = undefined;
    const current = streamMarkdownById.get(id);
    if (!current) {
      return;
    }
    paintAssistantMarkdown(current);
    if (!current.streaming) {
      streamMarkdownById.delete(id);
    }
  });
}