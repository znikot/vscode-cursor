import type { ThinkingItem } from "../chat/items.ts";

export function thinkingSummaryLabel(item: Pick<ThinkingItem, "streaming" | "at" | "endedAt">): string {
  if (item.streaming) {
    return "Thinking…";
  }
  if (item.endedAt !== undefined && item.endedAt > item.at) {
    const seconds = Math.max(1, Math.round((item.endedAt - item.at) / 1000));
    return `Thought for ${seconds}s`;
  }
  return "Thought";
}

export function thoughtBlockOpen(streaming: boolean): boolean {
  return streaming;
}

/** Label for an explicit `think` tool card (same wording as streamed reasoning). */
export function thinkToolSummaryLabel(status: string, startedAt: number, endedAt?: number): string {
  if (status === "pending" || status === "in_progress") {
    return "Thinking…";
  }
  if (endedAt !== undefined && endedAt > startedAt) {
    const seconds = Math.max(1, Math.round((endedAt - startedAt) / 1000));
    return `Thought for ${seconds}s`;
  }
  return "Thought";
}