import { useEffect, useRef } from "react";

interface OpticalPresenceDialProps {
  running?: boolean;
  size?: number;
}

/**
 * Designer-finalized (定稿) Precision Optical Presence Dial.
 * - Swiss watch-bezel concentric vector ticks (every 5th tick taller & darker)
 * - Exclusive ice-blue -> cobalt optical arc + single illuminated tip focal dot
 * - Seamless 5-second idle loop, smoothly accelerating with exponential damping when Agent is running
 */
export function OpticalPresenceDial({ running = false, size = 68 }: OpticalPresenceDialProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runningRef = useRef(running);
  runningRef.current = running;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let rafId = 0;
    let lastTs = performance.now();
    let angle = -Math.PI * 0.5;
    let speed = (Math.PI * 2) / 5.0; // 5s seamless idle loop
    let arcSpan = Math.PI * 0.52;

    const render = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(size * dpr);
      if (canvas.width !== pw || canvas.height !== pw) {
        canvas.width = pw;
        canvas.height = pw;
      }

      const isRun = runningRef.current;
      const targetSpeed = isRun ? Math.PI * 2.1 : (Math.PI * 2) / 5.2;
      const targetSpan = isRun ? Math.PI * 0.95 : Math.PI * 0.46;
      const k = 1 - Math.exp(-5 * dt);
      speed += (targetSpeed - speed) * k;
      arcSpan += (targetSpan - arcSpan) * k;

      if (!reducedMotion) {
        angle += speed * dt;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const outerR = size * 0.44;
      const innerR = size * 0.36;

      // 36 precision bezel ticks (逢 5 / 6 加长加亮)
      const ticks = 36;
      for (let i = 0; i < ticks; i++) {
        const a = (i / ticks) * Math.PI * 2 - Math.PI / 2;
        const isMajor = i % 6 === 0;
        const r0 = isMajor ? innerR - 2.2 : innerR + 0.5;
        const r1 = outerR;
        ctx.strokeStyle = isMajor ? "rgba(13, 14, 18, 0.24)" : "rgba(13, 14, 18, 0.1)";
        ctx.lineWidth = isMajor ? 1.2 : 0.9;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.stroke();
      }

      // Subtle inner glass lens ring
      ctx.strokeStyle = "rgba(13, 14, 18, 0.06)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, innerR - 5.5, 0, Math.PI * 2);
      ctx.stroke();

      // Exclusive ice-blue -> cobalt optical sweep arc
      const arcR = innerR - 5.5;
      const startA = angle - arcSpan;
      const endA = angle;
      const xStart = cx + Math.cos(startA) * arcR;
      const yStart = cy + Math.sin(startA) * arcR;
      const xEnd = cx + Math.cos(endA) * arcR;
      const yEnd = cy + Math.sin(endA) * arcR;

      const grad = ctx.createLinearGradient(xStart, yStart, xEnd, yEnd);
      grad.addColorStop(0, "rgba(86, 204, 242, 0.0)");
      grad.addColorStop(0.55, "rgba(86, 204, 242, 0.58)");
      grad.addColorStop(1, "rgba(0, 113, 227, 0.95)");

      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx, cy, arcR, startA, endA);
      ctx.stroke();

      // Single illuminated focal tip + faint cool caustic halo
      const halo = ctx.createRadialGradient(xEnd, yEnd, 0.5, xEnd, yEnd, 8.5);
      halo.addColorStop(0, "rgba(86, 204, 242, 0.45)");
      halo.addColorStop(1, "rgba(86, 204, 242, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(xEnd, yEnd, 8.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#0071E3";
      ctx.beginPath();
      ctx.arc(xEnd, yEnd, 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [size]);

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      style={{ width: size, height: size, display: "block", margin: "0 auto 14px" }}
      aria-hidden="true"
    />
  );
}
