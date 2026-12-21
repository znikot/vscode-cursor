export type MarkdownFileLinkTarget = {
  path: string;
  line?: number;
  endLine?: number;
};

/** Parse `#file=…`, `@`-style query links, relative paths, and `:line` / `#Lline` suffixes. */
export function parseMarkdownFileLinkHref(href: string): MarkdownFileLinkTarget | undefined {
  const trimmed = href.trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith("#file=")) {
    const params = new URLSearchParams(trimmed.slice("#file=".length));
    const file = params.get("file");
    if (!file) {
      return undefined;
    }
    const line = params.get("line");
    const endLine = params.get("endLine");
    return {
      path: file,
      ...(line ? { line: Number(line) } : {}),
      ...(endLine ? { endLine: Number(endLine) } : {}),
    };
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("mailto:")) {
    return undefined;
  }

  if (trimmed.startsWith("#") && !trimmed.startsWith("#file=")) {
    return undefined;
  }

  if (trimmed.startsWith("file://")) {
    try {
      const decoded = decodeURIComponent(trimmed.replace(/^file:\/\//i, ""));
      return parsePathWithLineAndFragment(decoded);
    } catch {
      return undefined;
    }
  }

  return parsePathWithLineAndFragment(trimmed);
}

function parsePathWithLineAndFragment(href: string): MarkdownFileLinkTarget | undefined {
  let pathPart = href;
  let fragment = "";
  const hashIdx = pathPart.indexOf("#");
  if (hashIdx >= 0) {
    fragment = pathPart.slice(hashIdx + 1);
    pathPart = pathPart.slice(0, hashIdx);
  }

  const queryIdx = pathPart.indexOf("?");
  if (queryIdx >= 0) {
    pathPart = pathPart.slice(0, queryIdx);
  }

  let line: number | undefined;
  let endLine: number | undefined;

  const colonLine = pathPart.match(/^(.+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?$/);
  if (colonLine) {
    pathPart = colonLine[1];
    line = Number(colonLine[2]);
    endLine = colonLine[3] ? Number(colonLine[3]) : undefined;
  }

  if (fragment) {
    const frag = fragment.match(/^L?(\d+)(?:-L?(\d+))?$/i);
    if (frag) {
      line = Number(frag[1]);
      endLine = frag[2] ? Number(frag[2]) : endLine;
    }
  }

  const path = decodeURIComponent(pathPart).trim();
  if (!looksLikeWorkspaceFilePath(path)) {
    return undefined;
  }

  return { path, ...(line ? { line } : {}), ...(endLine ? { endLine } : {}) };
}

export function looksLikeWorkspaceFilePath(path: string): boolean {
  if (!path || /^https?:\/\//i.test(path)) {
    return false;
  }
  if (path.startsWith("#")) {
    return false;
  }
  if (/\.[A-Za-z0-9]{1,16}$/.test(path)) {
    return true;
  }
  return path.includes("/") || path.includes("\\");
}

function fileLinkHref(target: MarkdownFileLinkTarget): string {
  const params = new URLSearchParams({ file: target.path });
  if (target.line) {
    params.set("line", String(target.line));
  }
  if (target.endLine) {
    params.set("endLine", String(target.endLine));
  }
  return `#file=${params.toString()}`;
}

/** Rewrite relative / workspace file anchors to `#file=` links the transcript click handler understands. */
export function rewriteWorkspaceFileLinksInHtml(html: string): string {
  if (!html.includes("<a ")) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const anchor of template.content.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#file=")) {
      continue;
    }
    const target = parseMarkdownFileLinkHref(href);
    if (!target) {
      continue;
    }
    anchor.setAttribute("href", fileLinkHref(target));
  }
  return template.innerHTML;
}