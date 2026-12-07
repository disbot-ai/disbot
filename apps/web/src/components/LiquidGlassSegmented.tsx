import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface LiquidGlassOption<T extends string = string> {
  value: T;
  label: string;
  subLabel?: string;
  badge?: string | number;
  title?: string;
  disabled?: boolean;
}

interface LiquidGlassSegmentedProps<T extends string> {
  options: LiquidGlassOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  fullWidth?: boolean;
  ariaLabel?: string;
}

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Real-time WebGL2 convex SDF rounded-capsule liquid glass shader:
 * - Physical bevel normal derived from SDF gradient (NOT flat backdrop-filter frost)
 * - RGB radial chromatic dispersion along the curved glass rim (ice-blue -> cobalt)
 * - Two-layer Dinggao shadow: neutral ambient shadow + faint cool transmitted caustic shadow
 * - Smooth damped specular highlight tracking pointer position
 */
const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform vec2 u_pillCenter;
uniform vec2 u_pillHalf;
uniform float u_pillRadius;
uniform vec2 u_pointer;
uniform float u_hover;
uniform float u_time;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec2 calcNormal(vec2 p, vec2 b, float r) {
  float eps = 1.25;
  float dx = sdRoundBox(p + vec2(eps, 0.0), b, r) - sdRoundBox(p - vec2(eps, 0.0), b, r);
  float dy = sdRoundBox(p + vec2(0.0, eps), b, r) - sdRoundBox(p - vec2(0.0, eps), b, r);
  vec2 g = vec2(dx, dy);
  float len = length(g);
  return len > 1e-4 ? g / len : vec2(0.0, -1.0);
}

