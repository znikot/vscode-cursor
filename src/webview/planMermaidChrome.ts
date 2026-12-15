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
  inner: HTMLElement;
  label: HTMLElement;
  viewport: HTMLElement;
};

function fitScale(viewport: HTMLElement, svg: SVGSVGElement): number {
  const pad = 24;
  const vw = Math.max(1, viewport.clientWidth - pad);
  const box = svg.getBoundingClientRect();
  const base = svg.viewBox?.baseVal;
  const w = base.width > 0 ? base.width : box.width || 1;
  return clampScale(vw / w);
}

function applyZoom(state: MermaidZoomState): void {
  state.inner.style.transform = `scale(${state.scale})`;
  state.label.textContent = `${Math.round(state.scale * 100)}%`;
}

function wireZoomControls(
  shell: HTMLElement,
  state: MermaidZoomState,
  svg: SVGSVGElement,
  onFullscreen: () => void,
): void {
  const zoomIn = toolbarButton("codicon-zoom-in", "放大");
  const zoomOut = toolbarButton("codicon-zoom-out", "缩小");
  const fit = toolbarButton("codicon-screen-normal", "适应宽度");
  const full = toolbarButton("codicon-screen-full", "全屏");

  zoomIn.addEventListener("click", () => {
    state.scale = clampScale(state.scale * ZOOM_STEP);
    applyZoom(state);
  });
  zoomOut.addEventListener("click", () => {
    state.scale = clampScale(state.scale / ZOOM_STEP);
    applyZoom(state);
  });
  fit.addEventListener("click", () => {
    state.scale = fitScale(state.viewport, svg);
    applyZoom(state);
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
      state.scale = clampScale(state.scale * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP));
      applyZoom(state);
    },
    { passive: false },
  );

  shell.querySelector(".mermaid-toolbar")!.append(zoomOut, state.label, zoomIn, fit, full);
}

let fullscreenBound = false;

function ensureFullscreenOverlay(): {
  overlay: HTMLElement;
  stage: HTMLElement;
  inner: HTMLElement;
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
  const headerActions = overlay.querySelector<HTMLElement>(".mermaid-fs-actions")!;
  const title = overlay.querySelector<HTMLElement>(".mermaid-fs-title")!;

  if (!fullscreenBound) {
    fullscreenBound = true;
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        overlay!.classList.add("hidden");
      }
    });
  }

  const inner = document.createElement("div");
  inner.className = "mermaid-fs-inner";

  const label = document.createElement("span");
  label.className = "mermaid-zoom-label";

  return {
    overlay,
    stage,
    inner,
    label,
    close: () => {
      overlay!.classList.add("hidden");
      inner.remove();
      stage.replaceChildren();
    },
  };
}

function openFullscreen(sourceShell: HTMLElement, svg: SVGSVGElement): void {
  const fs = ensureFullscreenOverlay();
  const headerActions = fs.overlay.querySelector<HTMLElement>(".mermaid-fs-actions")!;
  const title = fs.overlay.querySelector<HTMLElement>(".mermaid-fs-title")!;
  title.textContent = sourceShell.querySelector(".mermaid-toolbar")?.getAttribute("data-title") ?? "图表";

  headerActions.replaceChildren();

  fs.stage.replaceChildren();
  fs.inner.replaceChildren();
  const clone = svg.cloneNode(true) as SVGSVGElement;
  fs.inner.appendChild(clone);
  fs.stage.appendChild(fs.inner);
  fs.inner.style.transformOrigin = "center top";

  fs.overlay.classList.remove("hidden");

  const state: MermaidZoomState = {
    scale: 1,
    inner: fs.inner,
    label: fs.label,
    viewport: fs.stage,
  };

  const syncZoom = (): void => {
    state.scale = fitScale(fs.stage, clone);
    applyZoom(state);
  };
  syncZoom();
  requestAnimationFrame(() => {
    syncZoom();
  });

  const zoomIn = toolbarButton("codicon-zoom-in", "放大");
  const zoomOut = toolbarButton("codicon-zoom-out", "缩小");
  const fit = toolbarButton("codicon-screen-normal", "适应窗口");
  zoomIn.addEventListener("click", () => {
    state.scale = clampScale(state.scale * ZOOM_STEP);
    applyZoom(state);
  });
  zoomOut.addEventListener("click", () => {
    state.scale = clampScale(state.scale / ZOOM_STEP);
    applyZoom(state);
  });
  fit.addEventListener("click", () => {
    state.scale = fitScale(fs.stage, clone);
    applyZoom(state);
  });
  const closeBtn = toolbarButton("codicon-close", "关闭");
  closeBtn.addEventListener("click", () => fs.overlay.classList.add("hidden"));
  headerActions.append(zoomOut, fs.label, zoomIn, fit, closeBtn);

  let drag: { x: number; y: number; sl: number; st: number } | undefined;
  fs.stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    drag = { x: event.clientX, y: event.clientY, sl: fs.stage.scrollLeft, st: fs.stage.scrollTop };
    fs.stage.setPointerCapture(event.pointerId);
  });
  fs.stage.addEventListener("pointermove", (event) => {
    if (!drag) {
      return;
    }
    fs.stage.scrollLeft = drag.sl - (event.clientX - drag.x);
    fs.stage.scrollTop = drag.st - (event.clientY - drag.y);
  });
  fs.stage.addEventListener("pointerup", () => {
    drag = undefined;
  });
  fs.stage.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      state.scale = clampScale(state.scale * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP));
      applyZoom(state);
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

    const inner = document.createElement("div");
    inner.className = "mermaid-zoom-inner";

    const label = document.createElement("span");
    label.className = "mermaid-zoom-label";

    mermaidEl.parentNode?.insertBefore(shell, mermaidEl);
    shell.append(toolbar, viewport);
    viewport.append(inner);
    inner.appendChild(mermaidEl);

    const state: MermaidZoomState = {
      scale: 1,
      inner,
      label,
      viewport,
    };
    inner.style.transformOrigin = "0 0";
    state.scale = fitScale(viewport, svg);
    applyZoom(state);

    wireZoomControls(shell, state, svg, () => openFullscreen(shell, svg));
  }
}