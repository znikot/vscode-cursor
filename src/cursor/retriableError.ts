/** Transport failures the CLI labels RetriableError but does not retry in ACP mode. */
const TRANSPORT_RE =
  /retriableerror|connection stalled|stream ended without turnended|connection likely dropped|\[canceled\]|http\/2 stream closed|stream closed with error|econnreset|socket hang up|eai_again|enotfound|\[unavailable\]|http 502|\[resource_exhausted\]|connecterror/i;

export function isRetriableAgentTransportError(message: string): boolean {
  const text = message.trim();
  if (text.length === 0) {
    return false;
  }
  return TRANSPORT_RE.test(text);
}

/** Strip a trailing inline `Error: RetriableError: …` chunk the ACP server appends to assistant text. */
export function inlineRetriableTransportError(assistantText: string): string | undefined {
  const match = /(?:^|\n)Error:\s*(RetriableError:)?\s*([^\n]+)/i.exec(assistantText);
  if (!match) {
    return undefined;
  }
  const detail = match[2] ?? match[0];
  return isRetriableAgentTransportError(detail) ? detail.trim() : undefined;
}

export function retriableAgentTransportHint(backend: "grok" | "cursor" = "cursor"): string {
  if (backend === "grok") {
    return (
      " This is usually a brief network drop between Grok Build and its servers (common on VPNs and remote dev boxes)." +
      " The interactive CLI retries automatically; ACP mode often does not." +
      " Try again, or run `grok login` and restart the agent."
    );
  }
  return (
    " This is usually a brief network drop between cursor-agent and Cursor's servers (common on VPNs and remote dev boxes)." +
    " The interactive CLI retries automatically; ACP mode often does not." +
    " Try again, run `cursor-agent login`, or set `network.useHttp1ForAgent` to true in ~/.cursor/cli-config.json and restart the agent."
  );
}