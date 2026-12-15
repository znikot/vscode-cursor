import { renderMarkdown } from "./markdown.ts";
import { enhanceMermaidDiagrams } from "./planMermaidChrome.ts";

export function renderPlanMarkdownHtml(text: string): string {
  let html = renderMarkdown(text);
  html = transformMermaidInHtml(html);
  return html;
}

export function transformMermaidInHtml(html: string): string {
  if (!html.includes("language-mermaid")) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const code of template.content.querySelectorAll("pre > code.language-mermaid")) {
    const pre = code.parentElement;
    if (!pre) {
      continue;
    }
    const div = document.createElement("div");
    div.className = "mermaid";
    div.textContent = (code.textContent ?? "").trim();
    pre.replaceWith(div);
  }
  return template.innerHTML;
}

function mermaidTheme(): "dark" | "default" {
  const root = document.documentElement;
  if (
    root.classList.contains("vscode-dark") ||
    root.classList.contains("vscode-high-contrast") ||
    document.body.classList.contains("vscode-dark") ||
    document.body.classList.contains("vscode-high-contrast")
  ) {
    return "dark";
  }
  return "default";
}

export async function hydratePlanMarkdown(container: HTMLElement): Promise<void> {
  const nodes = container.querySelectorAll<HTMLElement>(".mermaid");
  if (nodes.length === 0) {
    return;
  }
  const mermaid = await import("mermaid");
  mermaid.default.initialize({
    startOnLoad: false,
    securityLevel: "loose",
    theme: mermaidTheme(),
    flowchart: {
      htmlLabels: false,
      useMaxWidth: true,
    },
    sequence: { useMaxWidth: true },
  });
  try {
    await mermaid.default.run({ nodes, suppressErrors: false });
    enhanceMermaidDiagrams(container);
  } catch {
    for (const node of nodes) {
      if (node.querySelector("svg")) {
        continue;
      }
      node.classList.add("mermaid-error");
    }
  }
}