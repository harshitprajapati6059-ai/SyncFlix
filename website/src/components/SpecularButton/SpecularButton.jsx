'use client';

import { useRef, useEffect } from 'react';
import Link from 'next/link';
import { Renderer, Program, Mesh, Triangle, Color } from 'ogl';
import './SpecularButton.css';

const PAD = 20;

const VERT = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const FRAG = `#version 300 es
precision highp float;

uniform vec2 uCenter;
uniform vec2 uHalfSize;
uniform float uRadius;
uniform float uAngle;
uniform float uPx;
uniform vec3 uLineColor;
uniform vec3 uBaseColor;
uniform float uIntensity;
uniform float uShineSize;
uniform float uShineFade;
uniform float uThickness;
uniform float uBaseWidth;

out vec4 fragColor;

float sdRoundedRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float shapeSDF(vec2 p) { return sdRoundedRect(p, uHalfSize, uRadius); }

float gaussianLine(float d, float sigma) {
  float x = d / (sigma + 1e-6);
  float k = mix(1.0, 1.6, smoothstep(0.0, 1.5, x));
  return exp(-k * x * x);
}

void main() {
  vec2 p = gl_FragCoord.xy - uCenter;
  float d = shapeSDF(p);
  vec2 L = vec2(cos(uAngle), sin(uAngle));

  // Dark base stroke hugging the edge for a sense of thickness
  float base = (1.0 - smoothstep(0.0, uBaseWidth, abs(d))) * 0.45;

  // Symmetric specular: the edges facing toward/away from the light both
  // catch a streak. The angular window (size + fade) is measured with an
  // elliptical normal so it varies continuously along straight edges.
  vec2 nEll = normalize(p / (uHalfSize * uHalfSize) + 1e-6);
  float phi = acos(clamp(abs(dot(nEll, L)), 0.0, 1.0));
  float rim = 1.0 - smoothstep(uShineSize - uShineFade, uShineSize + uShineFade + 1e-4, phi);
  float line = gaussianLine(d, uThickness);
  float edgeClamp = 1.0 - smoothstep(0.5 * uPx, 3.0 * uPx, abs(d));
  float hi = line * rim * edgeClamp * uIntensity;

  vec3 col = uBaseColor * base + uLineColor * hi;
  float a = clamp(base + hi, 0.0, 1.0);
  fragColor = vec4(col, a);
}
`;

