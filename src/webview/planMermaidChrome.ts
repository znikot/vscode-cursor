const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const ZOOM_STEP = 1.2;

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

function toolbarButton(iconClass: string, title: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mermaid-tool-btn";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.innerHTML = `<span class="codicon ${iconClass}" aria-hidden="true"></span>`;
  return btn;
}

type MermaidZoomState = {
  scale: number;
  /** Scale from the last「适应窗口」— used to hide scrollbars until the user zooms in. */
  fittedScale: number;
  baseW: number;
  baseH: number;
  inner: HTMLElement;
  canvas: HTMLElement;
  label: HTMLElement;
  viewport: HTMLElement;
};

function viewportContentSize(viewport: HTMLElement): { w: number; h: number } {
  const style = getComputedStyle(viewport);
  const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  return {
    w: Math.max(1, viewport.clientWidth - padX),
    h: Math.max(1, viewport.clientHeight - padY),
  };
}

type PanMode = {
  enabled: boolean;
  button: HTMLButtonElement;
};

const embeddedShellState = new WeakMap<HTMLElement, MermaidZoomState>();

/** Layout size at scale 1 (not the SVG viewBox, which is often much larger than the drawing). */
function measureDiagram(svg: SVGSVGElement): { w: number; h: number } {
  const prevWidth = svg.style.width;
  const prevHeight = svg.style.height;
  const prevMax = svg.style.maxWidth;
  svg.style.width = "";
  svg.style.height = "";
  svg.style.maxWidth = "none";

  const rect = svg.getBoundingClientRect();
  const bbox = svg.getBBox();
  let w = rect.width >= 2 ? rect.width : bbox.width;
  let h = rect.height >= 2 ? rect.height : bbox.height;
  if (w < 2 || h < 2) {
    w = Math.max(w, bbox.width, rect.width);
    h = Math.max(h, bbox.height, rect.height);
  }

  svg.style.width = prevWidth;
  svg.style.height = prevHeight;
  svg.style.maxWidth = prevMax;
  return { w: Math.max(1, w), h: Math.max(1, h) };
}

function scaledSize(state: MermaidZoomState): { w: number; h: number } {
  return { w: state.baseW * state.scale, h: state.baseH * state.scale };
}

function fitScale(viewport: HTMLElement, baseW: number, baseH: number): number {
  const { w: vw, h: vh } = viewportContentSize(viewport);
  const pad = 4;
  return clampScale(Math.min((vw - pad) / baseW, (vh - pad) / baseH));
}

function shrinkScaleToContentBox(
  scale: number,
  baseW: number,
  baseH: number,
  box: { w: number; h: number },
): number {
  let next = scale;
  for (let i = 0; i < 24; i += 1) {
    if (baseW * next <= box.w - 1 && baseH * next <= box.h - 1) {
      return next;
    }
    next *= 0.98;
  }
  return next;
}

function applyScaledSvg(inner: HTMLElement, w: number, h: number): void {
  inner.style.transform = "none";
  inner.style.width = `${w}px`;
  inner.style.height = `${h}px`;
  const host = inner.querySelector<HTMLElement>(".mermaid");
  if (host) {
    host.style.width = `${w}px`;
    host.style.height = `${h}px`;
    host.style.margin = "0";
  }
  const svg = inner.querySelector<SVGSVGElement>("svg");
  if (svg) {
    svg.style.width = `${w}px`;
    svg.style.height = `${h}px`;
    svg.style.maxWidth = "none";
    svg.removeAttribute("width");
    svg.removeAttribute("height");
  }
}

function syncLayout(state: MermaidZoomState): void {
  const { w, h } = scaledSize(state);
  state.canvas.style.width = `${w}px`;
  state.canvas.style.height = `${h}px`;
  applyScaledSvg(state.inner, w, h);

  state.canvas.style.margin = "0";

  state.label.textContent = `${Math.round(state.scale * 100)}%`;
  updateViewportOverflow(state);
}

function needsScroll(state: MermaidZoomState): boolean {
  const box = viewportContentSize(state.viewport);
  const { w, h } = scaledSize(state);
  if (w > box.w + 0.5 || h > box.h + 0.5) {
    return true;
  }
  return state.scale > state.fittedScale + 0.005;
}

