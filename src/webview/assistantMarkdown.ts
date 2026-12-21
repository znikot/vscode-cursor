import { hydratePlanMarkdown, renderRichMarkdownHtml } from "./planMarkdown.ts";

interface StreamMarkdownState {
  body: HTMLElement;
  text: string;
  streaming: boolean;
  rafId?: number;
  hydrateGeneration: number;
}

const streamMarkdownById = new Map<string, StreamMarkdownState>();

function paintAssistantMarkdown(state: StreamMarkdownState): void {
  state.body.innerHTML = renderRichMarkdownHtml(state.text, {
    allowTaskListInputs: true,
    mermaidTransform: !state.streaming,
  });
}

function scheduleMermaidHydrate(state: StreamMarkdownState): void {
  const generation = state.hydrateGeneration;
  const container = state.body;
  void hydratePlanMarkdown(container).then(() => {
    if (generation !== state.hydrateGeneration) {
      return;
    }
  });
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
  state.hydrateGeneration += 1;
  streamMarkdownById.delete(id);
}

export function clearAllAssistantMarkdownThrottles(): void {
  for (const state of streamMarkdownById.values()) {
    cancelScheduledPaint(state);
    state.hydrateGeneration += 1;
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
    state = { body, text, streaming, hydrateGeneration: 0 };
    streamMarkdownById.set(id, state);
  } else {
    state.body = body;
    state.text = text;
    state.streaming = streaming;
  }

  if (!streaming) {
    cancelScheduledPaint(state);
    paintAssistantMarkdown(state);
    scheduleMermaidHydrate(state);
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
      scheduleMermaidHydrate(current);
      streamMarkdownById.delete(id);
    }
  });
}