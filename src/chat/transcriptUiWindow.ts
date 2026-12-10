import type { ChatItem } from "./items.ts";
import type { TranscriptUiMeta } from "./protocol.ts";

/** Items sent per host→webview transcript chunk. */
export const TRANSCRIPT_UI_CHUNK = 25;
/** Below this length the full transcript is sent at once. */
export const TRANSCRIPT_UI_CHUNK_THRESHOLD = 40;
/** Webview requests older rows when scrollTop is within this distance of the top. */
export const TRANSCRIPT_UI_SCROLL_LOAD_PX = 120;

export interface TranscriptUiSlice {
  items: ChatItem[];
  meta?: TranscriptUiMeta;
}

export function initialTranscriptUiOffset(total: number): number {
  if (total <= TRANSCRIPT_UI_CHUNK_THRESHOLD) {
    return 0;
  }
  return Math.max(0, total - TRANSCRIPT_UI_CHUNK);
}

export function sliceTranscriptForUi(
  items: readonly ChatItem[],
  offset: number,
): TranscriptUiSlice {
  const total = items.length;
  if (total === 0) {
    return { items: [] };
  }
  if (total <= TRANSCRIPT_UI_CHUNK_THRESHOLD) {
    return { items: [...items], meta: { offset: 0, total, hasOlder: false } };
  }
  const clamped = Math.min(Math.max(0, offset), total - 1);
  return {
    items: items.slice(clamped),
    meta: { offset: clamped, total, hasOlder: clamped > 0 },
  };
}

export function olderTranscriptChunk(
  items: readonly ChatItem[],
  currentOffset: number,
): { chunk: ChatItem[]; newOffset: number; hasOlder: boolean } | undefined {
  if (items.length <= TRANSCRIPT_UI_CHUNK_THRESHOLD || currentOffset <= 0) {
    return undefined;
  }
  const newOffset = Math.max(0, currentOffset - TRANSCRIPT_UI_CHUNK);
  return {
    chunk: items.slice(newOffset, currentOffset),
    newOffset,
    hasOlder: newOffset > 0,
  };
}