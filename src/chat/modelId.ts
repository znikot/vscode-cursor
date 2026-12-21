/** Parse Cursor ACP model ids such as `gpt-5[reasoning=medium,fast=false]`. */

export interface ParsedModelId {
  base: string;
  params: Record<string, string>;
}

export function parseModelId(modelId: string): ParsedModelId {
  const match = /^(.+?)\[(.+)]$/.exec(modelId);
  if (!match) {
    return { base: modelId, params: {} };
  }
  const base = match[1] as string;
  const bracket = (match[2] ?? "") as string;
  const params: Record<string, string> = {};
  for (const segment of bracket.split(",")) {
    const eq = segment.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    params[segment.slice(0, eq).trim()] = segment.slice(eq + 1).trim();
  }
  return { base, params };
}

export function formatModelId(base: string, params: Record<string, string>): string {
  const keys = Object.keys(params);
  if (keys.length === 0) {
    return base;
  }
  return `${base}[${keys.map((key) => `${key}=${params[key]}`).join(",")}]`;
}

export function withFastParam(modelId: string, fast: boolean): string {
  const parsed = parseModelId(modelId);
  return formatModelId(parsed.base, { ...parsed.params, fast: fast ? "true" : "false" });
}

/** Find an advertised model that matches `source` with the desired Fast flag. */
export function resolveAdvertisedFastModel(
  sourceModelId: string,
  available: { modelId: string }[],
  fast: boolean,
): string | undefined {
  const ids = new Set(available.map((model) => model.modelId));
  const preferred = withFastParam(sourceModelId, fast);
  if (ids.has(preferred)) {
    return preferred;
  }
  const { base, params } = parseModelId(sourceModelId);
  if (!fast) {
    const withoutFast = { ...params };
    delete withoutFast.fast;
    const noFastFlag = formatModelId(base, withoutFast);
    if (ids.has(noFastFlag)) {
      return noFastFlag;
    }
  }
  for (const model of available) {
    const candidate = parseModelId(model.modelId);
    if (candidate.base !== base) {
      continue;
    }
    const sameExceptFast = Object.keys(params).every(
      (key) => key === "fast" || candidate.params[key] === params[key],
    );
    if (!sameExceptFast) {
      continue;
    }
    if ((candidate.params.fast === "true") === fast) {
      return model.modelId;
    }
  }
  return undefined;
}

/** Advertised model that the picker shows as Auto (`default`, `default[]`, or `auto`). */
// AI-assisted: identify the Auto model offered by cursor-agent for new sessions
export function findAutoModelId(
  available: { modelId: string; name?: string }[],
): string | undefined {
  const byName = available.find((model) => model.name?.trim().toLowerCase() === "auto");
  if (byName) {
    return byName.modelId;
  }
  return available.find((model) => {
    const base = parseModelId(model.modelId).base.trim().toLowerCase();
    return base === "default" || base === "auto";
  })?.modelId;
}

export function fastToggleSupported(
  currentModelId: string,
  available: { modelId: string }[],
  hasFastConfig: boolean,
): boolean {
  if (hasFastConfig) {
    return true;
  }
  if (/fast=(true|false)/.test(currentModelId)) {
    return true;
  }
  const { base } = parseModelId(currentModelId);
  const fastFlags = new Set<string>();
  for (const model of available) {
    const parsed = parseModelId(model.modelId);
    if (parsed.base === base && parsed.params.fast) {
      fastFlags.add(parsed.params.fast);
    }
  }
  return fastFlags.size > 1;
}

export function nonFastVariantAdvertised(currentModelId: string, available: { modelId: string }[]): boolean {
  return resolveAdvertisedFastModel(currentModelId, available, false) !== undefined;
}