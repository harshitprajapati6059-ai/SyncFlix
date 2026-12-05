'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  Plus,
  Hash,
  Menu,
  X,
  ArrowRight,
  Download,
  MonitorPlay,
  Users,
  MessageSquare,
  UserX,
  Crown,
  Puzzle,
  Zap,
  Coffee,
  Sparkles,
} from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import Lenis from 'lenis';
import Link from 'next/link';
import SyncLogo from '@/components/ui/SyncLogo';
import SiteFooter from '@/components/marketing/SiteFooter';
import { HOME_FAQS } from '@/content/nav';
import ScrollStack, { ScrollStackItem } from '@/components/ScrollStack/ScrollStack';
import SpecularButton from '@/components/SpecularButton/SpecularButton';
import { useIsTouchDevice, useIsTouchDeviceResolved } from '@/hooks/useMediaQuery';

gsap.registerPlugin(useGSAP, ScrollTrigger);

// three.js is ~600KB and the fluid simulation allocates seven float render
// targets on mount. Bundled statically, all of that has to be parsed and run
// before hydration finishes, right as Lenis is being created and the
// hero entrance is playing - which is exactly what made the first load stutter.
// Loading it in its own chunk, browser-only, keeps it off that critical path.
const LiquidEther = dynamic(() => import('@/components/LiquidEther/LiquidEther'), { ssr: false });

// Same reasoning, and it has to be lazy too: the globe imports three as well, so
// leaving it static would keep the library in the first-load bundle no matter
// what LiquidEther does. It sits several sections below the fold, in a
// fixed-height box, so loading it late costs nothing and shifts nothing.
const Globe = dynamic(() => import('@/components/Globe/Globe'), { ssr: false });

// Defined outside the component: inline arrays/objects would be a new reference
// on every render and re-initialize the WebGL scenes.
const ETHER_COLORS = ['#6ee7b7', '#38bdf8', '#a78bfa'];

// Shared by the desktop link row and the mobile disclosure panel.
const NAV_LINKS = [
  { href: '#features', label: 'Features' },
  { href: '#how-it-works', label: 'How it works' },
  { href: '#extension', label: 'Extension' },
  { href: '/guides', label: 'Guides' },
  { href: '/faq', label: 'FAQ' },
];

// The three platform pages, linked by name from the section that names them.
const PLATFORM_LINKS = [
  { href: '/watch-together/netflix', label: 'Netflix' },
  { href: '/watch-together/youtube', label: 'YouTube' },
  { href: '/watch-together/prime-video', label: 'Prime Video' },
];

// SpecularButton presets tuned to the theme: mint primary CTAs and a neutral
// glass secondary, both with the white specular rim following the cursor.
const SPECULAR_PRIMARY = {
  tint: '#6ee7b7',
  tintOpacity: 0.85,
  blur: 8,
  textColor: '#0a0a0f',
  lineColor: '#ffffff',
  baseColor: '#065f46',
  radius: 12,
  intensity: 1.2,
};

const SPECULAR_SECONDARY = {
  tint: '#ffffff',
  tintOpacity: 0.06,
  blur: 8,
  textColor: '#e8e8f0',
  lineColor: '#ffffff',
  baseColor: '#6b6b80',
  radius: 12,
};

const GLOBE_DOTS = { color: '#6ee7b7', size: 5, density: 8, allDots: false };
const GLOBE_MARKERS = {
  markers: [
    { lat: 40.71, lng: -74.01 }, // New York
    { lat: 51.51, lng: -0.13 }, // London
    { lat: 19.08, lng: 72.88 }, // Mumbai
    { lat: 35.68, lng: 139.69 }, // Tokyo
    { lat: -33.87, lng: 151.21 }, // Sydney
    { lat: -23.55, lng: -46.63 }, // Sao Paulo
  ],
  color: '#38bdf8',
  size: 40,
};

