import type { MermaidConfig } from "mermaid";

/**
 * Match VS Code built-in Markdown Mermaid preview (`loadMermaidConfig` in
 * vscode-markdown-mermaid): `dark` in dark / high-contrast, `default` in light.
 */
function isDarkPlanTheme(): boolean {
  const root = document.documentElement;
  return (
    root.classList.contains("vscode-dark") ||
    root.classList.contains("vscode-high-contrast") ||
    document.body.classList.contains("vscode-dark") ||
    document.body.classList.contains("vscode-high-contrast")
  );
}

export function planMermaidInitializeConfig(): MermaidConfig {
  const dark = isDarkPlanTheme();
  return {
    startOnLoad: false,
    securityLevel: "loose",
    theme: dark ? "dark" : "default",
    darkMode: dark,
    flowchart: {
      htmlLabels: false,
      useMaxWidth: true,
    },
    sequence: {
      useMaxWidth: true,
    },
  };
}