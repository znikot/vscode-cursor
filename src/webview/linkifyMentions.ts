/**
 * Turn `@path/to/file.ts:12-20` mentions into links that open the file in the
 * editor. Code spans/fences are left untouched.
 */
export function linkifyMentions(text: string): string {
  const segments = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith("`")) {
        return segment;
      }
      return segment.replace(
        /(^|[\s(<])@([A-Za-z0-9_.\-/\\]+\.[A-Za-z0-9]+)(?::(\d+)(?:-(\d+))?)?/g,
        (_match, prefix: string, file: string, line?: string, endLine?: string) => {
          const label = `@${file}${line ? `:${line}${endLine ? `-${endLine}` : ""}` : ""}`;
          const params = new URLSearchParams({ file });
          if (line) {
            params.set("line", line);
          }
          if (endLine) {
            params.set("endLine", endLine);
          }
          return `${prefix}[${label}](#file=${params.toString()})`;
        },
      );
    })
    .join("");
}