function updateViewportOverflow(state: MermaidZoomState): void {
  const scrollable = needsScroll(state);
  state.viewport.classList.toggle("mermaid-scrollable", scrollable);
  state.viewport.classList.toggle("mermaid-viewport-fit", !scrollable);
  if (!scrollable) {
    state.viewport.scrollLeft = 0;
    state.viewport.scrollTop = 0;
  }
}

function clampScroll(viewport: HTMLElement): void {
  const maxLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
  const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  viewport.scrollLeft = Math.min(maxLeft, Math.max(0, viewport.scrollLeft));
  viewport.scrollTop = Math.min(maxTop, Math.max(0, viewport.scrollTop));
}

function zoomPreservingCenter(state: MermaidZoomState, nextScale: number): void {
  const viewport = state.viewport;
  const cx = viewport.scrollLeft + viewport.clientWidth / 2;
  const cy = viewport.scrollTop + viewport.clientHeight / 2;
  const ratio = nextScale / state.scale;
  state.scale = clampScale(nextScale);
  syncLayout(state);
  viewport.scrollLeft = cx * ratio - viewport.clientWidth / 2;
  viewport.scrollTop = cy * ratio - viewport.clientHeight / 2;
  clampScroll(viewport);
}

function fitToViewport(state: MermaidZoomState): void {
  const box = viewportContentSize(state.viewport);
  let scale = fitScale(state.viewport, state.baseW, state.baseH);
  scale = shrinkScaleToContentBox(scale, state.baseW, state.baseH, box);
  state.scale = scale;
  state.fittedScale = scale;
  syncLayout(state);
  requestAnimationFrame(() => {
    state.viewport.scrollLeft = 0;
    state.viewport.scrollTop = 0;
    updateViewportOverflow(state);
    clampScroll(state.viewport);
  });
}

function wirePanMode(viewport: HTMLElement, pan: PanMode): void {
  let drag: { x: number; y: number; sl: number; st: number } | undefined;

  const syncUi = (): void => {
    viewport.classList.toggle("mermaid-pan-active", pan.enabled);
    pan.button.classList.toggle("active", pan.enabled);
    pan.button.setAttribute("aria-pressed", pan.enabled ? "true" : "false");
  };

  pan.button.addEventListener("click", () => {
    pan.enabled = !pan.enabled;
    syncUi();
  });

  viewport.addEventListener("pointerdown", (event) => {
    if (!pan.enabled || event.button !== 0) {
      return;
    }
    drag = { x: event.clientX, y: event.clientY, sl: viewport.scrollLeft, st: viewport.scrollTop };
    viewport.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  viewport.addEventListener("pointermove", (event) => {
    if (!drag) {
      return;
    }
    viewport.scrollLeft = drag.sl - (event.clientX - drag.x);
    viewport.scrollTop = drag.st - (event.clientY - drag.y);
  });
  const endDrag = (): void => {
    drag = undefined;
    clampScroll(viewport);
  };
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);

  syncUi();
}

function scrollScrollableAncestor(start: HTMLElement, deltaX: number, deltaY: number): boolean {
  let el: HTMLElement | null = start.parentElement;
  while (el) {
    const style = getComputedStyle(el);
    const canScrollY =
      (style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay") &&
      el.scrollHeight > el.clientHeight + 1;
    const canScrollX =
      (style.overflowX === "auto" || style.overflowX === "scroll" || style.overflowX === "overlay") &&
      el.scrollWidth > el.clientWidth + 1;
    if (canScrollY || canScrollX) {
      if (canScrollY) {
        el.scrollTop += deltaY;
      }
      if (canScrollX) {
        el.scrollLeft += deltaX;
      }
      return true;
    }
    el = el.parentElement;
  }
  const root = document.scrollingElement;
  if (root) {
    root.scrollTop += deltaY;
    root.scrollLeft += deltaX;
    return true;
  }
  return false;
}

/** Let the plan editor page scroll when the diagram viewport cannot scroll further. */
function wireViewportScrollChain(viewport: HTMLElement, scrollActive: () => boolean): void {
  viewport.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey || event.metaKey) {
        return;
      }
      const { deltaX, deltaY } = event;
      if (deltaX === 0 && deltaY === 0) {
        return;
      }

      if (!scrollActive()) {
        if (scrollScrollableAncestor(viewport, deltaX, deltaY)) {
          event.preventDefault();
        }
        return;
      }

      const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      const maxLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const atTop = viewport.scrollTop <= 0;
      const atBottom = viewport.scrollTop >= maxTop - 1;
      const atLeft = viewport.scrollLeft <= 0;
      const atRight = viewport.scrollLeft >= maxLeft - 1;

      const chainDown = deltaY > 0 && atBottom;
      const chainUp = deltaY < 0 && atTop;
      const chainRight = deltaX > 0 && atRight;
      const chainLeft = deltaX < 0 && atLeft;

      if (chainDown || chainUp || chainRight || chainLeft) {
        if (scrollScrollableAncestor(viewport, deltaX, deltaY)) {
          event.preventDefault();
        }
      }
    },
    { passive: false },
  );
}

