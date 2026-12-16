import katex from "katex";

const SLOT_PREFIX = "\uE000MATH";
const SLOT_SUFFIX = "\uE001";

function slotToken(index: number): string {
  return `${SLOT_PREFIX}${index}${SLOT_SUFFIX}`;
}

function renderTex(tex: string, displayMode: boolean): string {
  return katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    strict: "ignore",
    output: "html",
  });
}

/**
 * Replace math delimiters with opaque tokens before `marked` runs so LaTeX
 * (underscores, backslashes, etc.) is not interpreted as Markdown.
 */
export function extractMathToPlaceholders(source: string): { text: string; renders: string[] } {
  const renders: string[] = [];
  const push = (tex: string, displayMode: boolean): string => {
    const index = renders.length;
    renders.push(renderTex(tex, displayMode));
    return slotToken(index);
  };

  let text = source;

  text = text.replace(/```(?:math|latex)\n([\s\S]*?)```/g, (_match, tex: string) => push(tex.trim(), true));
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_match, tex: string) => push(tex.trim(), true));
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_match, tex: string) => push(tex.trim(), true));
  text = text.replace(/\\\(([\s\S]+?)\\\)/g, (_match, tex: string) => push(tex.trim(), false));
  text = text.replace(/(?<![\\$])\$(?!\$)([^\$\n]+?)\$(?!\$)/g, (_match, tex: string) => push(tex.trim(), false));

  return { text, renders };
}

export function restoreMathPlaceholders(html: string, renders: string[]): string {
  return html.replace(
    new RegExp(`${SLOT_PREFIX}(\\d+)${SLOT_SUFFIX}`, "g"),
    (_match, index: string) => renders[Number(index)] ?? "",
  );
}