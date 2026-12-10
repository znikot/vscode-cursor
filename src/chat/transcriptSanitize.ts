/** Cursor agent harness markup that must not appear in the chat transcript UI. */
const HARNESS_BLOCK_RE =
  /<system_(?:notification|reminder)>[\s\S]*?<\/system_(?:notification|reminder)>\s*/gi;

export function stripCursorHarnessMarkup(text: string): string {
  if (!text.includes("<system_") && !text.includes("<SYSTEM_")) {
    return text;
  }
  return text.replace(HARNESS_BLOCK_RE, "");
}