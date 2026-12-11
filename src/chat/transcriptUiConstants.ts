/** Items sent per host→webview transcript chunk. */
export const TRANSCRIPT_UI_CHUNK = 25;
/** Below this length the full transcript is sent at once. */
export const TRANSCRIPT_UI_CHUNK_THRESHOLD = 40;
/** Webview requests older rows when scrollTop is within this distance of the top; also used for stick-to-bottom. */
export const TRANSCRIPT_UI_SCROLL_LOAD_PX = 120;