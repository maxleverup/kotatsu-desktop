// src/dragScroll.ts — TypeScript / Universal left-mouse press-and-hold drag scroll / WebView2
export type DragAxis = 'x' | 'y' | 'xy' | null;

export function pickDragAxis(
  dx: number,
  dy: number,
  hasH: boolean,
  hasV: boolean,
  sameEl: boolean,
  deadzone = 6,
): DragAxis {
  if ((!hasH && !hasV) || Math.hypot(dx, dy) < deadzone) return null;
  if (hasH && hasV && sameEl) return 'xy';
  if (hasH && hasV) return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
  if (hasH) return Math.abs(dx) >= Math.abs(dy) * 0.5 ? 'x' : null;
  return 'y';
}

function findScrollAncestors(target: Element, root: HTMLElement) {
  let hScroll: HTMLElement | null = null;
  let vScroll: HTMLElement | null = null;
  let cur: Element | null = target;
  while (cur && cur instanceof HTMLElement) {
    const cs = getComputedStyle(cur);
    if (!hScroll && /(auto|scroll)/.test(cs.overflowX) && cur.scrollWidth > cur.clientWidth + 2) {
      hScroll = cur;
    }
    if (!vScroll && /(auto|scroll)/.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 2) {
      vScroll = cur;
    }
    if ((hScroll && vScroll) || cur === root) break;
    cur = cur.parentElement;
  }
  return { hScroll, vScroll };
}

export type PointerSample = { x: number; y: number; t: number };

const MAX_RELEASE_VELOCITY = 4.2; // px/ms

/** Computes frame-rate-independent exponential decay and trapezoidal displacement. */
export function stepMomentum(
  vx: number,
  vy: number,
  dtMs: number,
  frictionPer16ms = 0.925,
): { vx: number; vy: number; dx: number; dy: number; done: boolean } {
  const dt = Math.min(48, Math.max(1, dtMs));
  const decay = Math.pow(frictionPer16ms, dt / 16.6667);
  const nextVx = vx * decay;
  const nextVy = vy * decay;
  const midVx = (vx + nextVx) * 0.5;
  const midVy = (vy + nextVy) * 0.5;
  const done = Math.hypot(nextVx, nextVy) < 0.035;
  return {
    vx: done ? 0 : nextVx,
    vy: done ? 0 : nextVy,
    dx: midVx * dt,
    dy: midVy * dt,
    done,
  };
}

/** Estimates smooth release velocity from recent pointer samples in the last 90ms. */
export function computeReleaseVelocity(
  samples: ReadonlyArray<PointerSample>,
  now: number,
): { vx: number; vy: number } {
  if (samples.length < 2) return { vx: 0, vy: 0 };
  const last = samples[samples.length - 1];
  if (now - last.t > 65) return { vx: 0, vy: 0 };
  const cutoff = now - 90;
  let firstIdx = 0;
  while (firstIdx < samples.length - 2 && samples[firstIdx].t < cutoff) {
    firstIdx++;
  }
  let weightedVx = 0;
  let weightedVy = 0;
  let totalWeight = 0;
  for (let i = firstIdx + 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const curr = samples[i];
    const segDt = curr.t - prev.t;
    if (segDt <= 0) continue;
    const age = Math.max(0, now - curr.t);
    const weight = Math.max(0.2, 1 - age / 100);
    weightedVx += ((curr.x - prev.x) / segDt) * weight;
    weightedVy += ((curr.y - prev.y) / segDt) * weight;
    totalWeight += weight;
  }
  if (totalWeight <= 0) return { vx: 0, vy: 0 };
  const vx = Math.max(-MAX_RELEASE_VELOCITY, Math.min(MAX_RELEASE_VELOCITY, weightedVx / totalWeight));
  const vy = Math.max(-MAX_RELEASE_VELOCITY, Math.min(MAX_RELEASE_VELOCITY, weightedVy / totalWeight));
  return { vx, vy };
}

