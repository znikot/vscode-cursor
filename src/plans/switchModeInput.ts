export interface ParsedSwitchModeInput {
  targetModeId: string;
  explanation?: string;
}

export function parseSwitchModeInput(raw: unknown, fallbackTitle?: string): ParsedSwitchModeInput | undefined {
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const target =
      (typeof record.targetModeId === "string" && record.targetModeId) ||
      (typeof record.modeId === "string" && record.modeId) ||
      (typeof record.target_mode_id === "string" && record.target_mode_id);
    if (target) {
      const explanation =
        typeof record.explanation === "string"
          ? record.explanation
          : typeof record.reason === "string"
            ? record.reason
            : undefined;
      return { targetModeId: target, ...(explanation ? { explanation } : {}) };
    }
  }
  if (typeof raw === "string") {
    try {
      return parseSwitchModeInput(JSON.parse(raw) as unknown, fallbackTitle);
    } catch {
      return undefined;
    }
  }
  const title = fallbackTitle?.trim() ?? "";
  const match = /plan|agent|ask/i.exec(title);
  if (match) {
    return { targetModeId: match[0]!.toLowerCase() };
  }
  return undefined;
}

export function modeLabelForId(modeId: string, modes: { id: string; name: string }[]): string {
  const found = modes.find((mode) => mode.id === modeId);
  return found?.name ?? modeId;
}