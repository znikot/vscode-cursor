function requireElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing element ${selector}`);
  }
  return element;
}

let bound = false;
let scale = 1;
let fitScale = 1;
let drag: { x: number; y: number; left: number; top: number } | undefined;

function ensureBound(): void {
  if (bound) {
    return;
  }
  bound = true;
  const overlay = requireElement<HTMLElement>("#imagePreview");
  const stage = requireElement<HTMLElement>("#imagePreviewStage");
  const img = requireElement<HTMLImageElement>("#imagePreviewImg");
  const zoomLabel = requireElement<HTMLElement>("#imagePreviewZoomLabel");
  const applyScale = (): void => {
    if (!img.naturalWidth) {
      return;
    }
    img.style.width = `${Math.max(1, Math.round(img.naturalWidth * scale))}px`;
    img.style.height = `${Math.max(1, Math.round(img.naturalHeight * scale))}px`;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  };
  const computeFit = (): number => {
    if (!img.naturalWidth) {
      return 1;
    }
    const vw = Math.max(1, stage.clientWidth - 32);
    const vh = Math.max(1, stage.clientHeight - 32);
    return Math.min(vw / img.naturalWidth, vh / img.naturalHeight, 1);
  };
  const setFit = (): void => {
    scale = computeFit();
    fitScale = scale;
    applyScale();
  };
  const setActual = (): void => {
    scale = 1;
    applyScale();
  };
  const zoomBy = (factor: number): void => {
    scale = Math.min(8, Math.max(0.08, scale * factor));
    applyScale();
  };
  const close = (): void => {
    overlay.classList.add("hidden");
    document.body.classList.remove("image-preview-open");
    img.removeAttribute("src");
    drag = undefined;
    img.classList.remove("dragging");
  };
  requireElement("#imagePreviewClose").addEventListener("click", close);
  requireElement("#imagePreviewZoomIn").addEventListener("click", () => zoomBy(1.2));
  requireElement("#imagePreviewZoomOut").addEventListener("click", () => zoomBy(1 / 1.2));
  requireElement("#imagePreviewFit").addEventListener("click", () => setFit());
  requireElement("#imagePreviewActual").addEventListener("click", () => setActual());
  img.addEventListener("load", () => setFit());
  stage.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12);
    },
    { passive: false },
  );
  img.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    drag = {
      x: event.clientX,
      y: event.clientY,
      left: stage.scrollLeft,
      top: stage.scrollTop,
    };
    img.classList.add("dragging");
    img.setPointerCapture(event.pointerId);
  });
  img.addEventListener("pointermove", (event) => {
    if (!drag) {
      return;
    }
    stage.scrollLeft = drag.left - (event.clientX - drag.x);
    stage.scrollTop = drag.top - (event.clientY - drag.y);
  });
  const endDrag = (): void => {
    drag = undefined;
    img.classList.remove("dragging");
  };
  img.addEventListener("pointerup", endDrag);
  img.addEventListener("pointercancel", endDrag);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) {
      close();
    }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.classList.contains("hidden")) {
      close();
    }
  });
  window.addEventListener("resize", () => {
    if (overlay.classList.contains("hidden")) {
      return;
    }
    if (Math.abs(scale - fitScale) < 0.02) {
      setFit();
    }
  });
}

export function openImagePreview(src: string): void {
  ensureBound();
  const overlay = requireElement<HTMLElement>("#imagePreview");
  const img = requireElement<HTMLImageElement>("#imagePreviewImg");
  const stage = requireElement<HTMLElement>("#imagePreviewStage");
  const zoomLabel = requireElement<HTMLElement>("#imagePreviewZoomLabel");
  scale = 1;
  fitScale = 1;
  stage.scrollLeft = 0;
  stage.scrollTop = 0;
  img.src = src;
  overlay.classList.remove("hidden");
  document.body.classList.add("image-preview-open");
  if (img.complete && img.naturalWidth > 0) {
    const fit = Math.min(
      Math.max(1, stage.clientWidth - 32) / img.naturalWidth,
      Math.max(1, stage.clientHeight - 32) / img.naturalHeight,
      1,
    );
    scale = fit;
    fitScale = fit;
    img.style.width = `${Math.max(1, Math.round(img.naturalWidth * fit))}px`;
    img.style.height = `${Math.max(1, Math.round(img.naturalHeight * fit))}px`;
    zoomLabel.textContent = `${Math.round(fit * 100)}%`;
  }
}