function wireZoomControls(
  shell: HTMLElement,
  state: MermaidZoomState,
  pan: PanMode,
  onFullscreen: () => void,
): void {
  const zoomIn = toolbarButton("codicon-zoom-in", "放大");
  const zoomOut = toolbarButton("codicon-zoom-out", "缩小");
  const fit = toolbarButton("codicon-screen-normal", "适应窗口");
  const full = toolbarButton("codicon-screen-full", "全屏");

  wirePanMode(state.viewport, pan);
  wireViewportScrollChain(state.viewport, () => needsScroll(state));

  zoomIn.addEventListener("click", () => {
    zoomPreservingCenter(state, state.scale * ZOOM_STEP);
  });
  zoomOut.addEventListener("click", () => {
    zoomPreservingCenter(state, state.scale / ZOOM_STEP);
  });
  fit.addEventListener("click", () => {
    fitToViewport(state);
  });
  full.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onFullscreen();
  });

  state.viewport.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      zoomPreservingCenter(state, state.scale * factor);
    },
    { passive: false },
  );

  shell
    .querySelector(".mermaid-toolbar")!
    .append(pan.button, zoomOut, state.label, zoomIn, fit, full);
}

let fullscreenBound = false;

function ensureFullscreenOverlay(): {
  overlay: HTMLElement;
  stage: HTMLElement;
  label: HTMLElement;
  close: () => void;
} {
  let overlay = document.querySelector<HTMLElement>("#mermaidFullscreen");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "mermaidFullscreen";
    overlay.className = "mermaid-fullscreen hidden";
    overlay.innerHTML = `
      <header class="mermaid-fs-header">
        <span class="mermaid-fs-title">图表</span>
        <div class="mermaid-fs-actions"></div>
      </header>
      <div class="mermaid-fs-stage" tabindex="0"></div>`;
    document.documentElement.appendChild(overlay);
  }

  const stage = overlay.querySelector<HTMLElement>(".mermaid-fs-stage")!;

  if (!fullscreenBound) {
    fullscreenBound = true;
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        overlay!.classList.add("hidden");
      }
    });
  }

  const label = document.createElement("span");
  label.className = "mermaid-zoom-label";

  return {
    overlay,
    stage,
    label,
    close: () => {
      overlay!.classList.add("hidden");
      stage.replaceChildren();
    },
  };
}

type MountZoomOptions = {
  baseW: number;
  baseH: number;
  /** Defer fit until the viewport has a real layout box (fullscreen overlay). */
  deferFit?: boolean;
};

function mountZoomSurface(
  viewport: HTMLElement,
  mermaidHost: HTMLElement,
  svg: SVGSVGElement,
  options?: MountZoomOptions,
): { state: MermaidZoomState; pan: PanMode } {
  const canvas = document.createElement("div");
  canvas.className = viewport.classList.contains("mermaid-fs-stage") ? "mermaid-fs-canvas" : "mermaid-zoom-canvas";

  const inner = document.createElement("div");
  inner.className = viewport.classList.contains("mermaid-fs-stage") ? "mermaid-fs-inner" : "mermaid-zoom-inner";

  viewport.append(canvas);
  canvas.append(inner);
  inner.append(mermaidHost.contains(svg) ? mermaidHost : svg);

  const w = options?.baseW ?? measureDiagram(svg).w;
  const h = options?.baseH ?? measureDiagram(svg).h;
  const state: MermaidZoomState = {
    scale: 1,
    fittedScale: 1,
    baseW: w,
    baseH: h,
    inner,
    canvas,
    label: document.createElement("span"),
    viewport,
  };

  const pan: PanMode = {
    enabled: false,
    button: toolbarButton("codicon-move", "拖动画布（手型）"),
  };

  if (options?.deferFit) {
    state.scale = 1;
    syncLayout(state);
  } else {
    state.scale = fitScale(viewport, w, h);
    syncLayout(state);
    requestAnimationFrame(() => {
      fitToViewport(state);
    });
  }

  return { state, pan };
}

