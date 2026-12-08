import { useEffect, useRef } from "react";

interface VectorFieldCanvasProps {
  theme: "light" | "dark";
  activeCompute?: boolean;
}

/**
 * Interactive Architectural Vector Field (inspired by Anthropic / Claude's homepage).
 *
 * - Precision Retina lattice of slender vector needles driven by a slow harmonic curl field.
 * - Real-time magnetic mouse coupling: needles within ~270px rotate toward / swirl into the
 *   damped cursor wake, elongate dynamically, and illuminate with crystalline ice-silver sheen.
 * - When an AI Agent is actively running (`activeCompute`), a subtle concentric compute ripple
 *   propagates outward through the field so the whole workspace feels alive.
 * - Honors `prefers-reduced-motion: reduce` (renders a calm single static vector frame).
 */
export function VectorFieldCanvas({ theme, activeCompute = false }: VectorFieldCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const themeRef = useRef(theme);
  const activeRef = useRef(activeCompute);
  themeRef.current = theme;
  activeRef.current = activeCompute;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const SPACING = 34;
    const INFLUENCE_RADIUS = 310;
    const INFLUENCE_SQ = INFLUENCE_RADIUS * INFLUENCE_RADIUS;

    let width = 0;
    let height = 0;
    let cols = 0;
    let rows = 0;
    let offsetX = 0;
    let offsetY = 0;
    let angles = new Float32Array(0);
    let intensities = new Float32Array(0);

    // Damped mouse state for silky physical wake
    const pointer = {
      active: false,
      targetX: -9999,
      targetY: -9999,
      x: -9999,
      y: -9999,
      vx: 0,
      vy: 0,
      energy: 0,
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width || window.innerWidth));
      height = Math.max(1, Math.round(rect.height || window.innerHeight));
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      cols = Math.ceil(width / SPACING) + 1;
      rows = Math.ceil(height / SPACING) + 1;
      offsetX = (width - (cols - 1) * SPACING) * 0.5;
      offsetY = (height - (rows - 1) * SPACING) * 0.5;
      const total = cols * rows;
      angles = new Float32Array(total);
      intensities = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        angles[i] = -Math.PI * 0.25;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!pointer.active) {
        pointer.x = e.clientX;
        pointer.y = e.clientY;
      }
      pointer.targetX = e.clientX;
      pointer.targetY = e.clientY;
      pointer.active = true;
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("blur", onPointerLeave);

    let rafId = 0;
    let startTime = performance.now();

    const shortestAngleDiff = (from: number, to: number): number => {
      let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (diff < -Math.PI) diff += Math.PI * 2;
      return diff;
    };

    const renderFrame = (now: number) => {
      const t = (now - startTime) * 0.001;
      const isDark = themeRef.current === "dark";
      const computing = activeRef.current;

      // Smooth spring-damped pointer tracking + trailing energy
      if (pointer.active) {
        const nextVx = (pointer.targetX - pointer.x) * 0.16;
        const nextVy = (pointer.targetY - pointer.y) * 0.16;
        pointer.vx = pointer.vx * 0.72 + nextVx * 0.28;
        pointer.vy = pointer.vy * 0.72 + nextVy * 0.28;
        pointer.x += nextVx;
        pointer.y += nextVy;
        pointer.energy = Math.min(1, pointer.energy + 0.09);
      } else {
        pointer.vx *= 0.9;
        pointer.vy *= 0.9;
        pointer.energy = Math.max(0, pointer.energy - 0.035);
      }

      const speed = Math.hypot(pointer.vx, pointer.vy);
      const velocityAngle = speed > 0.35 ? Math.atan2(pointer.vy, pointer.vx) : 0;
      const speedBoost = Math.min(1, speed / 22);

      ctx.clearRect(0, 0, width, height);

      // Subtle magnetic cursor atmospheric spotlight that refracts through Liquid Glass
      if (pointer.energy > 0.01) {
        const haloR = 340 + speedBoost * 90;
        const grad = ctx.createRadialGradient(
          pointer.x,
          pointer.y,
          0,
          pointer.x,
          pointer.y,
          haloR,
        );
        if (isDark) {
          grad.addColorStop(0, `rgba(130, 194, 255, ${(0.135 * pointer.energy).toFixed(4)})`);
          grad.addColorStop(0.42, `rgba(138, 158, 255, ${(0.055 * pointer.energy).toFixed(4)})`);
          grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        } else {
          grad.addColorStop(0, `rgba(74, 134, 240, ${(0.115 * pointer.energy).toFixed(4)})`);
          grad.addColorStop(0.42, `rgba(105, 132, 220, ${(0.045 * pointer.energy).toFixed(4)})`);
          grad.addColorStop(1, "rgba(255, 255, 255, 0)");
        }
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }

      const centerX = width * 0.56;
      const centerY = height * 0.46;

      ctx.lineCap = "round";

      // Batch ambient (far from cursor) needles into 1 path for ultra-low CPU
      ctx.beginPath();
      const highlighted: Array<{
        x: number;
        y: number;
        ang: number;
        len: number;
        intensity: number;
      }> = [];

      let idx = 0;
      for (let r = 0; r < rows; r++) {
        const y = offsetY + r * SPACING;
        for (let c = 0; c < cols; c++) {
          const x = offsetX + c * SPACING;

          // Base smooth harmonic vector flow (quiet, mathematical, organic)
          let targetAngle =
            Math.sin(x * 0.0028 + t * 0.38) * 0.95 +
            Math.cos(y * 0.0032 - t * 0.28) * 0.85 +
            Math.sin((x + y) * 0.0018 + t * 0.22) * 0.45;

          let targetIntensity = 0;

          // Subtle harmonic ripple across the field when an AI Agent is computing
          if (computing) {
            const cdx = x - centerX;
            const cdy = y - centerY;
            const cdist = Math.hypot(cdx, cdy);
            const wave = Math.sin(cdist * 0.013 - t * 2.1);
            if (wave > 0.45) {
              const w = (wave - 0.45) / 0.55;
              targetAngle += w * 0.32;
              targetIntensity = Math.max(targetIntensity, w * 0.24);
            }
          }

          // Real-time magnetic cursor coupling (radial attraction + tangential velocity swirl)
          if (pointer.energy > 0.01) {
            const dx = pointer.x - x;
            const dy = pointer.y - y;
            const distSq = dx * dx + dy * dy;
            if (distSq < INFLUENCE_SQ) {
              const dist = Math.sqrt(distSq) || 1;
              const falloff = 1 - dist / INFLUENCE_RADIUS;
              const smooth = falloff * falloff * (3 - 2 * falloff) * pointer.energy;

              // Smooth radial-streamline blend without harsh singularity at dist -> 0
              const radialWeight = Math.min(1, dist / 44);
              const toCursor = Math.atan2(dy, dx);
              const swirl = toCursor + Math.PI * 0.16 * (1 - falloff);
              const coreAngle = speed > 0.45 ? velocityAngle : targetAngle;
              const guided =
                coreAngle + shortestAngleDiff(coreAngle, swirl) * radialWeight;
              const blendedCursor =
                speed > 0.8
                  ? guided + shortestAngleDiff(guided, velocityAngle) * (0.45 * speedBoost)
                  : guided;

              targetAngle =
                targetAngle + shortestAngleDiff(targetAngle, blendedCursor) * Math.min(1, smooth * 1.12);
              targetIntensity = Math.max(targetIntensity, smooth * (0.85 + speedBoost * 0.25));
            }
          }

          // Smooth temporal damping so needles glide like physical magnetic fluid
          const curAng = angles[idx]!;
          const nextAng = reducedMotion
            ? targetAngle
            : curAng + shortestAngleDiff(curAng, targetAngle) * 0.16;
          angles[idx] = nextAng;

          const curInt = intensities[idx]!;
          const nextInt = reducedMotion ? targetIntensity : curInt + (targetIntensity - curInt) * 0.14;
          intensities[idx] = nextInt;

          if (nextInt > 0.055) {
            highlighted.push({
              x,
              y,
              ang: nextAng,
              len: 9 + nextInt * 14,
              intensity: nextInt,
            });
          } else {
            const half = 4.5;
            const cos = Math.cos(nextAng) * half;
            const sin = Math.sin(nextAng) * half;
            ctx.moveTo(x - cos, y - sin);
            ctx.lineTo(x + cos, y + sin);
          }

          idx++;
        }
      }

      // Draw calm ambient lattice in one stroke call
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = isDark
        ? "rgba(186, 208, 246, 0.155)"
        : "rgba(32, 48, 84, 0.12)";
      ctx.stroke();

      // Draw cursor-excited & wave-excited needles with crystalline gradient luminance + leading tip bead
      for (let i = 0; i < highlighted.length; i++) {
        const h = highlighted[i]!;
        const half = h.len * 0.5;
        const cos = Math.cos(h.ang) * half;
        const sin = Math.sin(h.ang) * half;
        const k = Math.min(1, h.intensity);

        ctx.beginPath();
        ctx.moveTo(h.x - cos, h.y - sin);
        ctx.lineTo(h.x + cos, h.y + sin);
        ctx.lineWidth = 1.15 + k * 0.95;

        if (isDark) {
          // Silver-slate -> crystalline ice-blue -> pure white specular tip
          const r = Math.round(148 + k * 96);
          const g = Math.round(196 + k * 54);
          const b = 255;
          const a = 0.2 + k * 0.72;
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
          ctx.stroke();

          if (k > 0.26) {
            ctx.beginPath();
            ctx.arc(h.x + cos, h.y + sin, 1.05 + k * 0.55, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(232, 245, 255, ${(k * 0.85).toFixed(3)})`;
            ctx.fill();
          }
        } else {
          // Cool slate -> refined cobalt-indigo specular
          const r = Math.round(46 - k * 14);
          const g = Math.round(88 + k * 28);
          const b = Math.round(174 + k * 68);
          const a = 0.16 + k * 0.6;
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
          ctx.stroke();

          if (k > 0.26) {
            ctx.beginPath();
            ctx.arc(h.x + cos, h.y + sin, 1.0 + k * 0.5, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(42, 102, 224, ${(k * 0.78).toFixed(3)})`;
            ctx.fill();
          }
        }
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
    };
  }, []);

  return <canvas ref={canvasRef} className="vector-field-canvas" aria-hidden="true" />;
}
