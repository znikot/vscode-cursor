import type { ChatItem, UserItem } from "./items.ts";

export type IncomingUserPlacement =
  | { type: "append" }
  | { type: "insert"; index: number }
  | { type: "merge"; index: number };

function findLastIndex(items: readonly ChatItem[], pred: (item: ChatItem) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (pred(items[index]!)) {
      return index;
    }
  }
  return -1;
}

function isAgentTailItem(item: ChatItem): boolean {
  return item.kind === "thinking" || item.kind === "tool" || item.kind === "plan";
}

/** User row that belongs to the same turn as this assistant message (thinking/tools in between). */
export function userPartnerForAssistant(items: readonly ChatItem[], assistantIndex: number): number | undefined {
  let index = assistantIndex - 1;
  while (index >= 0 && isAgentTailItem(items[index]!)) {
    index -= 1;
  }
  if (index >= 0 && items[index]!.kind === "user") {
    return index;
  }
  return undefined;
}

/** Where a new user row should go when agent content for this turn already exists without a user. */
export function turnContentStartIndex(items: readonly ChatItem[], assistantIndex: number): number {
  let index = assistantIndex;
  while (index > 0 && isAgentTailItem(items[index - 1]!)) {
    index -= 1;
  }
  if (index > 0 && items[index - 1]!.kind === "user") {
    return index;
  }
  return index;
}

function assistantsMissingUser(items: readonly ChatItem[]): number[] {
  const indexes: number[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]!.kind === "assistant" && userPartnerForAssistant(items, index) === undefined) {
      indexes.push(index);
    }
  }
  return indexes;
}

export function isUserEcho(existing: UserItem, incomingClean: string): boolean {
  const prior = existing.text.trim();
  const incoming = incomingClean.trim();
  if (prior.length === 0 || incoming.length === 0) {
    return false;
  }
  return prior === incoming || incoming.startsWith(prior) || prior.startsWith(incoming);
}

/**
 * Session/load can emit `user_message_chunk` out of order relative to assistant rows.
 * Pair late chunks with the earliest assistant that still has no user, or append a new turn.
 */
export function placementForIncomingUserChunk(
  items: readonly ChatItem[],
  incomingClean: string,
): IncomingUserPlacement {
  const lastAssistantIndex = findLastIndex(items, (item) => item.kind === "assistant");
  if (lastAssistantIndex < 0) {
    return { type: "append" };
  }

  const afterLastAssistant = items.slice(lastAssistantIndex + 1);
  const missingUsers = assistantsMissingUser(items);

  if (afterLastAssistant.length > 0 && afterLastAssistant[0]!.kind !== "user") {
    const partner = userPartnerForAssistant(items, lastAssistantIndex);
    if (missingUsers.includes(lastAssistantIndex) || partner !== undefined) {
      return { type: "insert", index: lastAssistantIndex + 1 };
    }
  }

  if (missingUsers.length > 0) {
    return { type: "insert", index: turnContentStartIndex(items, missingUsers[0]!) };
  }

  const partner = userPartnerForAssistant(items, lastAssistantIndex);
  if (partner !== undefined) {
    const existing = items[partner];
    if (existing?.kind === "user" && isUserEcho(existing, incomingClean)) {
      return { type: "merge", index: partner };
    }
  }

  return { type: "append" };
}