// Accent rotation for the feature stack cards (defined in ScrollStack.css)
const STACK_TINTS = ['stack-tint-mint', 'stack-tint-sky', 'stack-tint-violet'];

const FEATURES = [
  {
    icon: Zap,
    title: 'Real-time sync',
    description:
      'Play, pause and seek are mirrored to everyone in the room the moment they happen.',
  },
  {
    icon: MonitorPlay,
    title: 'Works on real players',
    description:
      'The extension drives the actual video player on the page. YouTube, Netflix and Prime Video today, more platforms coming.',
  },
  {
    icon: UserX,
    title: 'No accounts',
    description:
      'Pick a name, get a room code, start watching. No sign-up, no email, nothing to remember.',
  },
  {
    icon: Crown,
    title: 'Host controls',
    description: 'One person drives playback. Everyone else stays locked to the host, drift-free.',
  },
  {
    icon: MessageSquare,
    title: 'Built-in chat',
    description: 'React together without switching apps. Chat lives right next to the room.',
  },
  {
    icon: Users,
    title: 'Live presence',
    description: 'See who is in the room and whether they are in sync, connecting, or drifting.',
  },
  {
    icon: Coffee,
    title: 'BRB, the room waits',
    description:
      'Tap BRB and the video pauses for everyone until you are back - then a 3-2-1 and it picks up exactly where it stopped.',
  },
  {
    icon: Sparkles,
    title: 'An AI co-watcher',
    description:
      'Ask @ai anything mid-movie, or let it catch you up on what the chat said while you were away.',
  },
];

const STEPS = [
  {
    step: '01',
    title: 'Create a room',
    description: 'Pick a display name and get a shareable room code in one click.',
  },
  {
    step: '02',
    title: 'Share the code',
    description: 'Friends join from any browser with the code. No account needed.',
  },
  {
    step: '03',
    title: 'Press play',
    description: 'With the extension installed, playback stays in perfect sync for everyone.',
  },
];