const SpecularButton = ({
  children = 'Get Started',
  size = 'lg',
  radius = 18,
  tint = '#ffffff',
  tintOpacity = 0,
  blur = 0,
  textColor = '#f5f5f5',
  lineColor = '#ffffff',
  baseColor = '#525252',
  intensity = 1,
  shineSize = 10,
  shineFade = 40,
  thickness = 1,
  speed = 0.35,
  followMouse = true,
  proximity = 250,
  autoAnimate = false,
  disabled = false,
  onClick,
  className = '',
  type = 'button',
  href,
  prefetch,
  download
}) => {
  const btnRef = useRef(null);
  const fxRef = useRef(null);
  const propsRef = useRef({});

  propsRef.current = { radius, lineColor, baseColor, intensity, shineSize, shineFade, thickness, speed, followMouse, proximity, autoAnimate };

  useEffect(() => {
    const btn = btnRef.current;
    const fx = fxRef.current;
    if (!btn || !fx) return;

    const dpr = window.devicePixelRatio || 1;
    const renderer = new Renderer({ alpha: true, premultipliedAlpha: true, antialias: true, dpr });
    const gl = renderer.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const geometry = new Triangle(gl);
    if (geometry.attributes.uv) delete geometry.attributes.uv;

    const program = new Program(gl, {
      vertex: VERT,
      fragment: FRAG,
      uniforms: {
        uCenter: { value: [0, 0] },
        uHalfSize: { value: [1, 1] },
        uRadius: { value: 0 },
        uAngle: { value: 2.4 },
        uPx: { value: dpr },
        uLineColor: { value: [1, 1, 1] },
        uBaseColor: { value: [0.32, 0.32, 0.32] },
        uIntensity: { value: 1 },
        uShineSize: { value: 0.17 },
        uShineFade: { value: 0.7 },
        uThickness: { value: 1 },

        uBaseWidth: { value: dpr }
      }
    });

    const mesh = new Mesh(gl, { geometry, program });
    fx.appendChild(gl.canvas);

    // The button's box, cached. Every read of it used to happen inside the
    // pointermove handler, which forces a synchronous layout flush - and with
    // several of these buttons on a page that is several full reflows per
    // pointer event, on top of whatever else is animating. Now the rect is
    // re-read only when something can actually have moved it, and only from
    // inside the rAF loop where layout is settled anyway.
    const sizeRef = { w: 1, h: 1, cx: 0, cy: 0, left: 0, top: 0, right: 0, bottom: 0 };
    let rectDirty = true;
    let needsRender = true;

    const measure = () => {
      // Fractional size + explicit center keep the SDF pinned to the exact
      // CSS border, instead of drifting up to a pixel from offsetWidth rounding.
      const rect = btn.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      sizeRef.left = rect.left;
      sizeRef.top = rect.top;
      sizeRef.right = rect.right;
      sizeRef.bottom = rect.bottom;
      sizeRef.cx = rect.left + w / 2;
      sizeRef.cy = rect.top + h / 2;
      rectDirty = false;
      if (w === sizeRef.w && h === sizeRef.h) return;
      sizeRef.w = w;
      sizeRef.h = h;
      renderer.setSize(w + PAD * 2, h + PAD * 2);
      program.uniforms.uCenter.value = [(PAD + w / 2) * dpr, (PAD + h / 2) * dpr];
      program.uniforms.uHalfSize.value = [(w / 2) * dpr, (h / 2) * dpr];
      needsRender = true;
    };

    const invalidateRect = () => {
      rectDirty = true;
    };
    const ro = new ResizeObserver(invalidateRect);
    ro.observe(btn);
    window.addEventListener('scroll', invalidateRect, { passive: true });
    window.addEventListener('resize', invalidateRect);
    measure();

    // Light angle steers toward the pointer (anywhere on the page) and falls
    // back to a slow sweep when the pointer hasn't moved yet. The listener does
    // nothing but record the coordinates - all the maths moved into the loop.
    let pointerX = 0;
    let pointerY = 0;
    let hasPointer = false;
    const onPointerMove = e => {
      pointerX = e.clientX;
      pointerY = e.clientY;
      hasPointer = true;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    let angle = 2.4;
    let idleAngle = 2.4;
    let bright = 0;
    let lastAngle = angle;
    let lastBright = bright;
    let last = performance.now();
    let raf = 0;
    let running = false;

    const lineC = new Color();
    const baseC = new Color();

    const update = now => {
      raf = requestAnimationFrame(update);
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const p = propsRef.current;

      if (rectDirty) measure();

      let pointerAngle = null;
      let proximityT = 0;
      if (hasPointer) {
        const dx = Math.max(sizeRef.left - pointerX, 0, pointerX - sizeRef.right);
        const dy = Math.max(sizeRef.top - pointerY, 0, pointerY - sizeRef.bottom);
        const dist = Math.hypot(dx, dy);
        // Over the button itself the light settles on the diagonal (framing the
        // corners) and gently sways with the cursor position within the button.
        if (dist === 0) {
          const nx = (pointerX - sizeRef.cx) / (sizeRef.w / 2);
          const ny = (sizeRef.cy - pointerY) / (sizeRef.h / 2);
          pointerAngle = Math.atan2(2 / sizeRef.h, -2 / sizeRef.w) + nx * 0.3 + ny * 0.15;
        } else {
          pointerAngle = Math.atan2(sizeRef.cy - pointerY, pointerX - sizeRef.cx);
        }
        const t = Math.max(0, 1 - dist / Math.max(p.proximity, 1));
        proximityT = t * t * (3 - 2 * t);
      }

      idleAngle += p.speed * dt;
      const steer = p.followMouse && pointerAngle != null && (!p.autoAnimate || proximityT > 0);
      const target = steer ? pointerAngle : idleAngle;
      const diff = ((target - angle + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      angle += diff * (1 - Math.exp(-dt * 7));

      // Shine fades in with pointer proximity unless autoAnimate keeps it on
      const brightTarget = p.autoAnimate ? 1 : proximityT;
      bright += (brightTarget - bright) * (1 - Math.exp(-dt * 8));

      // With the pointer away and autoAnimate off, the shine is at zero and the
      // only thing left on screen is the static base stroke - the angle keeps
      // drifting but nothing it drives is visible. Redrawing that is a wasted
      // WebGL frame, every frame, for the whole life of the page.
      const lit = bright > 0.002 || lastBright > 0.002;
      const moved = Math.abs(angle - lastAngle) > 2e-4 || Math.abs(bright - lastBright) > 2e-4;
      if (!needsRender && !(lit && moved)) return;
      needsRender = false;
      lastAngle = angle;
      lastBright = bright;

      lineC.set(p.lineColor);
      baseC.set(p.baseColor);
      program.uniforms.uAngle.value = angle;
      program.uniforms.uRadius.value = Math.min(p.radius, Math.min(sizeRef.w, sizeRef.h) / 2) * dpr;
      program.uniforms.uLineColor.value = [lineC.r, lineC.g, lineC.b];
      program.uniforms.uBaseColor.value = [baseC.r, baseC.g, baseC.b];
      program.uniforms.uIntensity.value = p.intensity * bright;
      program.uniforms.uShineSize.value = (p.shineSize * Math.PI) / 180;
      program.uniforms.uShineFade.value = (p.shineFade * Math.PI) / 180;
      program.uniforms.uThickness.value = p.thickness * dpr;
      renderer.render({ scene: mesh });
    };

    const start = () => {
      if (running) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(update);
    };
    const stop = () => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(raf);
    };

    // Buttons far down the page shouldn't be running a GL loop at all. Only the
    // one actually on screen animates; the rest cost nothing until scrolled to.
    let onScreen = false;
    const io = new IntersectionObserver(entries => {
      onScreen = entries[entries.length - 1].isIntersecting;
      needsRender = true;
      invalidateRect();
      if (onScreen && !document.hidden) start();
      else stop();
    });
    io.observe(btn);

    const onVisibility = () => {
      if (document.hidden) stop();
      else if (onScreen) start();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('scroll', invalidateRect);
      window.removeEventListener('resize', invalidateRect);
      window.removeEventListener('pointermove', onPointerMove);
      if (gl.canvas.parentNode === fx) fx.removeChild(gl.canvas);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  const rootClassName = `specular-button specular-button--${size}${className ? ` ${className}` : ''}`;
  const rootStyle = {
    '--sb-radius': `${radius}px`,
    '--sb-tint': tint,
    '--sb-tint-opacity': tintOpacity,
    '--sb-blur': `${blur}px`,
    '--sb-text-color': textColor
  };

  const content = (
    <>
      <span ref={fxRef} className="specular-button__fx" aria-hidden="true" />
      <span className="specular-button__label">{children}</span>
    </>
  );

  // Link mode: plain <a> for file downloads (Link prefetch is pointless for
  // static assets), Next.js <Link> for in-app navigation.
  if (href) {
    const Tag = download ? 'a' : Link;
    // prefetch is meaningless on the plain <a>, so it is only passed through in
    // Link mode. `true` there means the whole route, not just up to the nearest
    // loading boundary - these are the app's entry points and the click has to
    // land on something that is already downloaded.
    const linkProps = download ? {} : { prefetch: prefetch ?? true };
    return (
      <Tag
        ref={btnRef}
        href={href}
        download={download}
        onClick={onClick}
        className={rootClassName}
        style={rootStyle}
        {...linkProps}
      >
        {content}
      </Tag>
    );
  }

  return (
    <button
      ref={btnRef}
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={rootClassName}
      style={rootStyle}
    >
      {content}
    </button>
  );
};

export default SpecularButton;
