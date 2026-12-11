export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}