void main() {
  vec2 px = vec2(v_uv.x * u_res.x, (1.0 - v_uv.y) * u_res.y);
  vec2 p = px - u_pillCenter;
  vec2 b = max(u_pillHalf, vec2(4.0));
  float r = min(u_pillRadius, min(b.x, b.y));

  float d = sdRoundBox(p, b, r);

  // Layer 0 (outside): two-layer Dinggao shadow
  // 1) Neutral ambient shadow slightly below
  float dAmbient = sdRoundBox(p - vec2(0.0, 2.2), b - vec2(1.0), max(r - 1.0, 1.0));
  float ambientShadow = exp(-max(dAmbient, 0.0) * 0.24) * 0.085 * step(0.0, d);

  // 2) Faint cool ice-blue transmitted caustic shadow
  float dCaustic = sdRoundBox(p - vec2(0.0, 3.2), b - vec2(1.5), max(r - 1.5, 1.0));
  float causticGlow = exp(-max(dCaustic, 0.0) * 0.14) * (0.14 + 0.07 * u_hover) * step(0.0, d);

  vec3 col = vec3(0.06, 0.08, 0.12) * ambientShadow + vec3(0.18, 0.64, 0.98) * causticGlow;
  float alpha = ambientShadow + causticGlow * 0.85;

  // Layer 1 (inside): optical liquid glass lens
  float aa = 1.0 - smoothstep(-0.75, 0.75, d);
  if (aa > 0.001) {
    float depth = max(-d, 0.0);
    float rimWidth = min(11.0, r * 0.68);
    float edgeMask = 1.0 - smoothstep(0.0, rimWidth, depth);
    float fresnel = pow(edgeMask, 1.85);

    vec2 n2 = calcNormal(p, b, r);
    float nz = sqrt(max(0.08, 1.0 - clamp(edgeMask * edgeMask * 0.88, 0.0, 0.92)));
    vec3 N = normalize(vec3(n2 * edgeMask * 0.85, nz));

    // Gentle 5s ambient specular sweep + damped pointer light
    float sweepX = sin(u_time * 1.2566) * (b.x * 0.55);
    vec2 lightTarget = mix(vec2(sweepX, -b.y * 0.85), u_pointer - u_pillCenter, u_hover * 0.75);
    vec3 L = normalize(vec3(lightTarget.x * 0.015, -0.55 + lightTarget.y * 0.01, 1.0));
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 H = normalize(L + V);

    float spec = pow(max(dot(N, H), 0.0), 26.0);
    float topRim = smoothstep(2.6, 0.0, depth) * clamp(-n2.y * 0.65 + 0.55, 0.0, 1.0);

    // Chromatic edge dispersion (RGB channel separation across curved glass bevel)
    float dR = sdRoundBox(p - n2 * 1.45, b, r);
    float dB = sdRoundBox(p + n2 * 1.45, b, r);
    float dispCyan = smoothstep(-5.5, -0.2, dR) * edgeMask;
    float dispCobalt = smoothstep(-5.5, -0.2, dB) * edgeMask;

    // Pure optical white glass core + whisper-clean ice-blue/cobalt edge refraction
    vec3 glassBase = vec3(0.992, 0.996, 1.0);
    vec3 iceTint = vec3(0.42, 0.84, 1.0);
    vec3 cobaltTint = vec3(0.04, 0.44, 0.92);

    vec3 glassCol = glassBase;
    glassCol = mix(glassCol, mix(glassBase, iceTint, 0.34), fresnel * 0.62);
    glassCol += iceTint * dispCyan * 0.14;
    glassCol += cobaltTint * dispCobalt * 0.10;
    glassCol += vec3(1.0) * (spec * 0.42 + topRim * 0.52);

    // Subtle hairline optical edge contour so the glass reads crisp on pure white
    float outerContour = smoothstep(1.35, 0.0, depth);
    vec3 contourCol = mix(vec3(0.76, 0.88, 0.98), vec3(0.28, 0.66, 0.98), 0.35 + 0.35 * u_hover);
    glassCol = mix(glassCol, contourCol, outerContour * 0.55);

    float glassAlpha = mix(0.84, 0.97, edgeMask * 0.6 + topRim * 0.4);
    col = mix(col, glassCol, aa);
    alpha = mix(alpha, glassAlpha, aa);
  }

  outColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

/**
 * Designer-finalized (定稿) WebGL2 Liquid Glass Segmented Control.
 * Renders a real convex SDF refractive glass lens with subtle RGB chromatic dispersion,
 * two-layer ambient + cool caustic shadow, and 60fps exponentially-damped spring glide.
 */
export function LiquidGlassSegmented<T extends string>({
  options,
  value,
  onChange,
  size = "md",
  fullWidth = false,
  ariaLabel,
}: LiquidGlassSegmentedProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [webglReady, setWebglReady] = useState(true);
  const [fallbackRect, setFallbackRect] = useState<{ left: number; width: number } | null>(null);

  // Mutable animation state for zero-rerender 60fps physics
  const physRef = useRef({
    cx: 0,
    w: 0,
    vx: 0,
    vw: 0,
    targetCx: 0,
    targetW: 0,
    pointerX: 0,
    pointerY: 0,
    dampedPtrX: 0,
    dampedPtrY: 0,
    hover: 0,
    targetHover: 0,
    initialized: false,
    canvasW: 0,
    canvasH: 0,
  });

  const measureActive = () => {
    const track = trackRef.current;
    const btn = itemRefs.current.get(value);
    if (!track || !btn) return;
    const tr = track.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const pad = 12; // extra canvas bleed for two-layer caustic shadow
    const cx = br.left - tr.left + br.width / 2 + pad;
    const w = br.width;
    const p = physRef.current;
    p.targetCx = cx;
    p.targetW = w;
    if (!p.initialized) {
      p.cx = cx;
      p.w = w;
      p.dampedPtrX = cx;
      p.dampedPtrY = tr.height / 2 + pad;
      p.pointerX = cx;
      p.pointerY = tr.height / 2 + pad;
      p.initialized = true;
    }
    setFallbackRect({ left: br.left - tr.left, width: br.width });
  };

  useLayoutEffect(() => {
    measureActive();
  }, [value, options.length, size, fullWidth]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const ro = new ResizeObserver(() => measureActive());
    ro.observe(track);
    return () => ro.disconnect();
  }, [value, options.length]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = trackRef.current;
    if (!canvas || !track) return;

    const gl = canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: false });
    if (!gl) {
      setWebglReady(false);
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      setWebglReady(false);
      return;
    }

    const prog = gl.createProgram();
    if (!prog) {
      setWebglReady(false);
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      setWebglReady(false);
      return;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const aPos = gl.getAttribLocation(prog, "a_pos");
    const uRes = gl.getUniformLocation(prog, "u_res");
    const uCenter = gl.getUniformLocation(prog, "u_pillCenter");
    const uHalf = gl.getUniformLocation(prog, "u_pillHalf");
    const uRad = gl.getUniformLocation(prog, "u_pillRadius");
    const uPtr = gl.getUniformLocation(prog, "u_pointer");
    const uHover = gl.getUniformLocation(prog, "u_hover");
    const uTime = gl.getUniformLocation(prog, "u_time");

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pad = 12;
    let rafId = 0;
    let lastTs = performance.now();
    const startTs = lastTs;

    const render = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const rect = track.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = rect.width + pad * 2;
      const cssH = rect.height + pad * 2;
      const targetPixelW = Math.max(2, Math.round(cssW * dpr));
      const targetPixelH = Math.max(2, Math.round(cssH * dpr));

      if (canvas.width !== targetPixelW || canvas.height !== targetPixelH) {
        canvas.width = targetPixelW;
        canvas.height = targetPixelH;
      }

      const p = physRef.current;
      if (reducedMotion) {
        p.cx = p.targetCx;
        p.w = p.targetW;
        p.hover = p.targetHover;
        p.dampedPtrX = p.pointerX;
        p.dampedPtrY = p.pointerY;
      } else {
        // Underdamped spring with subtle physical weight & tiny overshoot
        const stiffness = 290;
        const damping = 24;
        const ax = (p.targetCx - p.cx) * stiffness - p.vx * damping;
        p.vx += ax * dt;
        p.cx += p.vx * dt;

        const aw = (p.targetW - p.w) * stiffness - p.vw * damping;
        p.vw += aw * dt;
        p.w += p.vw * dt;

        // Exponential damping for pointer tracking (fast flicks never jump!)
        const k = 1 - Math.exp(-12 * dt);
        p.hover += (p.targetHover - p.hover) * k;
        p.dampedPtrX += (p.pointerX - p.dampedPtrX) * k;
        p.dampedPtrY += (p.pointerY - p.dampedPtrY) * k;
      }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      if (p.w > 4) {
        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

        const pillH = Math.max(24, rect.height - 6);
        gl.uniform2f(uRes, cssW, cssH);
        gl.uniform2f(uCenter, p.cx, cssH * 0.5);
        gl.uniform2f(uHalf, p.w * 0.5, pillH * 0.5);
        gl.uniform1f(uRad, pillH * 0.5);
        gl.uniform2f(uPtr, p.dampedPtrX, p.dampedPtrY);
        gl.uniform1f(uHover, p.hover);
        gl.uniform1f(uTime, reducedMotion ? 0 : (now - startTs) / 1000);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track) return;
    const tr = track.getBoundingClientRect();
    physRef.current.pointerX = e.clientX - tr.left + 12;
    physRef.current.pointerY = e.clientY - tr.top + 12;
    physRef.current.targetHover = 1;
  };

  const handlePointerLeave = () => {
    physRef.current.targetHover = 0;
  };

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`lg-seg ${size === "sm" ? "lg-seg-sm" : ""} ${fullWidth ? "lg-seg-full" : ""}`}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      {webglReady ? (
        <canvas ref={canvasRef} className="lg-seg-canvas" aria-hidden="true" />
      ) : (
        fallbackRect && (
          <div
            className="lg-seg-fallback"
            style={{
              transform: `translateX(${fallbackRect.left}px)`,
              width: fallbackRect.width,
            }}
            aria-hidden="true"
          />
        )
      )}

      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              if (el) itemRefs.current.set(opt.value, el);
              else itemRefs.current.delete(opt.value);
            }}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            title={opt.title}
            className={`lg-seg-item ${active ? "active" : ""}`}
            onClick={() => onChange(opt.value)}
          >
            <span>{opt.label}</span>
            {opt.subLabel && <span className="lg-seg-sub">{opt.subLabel}</span>}
            {opt.badge !== undefined && opt.badge !== 0 && (
              <span className="lg-seg-badge tabular">{opt.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