function wireFullscreenControls(
  headerActions: HTMLElement,
  state: MermaidZoomState,
  pan: PanMode,
  onClose: () => void,
): void {
  const zoomIn = toolbarButton("codicon-zoom-in", "放大");
  const zoomOut = toolbarButton("codicon-zoom-out", "缩小");
  const fit = toolbarButton("codicon-screen-normal", "适应窗口");
  zoomIn.addEventListener("click", () => {
    zoomPreservingCenter(state, state.scale * ZOOM_STEP);
  });
  zoomOut.addEventListener("click", () => {
    zoomPreservingCenter(state, state.scale / ZOOM_STEP);
  });
  fit.addEventListener("click", () => {
    fitToViewport(state);
  });
  const closeBtn = toolbarButton("codicon-close", "关闭");
  closeBtn.addEventListener("click", onClose);
  headerActions.append(pan.button, zoomOut, state.label, zoomIn, fit, closeBtn);
}

function openFullscreen(sourceShell: HTMLElement, svg: SVGSVGElement): void {
  const fs = ensureFullscreenOverlay();
  const headerActions = fs.overlay.querySelector<HTMLElement>(".mermaid-fs-actions")!;
  const title = fs.overlay.querySelector<HTMLElement>(".mermaid-fs-title")!;
  title.textContent = sourceShell.querySelector(".mermaid-toolbar")?.getAttribute("data-title") ?? "图表";

  const embedded = embeddedShellState.get(sourceShell);
  const measured = measureDiagram(svg);
  const baseW = embedded?.baseW ?? measured.w;
  const baseH = embedded?.baseH ?? measured.h;

  headerActions.replaceChildren();
  fs.stage.replaceChildren();

  // Must be visible before fitScale — hidden overlay has 0×0 stage and bogus 500% fit.
  fs.overlay.classList.remove("hidden");
  void fs.stage.offsetHeight;

  const cloneWrap = document.createElement("div");
  cloneWrap.className = "mermaid";
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.style.width = "";
  clone.style.height = "";
  clone.style.maxWidth = "none";
  cloneWrap.appendChild(clone);

  const mounted = mountZoomSurface(fs.stage, cloneWrap, clone, {
    baseW,
    baseH,
    deferFit: true,
  });
  const state = mounted.state;
  state.label = fs.label;

  const pan = mounted.pan;
  wirePanMode(fs.stage, pan);
  wireViewportScrollChain(fs.stage, () => needsScroll(state));
  wireFullscreenControls(headerActions, state, pan, () => fs.overlay.classList.add("hidden"));

  requestAnimationFrame(() => {
    fitToViewport(state);
  });

  fs.stage.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      zoomPreservingCenter(state, state.scale * factor);
    },
    { passive: false },
  );

  fs.stage.focus();
}

export function enhanceMermaidDiagrams(root: HTMLElement): void {
  for (const mermaidEl of root.querySelectorAll<HTMLElement>(".mermaid")) {
    if (mermaidEl.closest(".mermaid-shell")) {
      continue;
    }
    const svg = mermaidEl.querySelector("svg");
    if (!svg) {
      continue;
    }

    const shell = document.createElement("div");
    shell.className = "mermaid-shell";

    const toolbar = document.createElement("div");
    toolbar.className = "mermaid-toolbar";
    toolbar.setAttribute("data-title", "Mermaid 图表");

    const viewport = document.createElement("div");
    viewport.className = "mermaid-viewport";

    const label = document.createElement("span");
    label.className = "mermaid-zoom-label";

    mermaidEl.parentNode?.insertBefore(shell, mermaidEl);
    shell.append(toolbar, viewport);

    const mounted = mountZoomSurface(viewport, mermaidEl, svg);
    const state = mounted.state;
    state.label = label;
    const pan = mounted.pan;
    embeddedShellState.set(shell, state);

    wireZoomControls(shell, state, pan, () => openFullscreen(shell, svg));
  }
}