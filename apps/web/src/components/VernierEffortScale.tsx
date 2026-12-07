import { useEffect, useRef } from "react";
import type { EffortLevel } from "@pilot/contracts";

interface VernierEffortScaleProps {
  levels: EffortLevel[];
  value: EffortLevel;
  onChange: (level: EffortLevel) => void;
}

const EFFORT_META: Record<string, { short: string; code: string }> = {
  low: { short: "LOW", code: "01" },
  medium: { short: "MED", code: "02" },
  high: { short: "HIGH", code: "03" },
  max: { short: "MAX", code: "04" },
  xhigh: { short: "XHIGH", code: "04" },
};

/**
 * Designer-finalized (定稿) Precision Magnetic Vernier Effort Scale.
 * Physical reference: vernier caliper / camera lens focus ring in crisp flat vector Canvas 2D.
 * - Every 5th tick is taller and darker (逢 5 加长加亮)
 * - Smooth opacity fade at both ends (两端渐隐) so focus lands naturally on the active needle
 * - Exclusive ice-blue -> cobalt optical accent strictly on the active focal ticks & indicator dot
 * - 60fps exponential damping during drag & click, magnetic detent snap to discrete Effort notches
 * - Tabular monospace readout (zero horizontal jitter)
 */
export function VernierEffortScale({ levels, value, onChange }: VernierEffortScaleProps) {
  const safeLevels: EffortLevel[] = levels.length > 0 ? levels : ["low", "medium", "high", "max"];
  const activeIdx = Math.max(0, safeLevels.indexOf(value));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const stateRef = useRef({
    pos: activeIdx, // continuous damped index (0 .. n-1)
    vel: 0,
    target: activeIdx,
    dragging: false,
    hoverPos: -1,
    dampedHover: 0,
    count: safeLevels.length,
  });

  stateRef.current.count = safeLevels.length;
  if (!stateRef.current.dragging) {
    stateRef.current.target = activeIdx;
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = trackRef.current;
    if (!canvas || !track) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let rafId = 0;
    let lastTs = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const rect = track.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(120, rect.width);
      const h = Math.max(44, rect.height);
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      const st = stateRef.current;
      if (reducedMotion) {
        st.pos = st.target;
        st.vel = 0;
      } else if (st.dragging) {
        // Exponential damping while scrubbing (fast flicks feel weighted, never jumpy!)
        const k = 1 - Math.exp(-22 * dt);
        st.pos += (st.target - st.pos) * k;
        st.vel = 0;
      } else {
        // Magnetic detent spring snap with subtle overshoot
        const ax = (st.target - st.pos) * 320 - st.vel * 25;
        st.vel += ax * dt;
        st.pos += st.vel * dt;
      }

      const hoverTarget = st.hoverPos >= 0 ? 1 : 0;
      st.dampedHover += (hoverTarget - st.dampedHover) * (1 - Math.exp(-10 * dt));

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const n = Math.max(2, st.count);
      const padX = 20;
      const span = w - padX * 2;
      const totalTicks = (n - 1) * 10 + 1; // 10 sub-divisions per Effort stop -> major notch every 10, half-notch every 5
      const activeX = padX + (st.pos / (n - 1)) * span;
      const centerY = h * 0.43;

      // Subtle cool optical backlight strictly behind the active focal tick
      const glow = ctx.createRadialGradient(activeX, centerY, 2, activeX, centerY, 46);
      glow.addColorStop(0, `rgba(42, 168, 255, ${0.14 + 0.06 * st.dampedHover})`);
      glow.addColorStop(1, "rgba(42, 168, 255, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      for (let i = 0; i < totalTicks; i++) {
        const t = i / (totalTicks - 1);
        const x = padX + t * span;
        const isStop = i % 10 === 0;
        const isFive = i % 5 === 0;

        // Smooth fade at both outer ends (两端渐隐)
        const edgeDist = Math.min(t, 1 - t);
        const edgeAlpha = Math.min(1, Math.max(0.18, edgeDist / 0.16));

        // Proximity to active damped needle
        const distPx = Math.abs(x - activeX);
        const focus = Math.exp(-(distPx * distPx) / (2 * 22 * 22));
        const sharpFocus = Math.exp(-(distPx * distPx) / (2 * 5.5 * 5.5));

        const baseHalfH = isStop ? 9.5 : isFive ? 6.5 : 3.8;
        const halfH = baseHalfH + focus * 3.8 + sharpFocus * 2.2;
        const lineW = isStop ? 1.55 : isFive ? 1.2 : 1.0;

        // Interpolate neutral graphite -> ice-blue/cobalt ONLY in the focus zone
        const r = Math.round(130 + (0 - 130) * focus);
        const g = Math.round(134 + (113 - 134) * focus + 70 * sharpFocus);
        const b = Math.round(142 + (227 - 142) * focus + 24 * sharpFocus);
        const baseOpacity = isStop ? 0.52 : isFive ? 0.34 : 0.2;
        const alpha = Math.min(1, (baseOpacity + focus * 0.62) * edgeAlpha);

        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
        ctx.lineWidth = lineW;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x, centerY - halfH);
        ctx.lineTo(x, centerY + halfH * 0.85);
        ctx.stroke();

        // Subtle major-stop reference pip
        if (isStop && sharpFocus < 0.5) {
          ctx.fillStyle = `rgba(110, 114, 124, ${0.26 * edgeAlpha})`;
          ctx.beginPath();
          ctx.arc(x, centerY - halfH - 4.5, 1.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Crisp active focal needle + optical pip at tip
      const needleGrad = ctx.createLinearGradient(activeX, centerY - 14, activeX, centerY + 11);
      needleGrad.addColorStop(0, "#56CCF2");
      needleGrad.addColorStop(0.55, "#0071E3");
      needleGrad.addColorStop(1, "#0B5ED7");

      ctx.strokeStyle = needleGrad;
      ctx.lineWidth = 2.1;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(activeX, centerY - 11.5);
      ctx.lineTo(activeX, centerY + 9.5);
      ctx.stroke();

      // Focal ice-blue pip above active needle
      ctx.fillStyle = "#0071E3";
      ctx.beginPath();
      ctx.arc(activeX, centerY - 15.5, 2.3, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const clientXToFloatIndex = (clientX: number): number => {
    const track = trackRef.current;
    if (!track) return activeIdx;
    const rect = track.getBoundingClientRect();
    const padX = 20;
    const span = Math.max(1, rect.width - padX * 2);
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left - padX) / span));
    return ratio * (safeLevels.length - 1);
  };

  const commitFloatIndex = (fi: number) => {
    const idx = Math.max(0, Math.min(safeLevels.length - 1, Math.round(fi)));
    const next = safeLevels[idx];
    if (next && next !== value) onChange(next);
  };

  const meta = EFFORT_META[value] ?? { short: value.toUpperCase(), code: "01" };

  return (
    <div className="vernier-wrap">
      <div className="vernier-readout" aria-live="polite">
        <span className="vernier-code tabular">{meta.code}</span>
        <span className="vernier-val tabular">{meta.short}</span>
      </div>

      <div
        ref={trackRef}
        className="vernier-track"
        role="radiogroup"
        aria-label="Effort 强度"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          stateRef.current.dragging = true;
          const fi = clientXToFloatIndex(e.clientX);
          stateRef.current.target = fi;
          commitFloatIndex(fi);
        }}
        onPointerMove={(e) => {
          const fi = clientXToFloatIndex(e.clientX);
          stateRef.current.hoverPos = fi;
          if (stateRef.current.dragging) {
            stateRef.current.target = fi;
            commitFloatIndex(fi);
          }
        }}
        onPointerUp={(e) => {
          if (stateRef.current.dragging) {
            const fi = clientXToFloatIndex(e.clientX);
            const snapped = Math.round(fi);
            stateRef.current.dragging = false;
            stateRef.current.target = snapped;
            commitFloatIndex(snapped);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }
        }}
        onPointerLeave={() => {
          stateRef.current.hoverPos = -1;
        }}
      >
        <canvas ref={canvasRef} className="vernier-canvas" aria-hidden="true" />

        {/* Accessible detent stops aligned mathematically underneath every major tick */}
        <div className="vernier-stops">
          {safeLevels.map((lvl, idx) => {
            const pct = safeLevels.length > 1 ? (idx / (safeLevels.length - 1)) * 100 : 50;
            return (
              <button
                key={lvl}
                type="button"
                role="radio"
                aria-checked={lvl === value}
                className={`vernier-stop-btn ${lvl === value ? "active" : ""}`}
                style={{ left: `${pct}%` }}
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(lvl);
                }}
              >
                <span>{lvl}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