export function installDragScroll(root: HTMLElement): () => void {
  let rafId = 0;
  let active: {
    startX: number;
    startY: number;
    samples: PointerSample[];
    hScroll: HTMLElement | null;
    vScroll: HTMLElement | null;
    hStart: number;
    vStart: number;
    axis: DragAxis;
    engaged: boolean;
  } | null = null;
  let suppressTimer: number | undefined;
  let suppressor: ((e: MouseEvent) => void) | null = null;

  const stopMomentum = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const clearSuppressor = () => {
    if (suppressTimer !== undefined) {
      window.clearTimeout(suppressTimer);
      suppressTimer = undefined;
    }
    if (suppressor) {
      window.removeEventListener('click', suppressor, true);
      suppressor = null;
    }
  };

  const onDragStart = (e: DragEvent) => {
    if (e.target instanceof Element && !e.target.closest('input, textarea, [contenteditable="true"]')) {
      e.preventDefault();
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return;
    stopMomentum();
    if (!(e.target instanceof Element)) return;
    if (
      e.target.closest(
        'input, textarea, select, option, [contenteditable="true"], .reader-scroll, .reader-scrubber-wrap, .detail-sheet-handle, [data-no-drag-scroll]',
      )
    ) {
      return;
    }
    const { hScroll, vScroll } = findScrollAncestors(e.target, root);
    if (!hScroll && !vScroll) return;
    const t = performance.now();
    active = {
      startX: e.clientX,
      startY: e.clientY,
      samples: [{ x: e.clientX, y: e.clientY, t }],
      hScroll,
      vScroll,
      hStart: hScroll?.scrollLeft ?? 0,
      vStart: vScroll?.scrollTop ?? 0,
      axis: null,
      engaged: false,
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!active) return;
    const dx = e.clientX - active.startX;
    const dy = e.clientY - active.startY;
    if (!active.engaged) {
      const axis = pickDragAxis(
        dx,
        dy,
        !!active.hScroll,
        !!active.vScroll,
        active.hScroll !== null && active.hScroll === active.vScroll,
      );
      if (!axis) return;
      active.axis = axis;
      active.engaged = true;
      root.dataset.dragScrolling = 'true';
    }
    const now = performance.now();
    active.samples.push({ x: e.clientX, y: e.clientY, t: now });
    const cutoff = now - 110;
    while (active.samples.length > 2 && active.samples[0].t < cutoff) {
      active.samples.shift();
    }

    if (active.hScroll && (active.axis === 'x' || active.axis === 'xy')) {
      active.hScroll.scrollLeft = active.hStart - dx;
    }
    if (active.vScroll && (active.axis === 'y' || active.axis === 'xy')) {
      active.vScroll.scrollTop = active.vStart - dy;
    }
  };

  const finishDrag = () => {
    if (!active) return;
    const snap = active;
    active = null;
    delete root.dataset.dragScrolling;
    if (!snap.engaged) return;

    clearSuppressor();
    suppressor = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      clearSuppressor();
    };
    window.addEventListener('click', suppressor, true);
    suppressTimer = window.setTimeout(clearSuppressor, 90);

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const releaseNow = performance.now();
    const vel = computeReleaseVelocity(snap.samples, releaseNow);
    let vx = snap.axis === 'y' ? 0 : vel.vx;
    let vy = snap.axis === 'x' ? 0 : vel.vy;
    if (Math.hypot(vx, vy) <= 0.16) return;

    let prevT = releaseNow;
    const coast = (now: number) => {
      const step = stepMomentum(vx, vy, now - prevT);
      prevT = now;
      vx = step.vx;
      vy = step.vy;
      if (step.done) {
        rafId = 0;
        return;
      }
      let moved = false;
      if (snap.hScroll && Math.abs(step.dx) >= 0.05) {
        const before = snap.hScroll.scrollLeft;
        snap.hScroll.scrollLeft -= step.dx;
        if (Math.abs(snap.hScroll.scrollLeft - before) >= 0.05) moved = true;
        else vx = 0;
      }
      if (snap.vScroll && Math.abs(step.dy) >= 0.05) {
        const before = snap.vScroll.scrollTop;
        snap.vScroll.scrollTop -= step.dy;
        if (Math.abs(snap.vScroll.scrollTop - before) >= 0.05) moved = true;
        else vy = 0;
      }
      if (!moved) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(coast);
    };
    rafId = requestAnimationFrame(coast);
  };

  const onWheel = () => stopMomentum();

  root.addEventListener('dragstart', onDragStart, true);
  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('wheel', onWheel, { passive: true, capture: true });
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);

  return () => {
    stopMomentum();
    clearSuppressor();
    delete root.dataset.dragScrolling;
    root.removeEventListener('dragstart', onDragStart, true);
    root.removeEventListener('pointerdown', onPointerDown, true);
    root.removeEventListener('wheel', onWheel, true);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', finishDrag);
    window.removeEventListener('pointercancel', finishDrag);
  };
}
