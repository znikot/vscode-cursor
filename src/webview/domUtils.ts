export function scrollIntoViewIfSupported(
  element: Element | null | undefined,
  options?: ScrollIntoViewOptions,
): void {
  if (element && typeof (element as HTMLElement).scrollIntoView === "function") {
    (element as HTMLElement).scrollIntoView(options);
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function icon(name: string, extra = ""): string {
  return `<span class="codicon codicon-${escapeHtml(name)}${extra}" aria-hidden="true"></span>`;
}