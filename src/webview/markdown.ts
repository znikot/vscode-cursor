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

/** Beyond this length, cap markdown reparses while streaming (marked + DOMPurify each frame is costly). */
const STREAM_MARKDOWN_LENGTH_THRESHOLD = 2_500;
const STREAM_MARKDOWN_MIN_INTERVAL_MS = 100;

interface StreamMarkdownState {
  lastAt: number;
  timer?: ReturnType<typeof setTimeout>;
  pendingText: string;
  body: HTMLElement;
}

const streamMarkdownById = new Map<string, StreamMarkdownState>();

export function clearAssistantMarkdownThrottle(id: string): void {
  const state = streamMarkdownById.get(id);
  if (state?.timer) {
    clearTimeout(state.timer);
  }
  streamMarkdownById.delete(id);
}

export function clearAllAssistantMarkdownThrottles(): void {
  for (const state of streamMarkdownById.values()) {
    if (state.timer) {
      clearTimeout(state.timer);
    }
  }
  streamMarkdownById.clear();
}

function paintAssistantMarkdown(state: StreamMarkdownState): void {
  state.body.innerHTML = renderMarkdown(state.pendingText);
  state.lastAt = Date.now();
}

export function renderAssistantMarkdown(
  body: HTMLElement,
  id: string,
  text: string,
  streaming: boolean,
): void {
  if (!streaming || text.length < STREAM_MARKDOWN_LENGTH_THRESHOLD) {
    clearAssistantMarkdownThrottle(id);
    body.innerHTML = renderMarkdown(text);
    return;
  }

  let state = streamMarkdownById.get(id);
  if (!state) {
    state = { lastAt: 0, pendingText: text, body };
    streamMarkdownById.set(id, state);
  }
  state.pendingText = text;
  state.body = body;

  const elapsed = Date.now() - state.lastAt;
  if (state.lastAt === 0 || elapsed >= STREAM_MARKDOWN_MIN_INTERVAL_MS) {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    paintAssistantMarkdown(state);
    return;
  }
  if (state.timer) {
    return;
  }
  state.timer = setTimeout(() => {
    state.timer = undefined;
    paintAssistantMarkdown(state);
  }, STREAM_MARKDOWN_MIN_INTERVAL_MS - elapsed);
}