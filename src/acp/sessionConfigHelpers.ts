import type { SessionConfigOption } from "./protocol.ts";

export function flattenSessionConfigOptions(
  option: SessionConfigOption,
): { value: string; name: string; description?: string }[] {
  const groups = option.options ?? [];
  const flat: { value: string; name: string; description?: string }[] = [];
  for (const entry of groups) {
    if ("group" in entry) {
      flat.push(
        ...entry.options.map((value) => ({
          value: value.value,
          name: value.name,
          ...(value.description ? { description: value.description } : {}),
        })),
      );
    } else if ("value" in entry) {
      flat.push({
        value: entry.value,
        name: entry.name,
        ...(entry.description ? { description: entry.description } : {}),
      });
    }
  }
  return flat;
}