export default function LandingContent() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bgReady, setBgReady] = useState(false);
  const isTouchDevice = useIsTouchDevice();

  /**
   * Whether this machine gets the WebGL scenes at all - the fluid background
   * and the globe, which are the only two things on this page pulling three.js.
   *
   * Both are decorative, both are driven by a pointer this device may not have,
   * and together they are ~536KB of JavaScript before either draws a frame. On
   * a phone that lands on a GPU an order of magnitude slower, running off a
   * battery. Touch devices get the static stand-ins below and never fetch it.
   *
   * Gating them is what actually keeps three.js out: next/dynamic alone only
   * moves code into its own chunk, and a component that always renders still
   * fetches that chunk on mount, on every device.
   *
   * The resolved variant matters here. The plain boolean reads false until its
   * effect runs, and false is "desktop, fetch the WebGL" - the download would
   * already be in flight on the very device this is meant to spare.
   */
  const isTouchResolved = useIsTouchDeviceResolved();
  const wantsWebGL = isTouchResolved === false;

  // The globe is the exception, and it gets loaded on every device. What made it
  // a first-load problem was riding in the entry bundle, not existing: unlike the
  // fluid background it is one bounded box several sections down, not the whole
  // viewport for the entire scroll. Waiting until it is nearly in view means its
  // chunk is the only thing in flight by then, and a phone pays for it only if
  // the reader actually scrolls that far.
  const globeSlotRef = useRef<HTMLDivElement>(null);
  const [globeReady, setGlobeReady] = useState(false);

  useEffect(() => {
    const slot = globeSlotRef.current;
    if (!slot) return;

    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setGlobeReady(true);
        io.disconnect();
      },
      // A screen of lead time, so the chunk is fetched and the scene built
      // before the section is actually looked at.
      { rootMargin: '400px 0px' }
    );
    io.observe(slot);
    return () => io.disconnect();
  }, []);

  /**
   * Set the moment a CTA is clicked, and what stands the fluid background down
   * for the rest of the navigation.
   *
   * Leaving it running is what made the click feel like a stall. A route change
   * has real main-thread work behind it - the destination's chunk is evaluated,
   * this whole page is unmounted, three WebGL scenes are torn down - and none of
   * it can paint while a full-viewport fluid simulation is also asking for every
   * frame. Pausing it hands that budget straight to the transition, and the page
   * being left behind loses nothing by holding still for its last few frames.
   */
  const [navigating, setNavigating] = useState(false);

  const onNavigate = useCallback((e: React.MouseEvent) => {
    // Ctrl/cmd/middle clicks open a new tab and leave this page mounted, so the
    // background has to keep running - there is no transition to make room for.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    setNavigating(true);
  }, []);

  // Backstop: if the navigation never happens - it was cancelled, or the route
  // failed - the page stays mounted and the background has to come back.
  useEffect(() => {
    if (!navigating) return;
    const t = window.setTimeout(() => setNavigating(false), 4000);
    return () => clearTimeout(t);
  }, [navigating]);

  // Hold the background effect back until the page has finished loading and the
  // main thread goes idle, so its chunk fetch and WebGL setup can't compete with
  // hydration or the entrance animations. The timeout is the backstop for tabs
  // that never go properly idle.
  useEffect(() => {
    if (!wantsWebGL) return;

    const hasIdle = typeof window.requestIdleCallback === 'function';
    let handle: number | undefined;

    const schedule = () => {
      handle = hasIdle
        ? window.requestIdleCallback(() => setBgReady(true), { timeout: 3000 })
        : window.setTimeout(() => setBgReady(true), 600);
    };

    if (document.readyState === 'complete') schedule();
    else window.addEventListener('load', schedule, { once: true });

    return () => {
      window.removeEventListener('load', schedule);
      if (handle === undefined) return;
      if (hasIdle) window.cancelIdleCallback(handle);
      else clearTimeout(handle);
    };
  }, [wantsWebGL]);

  useGSAP(
    (_context, contextSafe) => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

      // Mobile browsers fire `resize` every time the address bar collapses.
      // Left alone, each one triggers a full ScrollTrigger refresh mid-scroll,
      // which re-measures every trigger and visibly jumps the pinned sections.
      ScrollTrigger.config({ ignoreMobileResize: true });

      // Buttery site-wide scrolling. Lenis listens to wheel + touch on
      // window, lerps the document scroll position toward the target, and
      // tells us every tick via its `scroll` event. Forwarding that tick to
      // ScrollTrigger.update() is what keeps [data-reveal] and the
      // ScrollStack pinning working: without it they would still measure
      // against the browser's instant scrollY and visibly lag the page.
      //
      //   duration: 2.0   - tuning per the design call
      //   smoothWheel: true, wheelMultiplier: 1  - exactly one scroll-line
      //                 per notch of the wheel (no extra smoothing on top)
      const lenis = new Lenis({
        duration: 2.0,
        smoothWheel: true,
        wheelMultiplier: 1,
        touchMultiplier: 1.2,
      });
      const onLenisScroll = () => ScrollTrigger.update();
      lenis.on('scroll', onLenisScroll);

      // Lenis needs an rAF loop to make any progress - its `raf(time)` call
      // is what advances the lerp toward the target scrollY.
      //
      // It rides gsap.ticker instead of its own requestAnimationFrame, and
      // `prioritize` pins it to the head of the ticker list. That ordering is
      // the whole fix for the ScrollStack shimmer: the stack computes its pin
      // transforms from window.scrollY inside a ticker callback of its own, so
      // while Lenis sat on a separate rAF loop it was a coin flip each frame
      // whether the stack read this frame's scroll position or the previous
      // one. Every time it lost, the cards were positioned against a stale
      // scrollY while the browser painted the new one, and that per-frame
      // mismatch is what read as the cards vibrating. One loop, Lenis first,
      // means everything downstream sees the position the frame will paint.
      //
      // gsap.ticker measures in seconds; Lenis wants milliseconds.
      const lenisRaf = (time: number) => lenis.raf(time * 1000);
      gsap.ticker.add(lenisRaf, false, true);
      // After a stalled frame gsap normally rewrites its own clock to hide the
      // gap, which would hand Lenis a delta that does not match real elapsed
      // time and make it lerp a step the page never rendered. 0 turns it off.
      gsap.ticker.lagSmoothing(0);

      // Nav anchors: glide there via Lenis instead of the browser's instant
      // jump. -88 keeps the section clear of the fixed header (same offset
      // the real one had under ScrollSmoother). contextSafe so the listener
      // is reverted with the component; queries run once on mount.
      const onAnchorClick = contextSafe!((e: Event) => {
        e.preventDefault();
        const href = (e.currentTarget as HTMLAnchorElement).getAttribute('href')!;
        const target = document.querySelector<HTMLElement>(href);
        if (target) lenis.scrollTo(target, { offset: -88 });
      });
      containerRef.current
        ?.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')
        .forEach((a) => a.addEventListener('click', onAnchorClick));

      // Hero entrance
      gsap.from('[data-hero]', {
        y: 28,
        opacity: 0,
        duration: 0.8,
        ease: 'power3.out',
        stagger: 0.09,
        delay: 0.1,
      });

      // Looping sync demo: viewer drifts behind the host, then snaps back in sync
      const demo = gsap.timeline({ repeat: -1, repeatDelay: 0.8 });
      demo
        .set('[data-demo-badge="drift"]', { autoAlpha: 1 })
        .set('[data-demo-badge="synced"]', { autoAlpha: 0 })
        .fromTo(
          '[data-demo-fill="host"]',
          { scaleX: 0 },
          { scaleX: 1, duration: 6, ease: 'none' },
          0
        )
        .fromTo(
          '[data-demo-fill="viewer"]',
          { scaleX: 0 },
          { scaleX: 0.35, duration: 3, ease: 'none' },
          0
        )
        // resync moment
        .to('[data-demo-fill="viewer"]', { scaleX: 0.55, duration: 0.35, ease: 'power3.out' }, 3)
        .set('[data-demo-badge="drift"]', { autoAlpha: 0 }, 3.1)
        .fromTo(
          '[data-demo-badge="synced"]',
          { autoAlpha: 0, scale: 0.8 },
          { autoAlpha: 1, scale: 1, duration: 0.3, ease: 'back.out(2)' },
          3.1
        )
        .to('[data-demo-fill="viewer"]', { scaleX: 1, duration: 2.65, ease: 'none' }, 3.35);

      // Scroll reveals
      gsap.utils.toArray<HTMLElement>('[data-reveal]').forEach((el) => {
        gsap.from(el, {
          y: 32,
          opacity: 0,
          duration: 0.7,
          ease: 'power2.out',
          scrollTrigger: { trigger: el, start: 'top 85%' },
        });
      });

      gsap.utils.toArray<HTMLElement>('[data-reveal-group]').forEach((group) => {
        gsap.from(group.children, {
          y: 32,
          opacity: 0,
          duration: 0.6,
          ease: 'power2.out',
          stagger: 0.1,
          scrollTrigger: { trigger: group, start: 'top 85%' },
        });
      });

      // useGSAP runs this return on unmount. Without it the ticker callback
      // keeps firing forever, Lenis keeps holding wheel/touch events, and the
      // next visit to the page is a second Lenis instance layered on top of
      // the first - which manifests as "the page only scrolls halfway".
      return () => {
        gsap.ticker.remove(lenisRaf);
        gsap.ticker.lagSmoothing(500, 33); // gsap's own defaults
        lenis.off('scroll', onLenisScroll);
        lenis.destroy();
      };
    },
    { scope: containerRef }
  );

  return (
    <div
      ref={containerRef}
      className="relative min-h-screen bg-background text-foreground overflow-x-clip"
    >
      {/*
        Background colour effect layer: LiquidEther fluid simulation (React Bits).
        Fixed full-viewport, behind all content. pointer-events-none keeps the page
        clickable; LiquidEther listens on window, so mouse interaction still works.
      */}
      <div id="bg-effect" aria-hidden="true" className="fixed inset-0 z-0 pointer-events-none">
        {/* What the page shows before the simulation is ready, and the whole of
            the background on phones, which never load it. Three CSS radial
            gradients in the same colours the sim moves around, so the drop is a
            loss of motion rather than a visibly emptier page. */}
        {!bgReady && (
          <div
            className="absolute inset-0 opacity-60"
            style={{
              background:
                'radial-gradient(60% 55% at 18% 22%, rgba(110,231,183,.20), transparent 70%),' +
                'radial-gradient(55% 50% at 82% 30%, rgba(56,189,248,.17), transparent 70%),' +
                'radial-gradient(65% 60% at 50% 88%, rgba(167,139,250,.15), transparent 70%)',
            }}
          />
        )}
        {bgReady && (
          <LiquidEther
            colors={ETHER_COLORS}
            mouseForce={20}
            cursorSize={100}
            resolution={0.5}
            iterationsPoisson={16}
            autoDemo
            autoSpeed={0.5}
            autoIntensity={2.2}
            takeoverDuration={0.25}
            autoResumeDelay={3000}
            autoRampDuration={0.6}
            paused={navigating}
          />
        )}
      </div>

      {/* Nav - Lenis moves the real document scroll rather than translating
          a wrapper, so a fixed header stays pinned wherever it sits. */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-border/60 bg-background/70 backdrop-blur-md">
        <nav className="max-w-6xl mx-auto flex items-center justify-between px-6 py-3.5">
          <div className="flex items-center gap-2.5">
            <SyncLogo size={26} />
            <span className="text-base font-semibold tracking-tight">SyncFlix</span>
          </div>

          <div className="hidden md:flex items-center gap-6 text-sm text-muted-foreground">
            {NAV_LINKS.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                className="hover:text-foreground transition-colors duration-150"
              >
                {label}
              </a>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <SpecularButton {...SPECULAR_PRIMARY} size="sm" href="/start" onClick={onNavigate}>
              Open App
              <ArrowRight size={14} />
            </SpecularButton>

            {/* Below md the link row is hidden, so this is the only way to
                reach the sections. 44px box keeps it a comfortable tap target. */}
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              className="md:hidden inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-lg text-muted-foreground hover:text-foreground transition-colors duration-150"
            >
              {menuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </nav>

        {/* Kept mounted rather than conditionally rendered: useGSAP wires the
            anchor-scroll listeners once on mount via querySelectorAll, and
            links added to the DOM later would never get them. */}
        <div
          id="mobile-nav"
          className={`md:hidden overflow-hidden border-t border-border/60 transition-[max-height] duration-200 ease-out ${
            menuOpen ? 'max-h-80' : 'max-h-0 border-t-0'
          }`}
        >
          <div className="flex flex-col px-6 py-2">
            {NAV_LINKS.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                onClick={() => setMenuOpen(false)}
                className="py-3 text-sm text-muted-foreground hover:text-foreground transition-colors duration-150"
              >
                {label}
              </a>
            ))}
          </div>
        </div>
      </header>

      {/* Lenis listens on window - it doesn't need wrapper/content divs
          the way GSAP ScrollSmoother did. Sections below are the real
          scrollable content. */}
      <div className="relative z-10">
        {/* Spacer standing in for the fixed header's height */}
        <div aria-hidden className="h-16" />

        {/* Hero */}
        <section className="relative px-6 pt-24 pb-20 sm:pt-32 sm:pb-28">
          <div className="max-w-3xl mx-auto flex flex-col items-center text-center">
            {/* <div
              data-hero
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-border bg-card text-xs font-medium text-muted-foreground mb-8"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-primary pulse-dot" />
              Real-time watch parties, no account required
            </div> */}

            <h1
              data-hero
              className="text-4xl sm:text-6xl font-bold tracking-tight leading-[1.1] text-balance"
            >
              Watch together.
              <br />
              <span className="text-primary">Perfectly in sync.</span>
            </h1>

            <p
              data-hero
              className="mt-6 max-w-xl text-base sm:text-lg text-muted-foreground leading-relaxed text-balance"
            >
              SyncFlix keeps video playback locked together for everyone in the room. Every play,
              pause and seek is mirrored in real time. No streaming, just sync.
            </p>

            <div
              data-hero
              className="mt-10 flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto"
            >
              <SpecularButton
                {...SPECULAR_PRIMARY}
                size="md"
                href="/start"
                onClick={onNavigate}
                className="w-full sm:w-auto"
              >
                <Plus size={16} />
                Create a room
              </SpecularButton>
              <SpecularButton
                {...SPECULAR_SECONDARY}
                size="md"
                href="/join-room"
                onClick={onNavigate}
                className="w-full sm:w-auto"
              >
                <Hash size={16} />
                Join with a code
              </SpecularButton>
            </div>

            {/* <p data-hero className="mt-6 text-xs text-muted-foreground">
              Free · No sign-up · Works with YouTube, Netflix &amp; Prime Video via the browser
              extension
            </p> */}

            {/* Sync demo */}
            <div data-hero className="card w-full max-w-xl mt-16 p-5 sm:p-6 text-left">
              <div className="flex items-center justify-between mb-5">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Room · <span className="font-mono-data text-foreground">4F2K9A</span>
                </span>
                <span className="relative inline-flex">
                  <span
                    data-demo-badge="drift"
                    className="badge-warning border-[var(--status-warning)]/20"
                  >
                    Drifting
                  </span>
                  <span
                    data-demo-badge="synced"
                    className="badge-synced border-[var(--status-synced)]/20 absolute right-0 opacity-0"
                  >
                    Synced
                  </span>
                </span>
              </div>

              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-medium text-foreground">Alex</span>
                    <span className="badge-host border-[var(--status-host)]/20">Host</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                    <div
                      data-demo-fill="host"
                      className="h-full w-full rounded-full bg-primary origin-left"
                      style={{ transform: 'scaleX(0)' }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-medium text-foreground">Sam</span>
                    <span className="badge-viewer border-[var(--status-viewer)]/20">Viewer</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                    <div
                      data-demo-fill="viewer"
                      className="h-full w-full rounded-full bg-accent origin-left"
                      style={{ transform: 'scaleX(0)' }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="px-6 py-20 sm:py-28 border-t border-border/60">
          <div className="max-w-6xl mx-auto">
            <div data-reveal className="max-w-xl mb-14">
              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight">
                Everything a watch party needs.
                <span className="text-muted-foreground"> Nothing it doesn&apos;t.</span>
              </h2>
              <Link
                href="/features"
                className="mt-4 inline-flex items-center gap-1.5 py-2 text-sm font-medium text-primary hover:underline underline-offset-4"
              >
                See every feature in detail
                <ArrowRight size={14} />
              </Link>
            </div>

            <ScrollStack
              useWindowScroll
              itemDistance={80}
              itemStackDistance={24}
              stackPosition="18%"
              scaleEndPosition="8%"
              blurAmount={1}
              className="max-w-4xl mx-auto"
            >
              {FEATURES.map((feature, i) => (
                <ScrollStackItem
                  key={feature.title}
                  itemClassName={STACK_TINTS[i % STACK_TINTS.length]}
                >
                  <div className="flex h-full flex-col justify-between">
                    <div className="flex items-start justify-between">
                      <div className="w-12 h-12 rounded-2xl bg-[var(--stack-tint-soft)] flex items-center justify-center">
                        <feature.icon size={22} className="text-[var(--stack-tint)]" />
                      </div>
                      <span className="font-mono-data text-sm font-semibold text-[var(--stack-tint)]">
                        {String(i + 1).padStart(2, '0')} /{' '}
                        {String(FEATURES.length).padStart(2, '0')}
                      </span>
                    </div>
                    <div>
                      <h3 className="text-2xl sm:text-3xl font-bold tracking-tight mb-3">
                        {feature.title}
                      </h3>
                      <p className="text-sm sm:text-base text-muted-foreground leading-relaxed max-w-md">
                        {feature.description}
                      </p>
                    </div>
                  </div>
                </ScrollStackItem>
              ))}
            </ScrollStack>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="px-6 py-20 sm:py-28 border-t border-border/60">
          <div className="max-w-6xl mx-auto">
            <div data-reveal className="max-w-xl mb-14">
              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight">
                In sync in under a minute.
              </h2>
            </div>

            <div data-reveal-group className="grid sm:grid-cols-3 gap-4">
              {STEPS.map((item) => (
                <div key={item.step} className="card p-6">
                  <span className="font-mono-data text-xs font-semibold text-primary">
                    {item.step}
                  </span>
                  <h3 className="text-base font-semibold mt-3 mb-1.5">{item.title}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">
                    {item.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Globe */}
        <section className="px-6 py-20 sm:py-28 border-t border-border/60">
          <div className="max-w-6xl mx-auto grid lg:grid-cols-2 gap-12 items-center">
            <div data-reveal>
              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight mb-4">
                Sync YouTube, Netflix &amp; Prime Video from{' '}
                <span className="text-primary">anywhere in the world.</span>
              </h2>
              <p className="text-sm sm:text-base text-muted-foreground leading-relaxed max-w-md">
                Different cities, different time zones, same frame. Rooms run on realtime channels,
                so a pause in Mumbai lands in New York at the same moment. Go on, give it a spin.
              </p>
              <ul className="mt-6 flex flex-wrap gap-2">
                {PLATFORM_LINKS.map(({ href, label }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-border bg-card px-4 text-sm text-foreground hover:border-primary/60 transition-colors duration-150"
                    >
                      Watch {label} together
                      <ArrowRight size={13} className="text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            <div
              ref={globeSlotRef}
              data-reveal
              className="h-[320px] sm:h-[440px] cursor-grab active:cursor-grabbing"
            >
              {globeReady ? (
                <Globe
                  dots={GLOBE_DOTS}
                  markerConfig={GLOBE_MARKERS}
                  oceanColor="#111118"
                  showOutline={false}
                  showGrid={false}
                  speed={2}
                />
              ) : (
                /* Placeholder held until the real globe's chunk arrives. Same
                   size, same cities, same colours, so the swap reads as the
                   scene waking up rather than the layout changing. */
                <div className="h-full w-full flex items-center justify-center">
                  <div
                    aria-hidden="true"
                    className="relative w-[240px] h-[240px] rounded-full border border-border"
                    style={{
                      background:
                        'radial-gradient(circle at 34% 28%, rgba(110,231,183,.20), transparent 58%),' +
                        'radial-gradient(circle at 70% 66%, rgba(56,189,248,.18), transparent 58%),' +
                        'var(--card)',
                    }}
                  >
                    {/* Latitude bands, to read as a globe rather than a disc. */}
                    <div className="absolute inset-0 rounded-full overflow-hidden opacity-40">
                      {[28, 50, 72].map((top) => (
                        <div
                          key={`lat-${top}`}
                          className="absolute left-0 right-0 border-t border-border"
                          style={{ top: `${top}%` }}
                        />
                      ))}
                    </div>
                    {/* The same cities the WebGL globe marks. */}
                    {[
                      { top: '30%', left: '26%' },
                      { top: '24%', left: '48%' },
                      { top: '52%', left: '66%' },
                      { top: '40%', left: '80%' },
                      { top: '74%', left: '72%' },
                      { top: '68%', left: '32%' },
                    ].map((at, i) => (
                      <span
                        key={`marker-${i}`}
                        className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary"
                        style={{ ...at, boxShadow: '0 0 10px 2px rgba(110,231,183,.5)' }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Extension */}
        <section id="extension" className="px-6 py-20 sm:py-28 border-t border-border/60">
          <div data-reveal className="max-w-3xl mx-auto card p-8 sm:p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[var(--status-synced-bg)] flex items-center justify-center mx-auto mb-6">
              <Puzzle size={22} className="text-primary" />
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight mb-3">
              The SyncFlix extension does the heavy lifting.
            </h2>
            <p className="text-sm sm:text-base text-muted-foreground leading-relaxed max-w-lg mx-auto mb-8">
              It bridges your room to the video player on the page, so playback follows the host
              automatically. Install it once, and every room just works.
            </p>
            {/* Phones and tablets get the pitch but not the button: the download
                is a Chrome unpacked bundle installed from chrome://extensions,
                which no mobile browser can reach. */}
            {isTouchDevice ? (
              <p className="text-sm text-muted-foreground">
                Open this page on a computer to download the extension. Rooms still work here - you
                can join, chat and follow along on your phone or tablet.
              </p>
            ) : (
              <>
                <SpecularButton
                  {...SPECULAR_PRIMARY}
                  size="md"
                  href="/downloads/syncflix-extension.zip"
                  download
                >
                  <Download size={16} />
                  Download extension
                </SpecularButton>
                <p className="mt-4 text-xs text-muted-foreground">
                  Load it unpacked via <code className="font-mono-data">chrome://extensions</code>.
                  Instructions are included in the room page.
                </p>
              </>
            )}
          </div>
        </section>

        {/* Questions. The same five are published as FAQPage data by app/page.tsx,
            and structured data has to match what the page visibly says. */}
        <section id="faq" className="px-6 py-20 sm:py-28 border-t border-border/60">
          <div className="max-w-3xl mx-auto">
            <div data-reveal className="mb-10">
              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight">
                Questions, answered.
              </h2>
            </div>
            <div data-reveal className="divide-y divide-border/60 border-y border-border/60">
              {HOME_FAQS.map((faq) => (
                <div key={faq.q} className="py-5">
                  <h3 className="text-base sm:text-lg font-semibold">{faq.q}</h3>
                  <p className="mt-2 text-sm sm:text-base text-secondary-foreground leading-relaxed">
                    {faq.a}
                  </p>
                </div>
              ))}
            </div>
            <div data-reveal className="mt-6 flex flex-wrap gap-x-6 gap-y-1 text-sm font-medium">
              <Link
                href="/faq"
                className="inline-flex items-center gap-1.5 py-2 text-primary hover:underline underline-offset-4"
              >
                All questions
                <ArrowRight size={14} />
              </Link>
              <Link
                href="/how-it-works"
                className="inline-flex items-center gap-1.5 py-2 text-primary hover:underline underline-offset-4"
              >
                How SyncFlix works
                <ArrowRight size={14} />
              </Link>
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="px-6 py-20 sm:py-28 border-t border-border/60">
          <div data-reveal className="max-w-3xl mx-auto text-center">
            <h2 className="text-3xl sm:text-4xl font-bold tracking-tight mb-6">
              Ready to press play together?
            </h2>
            <SpecularButton
              {...SPECULAR_PRIMARY}
              size="lg"
              href="/start"
              onClick={onNavigate}
              autoAnimate
            >
              Get started
              <ArrowRight size={16} />
            </SpecularButton>
          </div>
        </section>

        {/* Footer - shared with every content page, and what links this page
            to all of them. */}
        <SiteFooter />
      </div>
    </div>
  );
}
