const INNER_PANE_NEAR_END_PX = 48;

export interface TranscriptAutoScroll {
  followItemScroll(element: HTMLElement, options?: { streaming?: boolean }): void;
  scrollToBottom(options?: { force?: boolean }): void;
  updateStickFromScroll(): void;
  detachFromBottom(): void;
}

/** Stick-to-bottom auto-scroll for the transcript and inner streaming panes. */
export function createTranscriptAutoScroll(
  transcript: HTMLElement,
  nearBottomPx: number,
): TranscriptAutoScroll {
  let stickToBottom = true;
  let pendingScroll = false;
  let pendingFollowScroll: { element: HTMLElement; streaming: boolean } | undefined;

  function isNearBottom(): boolean {
    return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < nearBottomPx;
  }

  function setTranscriptScrollTopToBottom(): void {
    transcript.scrollTop = transcript.scrollHeight;
  }

  function scrollGrowthPanes(root: HTMLElement, force: boolean): void {
    for (const pane of root.querySelectorAll<HTMLElement>(".thinking-text, .file-edit-code")) {
      const nearEnd = pane.scrollHeight - pane.scrollTop - pane.clientHeight < INNER_PANE_NEAR_END_PX;
      if (force || nearEnd) {
        pane.scrollTop = pane.scrollHeight;
      }
    }
  }

  function followItemScroll(element: HTMLElement, options: { streaming?: boolean } = {}): void {
    const streaming = options.streaming === true;
    if (pendingFollowScroll) {
      pendingFollowScroll.element = element;
      pendingFollowScroll.streaming = pendingFollowScroll.streaming || streaming;
      return;
    }
    pendingFollowScroll = { element, streaming };
    requestAnimationFrame(() => {
      const task = pendingFollowScroll;
      pendingFollowScroll = undefined;
      if (!task || !task.element.isConnected) {
        return;
      }
      if (stickToBottom) {
        setTranscriptScrollTopToBottom();
      }
      scrollGrowthPanes(task.element, task.streaming || stickToBottom);
    });
  }

  function scrollToBottom(options: { force?: boolean } = {}): void {
    if (!options.force && !stickToBottom) {
      return;
    }
    if (options.force) {
      stickToBottom = true;
    }
    if (pendingScroll) {
      return;
    }
    pendingScroll = true;
    requestAnimationFrame(() => {
      pendingScroll = false;
      setTranscriptScrollTopToBottom();
      const last = transcript.lastElementChild;
      if (last instanceof HTMLElement) {
        scrollGrowthPanes(last, true);
      }
    });
  }

  return {
    followItemScroll,
    scrollToBottom,
    updateStickFromScroll: () => {
      stickToBottom = isNearBottom();
    },
    detachFromBottom: () => {
      stickToBottom = false;
    },
  };
}