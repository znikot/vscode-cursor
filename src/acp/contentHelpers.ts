export function contentText(content: unknown): string | undefined {
  if (typeof content === "string") {
    return content;
  }
  if (content && typeof content === "object") {
    const record = content as { type?: string; text?: unknown };
    if (typeof record.text === "string") {
      return record.text;
    }
  }
  return undefined;
}