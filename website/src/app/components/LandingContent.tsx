'use client';

import React, { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { getImageProps } from 'next/image';
import { Plus, Menu, X, ArrowRight, Download } from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import Lenis from 'lenis';
import Link from 'next/link';
import SyncLogo from '@/components/ui/SyncLogo';
import SiteFooter from '@/components/marketing/SiteFooter';
import { HOME_FAQS } from '@/content/nav';
import { useIsTouchDevice, useIsTouchDeviceResolved, useMediaQuery } from '@/hooks/useMediaQuery';

gsap.registerPlugin(useGSAP, ScrollTrigger);

// The dither veil is the only WebGL left on this page (ogl, not three). It sits
// below the fold in a fixed-height box, so it is split into its own chunk and
// only fetched once that box is close to the viewport.
const DitherVeil = dynamic(() => import('@/components/DitherVeil/DitherVeil'), { ssr: false });

/**
 * The hero planet. A slow orbital shot of the night side: city lights, blue
 * rim, stars. ~14MB, so it only plays on a desktop-class pointer with a wide
 * viewport and motion allowed; every other visitor gets the still frame below,
 * which is also what shows while the video buffers.
 */
const EARTH_VIDEO =
  'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260613_180732_a54afbf6-b30d-470e-861f-669871f09f67.mp4';

// Frames taken from that same clip, so the still and the video line up.
const EARTH_STILL = '/images/landing/earth-still.jpg'; // 1920x1085
const EARTH_STILL_PORTRAIT = '/images/landing/earth-still-portrait.jpg'; // 900x1600

// The veil's picture: a frame that looks like it came out of a film, so the
// dither reads as "a shared screen" and the reveal as "your own stream".
// Ryan Spencer on Unsplash (Unsplash License): unsplash.com/photos/Um9AkOiIDcU
// Served from our own origin, which the veil's WebGL texture needs.
const FILM_STILL = '/images/landing/film-still-tropics.jpg';

// Shared by the desktop link row and the mobile disclosure panel.
const NAV_LINKS = [
  { href: '#features', label: 'Features' },
  { href: '#how-it-works', label: 'How it works' },
  { href: '#extension', label: 'Extension' },
  { href: '/guides', label: 'Guides' },
  { href: '/faq', label: 'FAQ' },
];

const PLATFORM_LINKS = [
  { href: '/watch-together/netflix', label: 'Netflix', note: 'Watch Netflix together' },
  { href: '/watch-together/youtube', label: 'YouTube', note: 'Also plays on phones' },
  { href: '/watch-together/prime-video', label: 'Prime Video', note: 'Watch Prime together' },
  { href: '/features/local-file-streaming', label: 'Your own files', note: 'Stream a local video' },
];

// One room, four cities. The signature of the hero: four different local
// clocks, one shared frame.
const CITIES = [
  { name: 'Mumbai', tz: 'Asia/Kolkata' },
  { name: 'London', tz: 'Europe/London' },
  { name: 'New York', tz: 'America/New_York' },
  { name: 'Sydney', tz: 'Australia/Sydney' },
];

const FEATURES = [
  {
    title: 'No accounts',
    description:
      'Pick a name, get a 6-character room code, start watching. No email, nothing to remember.',
  },
  {
    title: 'Host controls',
    description: 'One person drives playback. Everyone else stays locked to the host.',
  },
  {
    title: 'Chat and video calls',
    description: 'React together without switching apps. The conversation lives next to the room.',
  },
  {
    title: 'Live presence',
    description: 'See who is here and whether they are in sync, connecting or drifting.',
  },
  {
    title: 'BRB, the room waits',
    description:
      'Tap BRB and the video pauses for everyone until you are back, then a 3-2-1 and it picks up where it stopped.',
  },
  {
    title: 'An AI co-watcher',
    description:
      'Ask @ai anything mid-movie, or have it catch you up on what the chat said while you were away.',
  },
];

const STEPS = [
  {
    title: 'Create a room',
    description: 'Pick a display name and get a shareable room code in one click.',
  },
  {
    title: 'Send the code',
    description: 'Friends join from any browser, in any country. No account needed.',
  },
  {
    title: 'Press play',
    description: 'With the extension installed, playback stays in sync for everyone.',
  },
];

// One solid primary, one quiet secondary. Kept local rather than touching the
// app-wide .btn-primary, which the room UI also uses.
const BTN_BASE =
  'inline-flex items-center justify-center gap-2 h-12 px-6 rounded-[10px] text-[15px] font-semibold whitespace-nowrap ' +
  'transition-[transform,background-color] duration-150 ease-out active:scale-[0.97] ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-primary';
const BTN_PRIMARY = `${BTN_BASE} bg-primary text-primary-foreground hover:bg-[#8ef0c8]`;
const BTN_QUIET = `${BTN_BASE} bg-white/[0.06] text-foreground ring-1 ring-inset ring-white/[0.14] hover:bg-white/10`;
const TEXT_LINK =
  'inline-flex items-center gap-1.5 pt-1.5 pb-1 text-sm font-medium text-foreground border-b border-white/[0.14] ' +
  'transition-colors duration-150 hover:text-primary hover:border-primary';
const EYEBROW = 'text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground';
// TeX Gyre Termes has 400 and 700 only. 400 keeps the newspaper-serif contrast;
// 700 turns it into a tabloid. Hierarchy comes from size, italics and colour.
const DISPLAY = 'font-display font-normal';
const SECTION_TITLE = `${DISPLAY} mt-3.5 text-[34px] sm:text-[44px] lg:text-[52px] leading-[1.04] tracking-[-0.015em] text-balance`;

const pad = (n: number) => String(n).padStart(2, '0');
const formatFrame = (s: number) =>
  `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;

/**
 * Real local times for the four cities, and a frame counter every one of them
 * shares. Renders placeholders on the server and first paint (the server's
 * clock is not the visitor's), then fills in after hydration.
 */
function RoomClocks() {
  const [now, setNow] = useState<Date | null>(null);
  const [frame, setFrame] = useState(1 * 3600 + 12 * 60 + 8);

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setNow(new Date());
    const id = window.setInterval(() => {
      setNow(new Date());
      if (!reduce) setFrame((f) => f + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <div
      role="group"
      aria-label="One room, four cities, the same frame"
      className="grid grid-cols-2 md:grid-cols-[minmax(200px,1.3fr)_repeat(4,minmax(0,1fr))] gap-x-6 gap-y-5 items-end border-t border-white/[0.14] pt-5 pb-8"
    >
      <div className="col-span-2 md:col-span-1">
        <div className="text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
          Room <span className="font-mono-data">4F2K9A</span> · everyone at
        </div>
        <div className="mt-1.5 font-mono-data text-[24px] font-medium tracking-[-0.03em] text-primary">
          {formatFrame(frame)}
          <span className="ml-2 text-[13px] tracking-normal text-muted-foreground">same frame</span>
        </div>
      </div>
      {CITIES.map((city) => {
        const time = now
          ? new Intl.DateTimeFormat('en-GB', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
              timeZone: city.tz,
            }).format(now)
          : '--:--';
        const day = now
          ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: city.tz }).format(now)
          : '';
        return (
          <div key={city.tz}>
            <div className="flex items-center gap-2 text-[13px] text-secondary-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-primary shadow-[0_0_0_3px_rgba(110,231,183,0.15)]" />
              {city.name}
            </div>
            <div className="mt-1.5 font-mono-data text-[14px] text-foreground">
              {time}
              <span className="ml-1.5 text-xs text-[#6b6b80]">{day}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function LandingContent() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const isTouchDevice = useIsTouchDevice();

  /**
   * Whether this visitor gets the moving Earth or the still frame.
   *
   * The resolved touch test is what keeps the 14MB clip off phones: the plain
   * boolean reads false ("desktop") on the first render, which would start the
   * download on the very device this is meant to spare. Narrow desktop windows
   * and reduced-motion users also get the still.
   */
  const isTouchResolved = useIsTouchDeviceResolved();
  const isWide = useMediaQuery('(min-width: 768px)');
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const wantsVideo = isTouchResolved === false && isWide && !prefersReducedMotion;
  const [videoPlaying, setVideoPlaying] = useState(false);

  // Art-directed still: a portrait crop for phones, the full frame otherwise.
  const common = { alt: '', fill: true, sizes: '100vw', priority: true, quality: 85 } as const;
  const {
    props: { srcSet: portraitSrcSet },
  } = getImageProps({ ...common, src: EARTH_STILL_PORTRAIT });
  const { props: stillProps } = getImageProps({ ...common, src: EARTH_STILL });

  // The veil loads when its section is a screen away, same as the old globe.
  const veilSlotRef = useRef<HTMLDivElement>(null);
  const [veilReady, setVeilReady] = useState(false);

  useEffect(() => {
    const slot = veilSlotRef.current;
    if (!slot) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setVeilReady(true);
        io.disconnect();
      },
      { rootMargin: '400px 0px' }
    );
    io.observe(slot);
    return () => io.disconnect();
  }, []);

  // The header only takes a surface once it has left the planet.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useGSAP(
    (_context, contextSafe) => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

      // Mobile browsers fire `resize` every time the address bar collapses.
      // Left alone, each one triggers a full ScrollTrigger refresh mid-scroll.
      ScrollTrigger.config({ ignoreMobileResize: true });

      // Site-wide smooth scrolling. Lenis moves the real document scroll and
      // ticks ScrollTrigger on every frame so the reveals measure against it.
      const lenis = new Lenis({
        duration: 2.0,
        smoothWheel: true,
        wheelMultiplier: 1,
        touchMultiplier: 1.2,
      });
      const onLenisScroll = () => ScrollTrigger.update();
      lenis.on('scroll', onLenisScroll);

      // One loop, Lenis first, so everything downstream reads the scroll
      // position the frame will paint. gsap.ticker is in seconds; Lenis wants ms.
      const lenisRaf = (time: number) => lenis.raf(time * 1000);
      gsap.ticker.add(lenisRaf, false, true);
      gsap.ticker.lagSmoothing(0);

      // Nav anchors glide there via Lenis instead of jumping. -88 keeps the
      // section clear of the fixed header.
      const onAnchorClick = contextSafe!((e: Event) => {
        e.preventDefault();
        const href = (e.currentTarget as HTMLAnchorElement).getAttribute('href')!;
        const target = document.querySelector<HTMLElement>(href);
        if (target) lenis.scrollTo(target, { offset: -88 });
      });
      containerRef.current
        ?.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')
        .forEach((a) => a.addEventListener('click', onAnchorClick));

      // Hero entrance: short, ease-out, small travel.
      gsap.from('[data-hero]', {
        y: 14,
        opacity: 0,
        duration: 0.7,
        ease: 'power3.out',
        stagger: 0.08,
        delay: 0.1,
      });

      // Looping sync demo: the viewer drifts behind the host, then snaps back.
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
        .to('[data-demo-fill="viewer"]', { scaleX: 0.55, duration: 0.35, ease: 'power3.out' }, 3)
        .set('[data-demo-badge="drift"]', { autoAlpha: 0 }, 3.1)
        .fromTo(
          '[data-demo-badge="synced"]',
          { autoAlpha: 0, scale: 0.95 },
          { autoAlpha: 1, scale: 1, duration: 0.2, ease: 'power3.out' },
          3.1
        )
        .to('[data-demo-fill="viewer"]', { scaleX: 1, duration: 2.65, ease: 'none' }, 3.35);

      // Scroll reveals.
      gsap.utils.toArray<HTMLElement>('[data-reveal]').forEach((el) => {
        gsap.from(el, {
          y: 16,
          opacity: 0,
          duration: 0.6,
          ease: 'power3.out',
          scrollTrigger: { trigger: el, start: 'top 88%' },
        });
      });

      gsap.utils.toArray<HTMLElement>('[data-reveal-group]').forEach((group) => {
        gsap.from(group.children, {
          y: 16,
          opacity: 0,
          duration: 0.6,
          ease: 'power3.out',
          stagger: 0.06,
          scrollTrigger: { trigger: group, start: 'top 88%' },
        });
      });

      // Without this the ticker callback and Lenis outlive the page, and the
      // next visit stacks a second Lenis on top of the first.
      return () => {
        gsap.ticker.remove(lenisRaf);
        gsap.ticker.lagSmoothing(500, 33);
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
      {/* Nav. Transparent over the planet, a blurred surface once scrolled. */}
      <header
        className={`fixed inset-x-0 top-0 z-50 transition-[background-color,box-shadow] duration-200 ease-out ${
          scrolled || menuOpen
            ? 'bg-background/80 backdrop-blur-md shadow-[0_1px_0_rgba(255,255,255,0.08)]'
            : 'bg-transparent'
        }`}
      >
        <nav className="max-w-[1160px] mx-auto flex h-16 items-center justify-between gap-6 px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <SyncLogo size={24} />
            <span className="text-base font-semibold tracking-[-0.01em]">SyncFlix</span>
          </Link>

          <div className="hidden md:flex items-center gap-7 text-sm text-secondary-foreground">
            {NAV_LINKS.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                className="py-2 hover:text-foreground transition-colors duration-150"
              >
                {label}
              </a>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <Link href="/start" className={`${BTN_PRIMARY} h-10 px-4 text-sm`}>
              Open app
            </Link>

            {/* Below md the link row is hidden, so this is the only way to
                reach the sections. 44px box keeps it a comfortable tap target. */}
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              className="md:hidden inline-flex items-center justify-center w-11 h-11 -mr-2 rounded-lg text-secondary-foreground hover:text-foreground transition-colors duration-150"
            >
              {menuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </nav>

        {/* Kept mounted: useGSAP wires the anchor-scroll listeners once on
            mount, and links added later would never get them. */}
        <div
          id="mobile-nav"
          className={`md:hidden overflow-hidden transition-[max-height] duration-200 ease-out ${
            menuOpen ? 'max-h-80 border-t border-white/[0.08]' : 'max-h-0'
          }`}
        >
          <div className="flex flex-col px-6 py-2">
            {NAV_LINKS.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                onClick={() => setMenuOpen(false)}
                className="py-3 text-sm text-secondary-foreground hover:text-foreground transition-colors duration-150"
              >
                {label}
              </a>
            ))}
          </div>
        </div>
      </header>

      {/* ============ Hero: the Earth ============ */}
      <section
        aria-labelledby="hero-title"
        className="relative isolate flex min-h-[100svh] flex-col justify-between overflow-hidden"
        style={{
          // If neither the still nor the video arrives: a dark planet rim.
          background:
            'radial-gradient(120% 70% at 60% 105%, #0c2340 0%, #07111f 38%, var(--background) 70%)',
        }}
      >
        <picture>
          <source media="(max-width: 767px)" srcSet={portraitSrcSet} />
          {/* eslint-disable-next-line jsx-a11y/alt-text -- decorative, alt="" is in stillProps */}
          <img
            {...stillProps}
            className="absolute inset-0 -z-20 h-full w-full object-cover object-[50%_70%] md:object-center"
          />
        </picture>

        {wantsVideo && (
          <video
            aria-hidden="true"
            tabIndex={-1}
            src={EARTH_VIDEO}
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            onPlaying={() => setVideoPlaying(true)}
            className={`absolute inset-0 -z-20 h-full w-full object-cover transition-opacity duration-700 ease-out ${
              videoPlaying ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {/* Lifts the copy off the stars, keeps the planet bright, and fades its
            lower edge into the page so the next section has no seam. */}
        <div
          aria-hidden="true"
          className="absolute inset-0 -z-10"
          style={{
            background:
              'linear-gradient(to bottom, rgba(10,10,15,.55) 0%, rgba(10,10,15,.10) 45%, rgba(10,10,15,.20) 70%, var(--background) 100%),' +
              'linear-gradient(to right, rgba(10,10,15,.55) 0%, transparent 65%)',
          }}
        />

        <div className="w-full max-w-[1160px] mx-auto px-6 pt-32 sm:pt-[22vh]">
          <h1
            id="hero-title"
            data-hero
            className={`${DISPLAY} max-w-[13ch] text-[46px] sm:text-[70px] lg:text-[92px] leading-[0.94] tracking-[-0.02em] text-balance`}
          >
            Watch together from <em className="italic font-normal">any corner</em> of the world.
          </h1>
          <p
            data-hero
            className="mt-6 max-w-[34rem] text-base sm:text-lg leading-[1.55] text-secondary-foreground text-pretty"
          >
            SyncFlix keeps play, pause and seek locked for everyone in the room, whether they are
            across the hall or across an ocean. No accounts. Nothing streamed. Just the timing.
          </p>
          <div data-hero className="mt-9 flex flex-col sm:flex-row gap-3">
            <Link href="/start" className={BTN_PRIMARY}>
              <Plus size={16} strokeWidth={2.4} />
              Create a room
            </Link>
            <Link href="/join-room" className={BTN_QUIET}>
              Join with a code
            </Link>
          </div>
        </div>

        <div data-hero className="w-full max-w-[1160px] mx-auto px-6 mt-16">
          <RoomClocks />
        </div>
      </section>

      {/* ============ Proof: drift, then sync ============ */}
      <section aria-labelledby="proof-title" className="px-6 py-24 sm:py-[120px]">
        <div className="max-w-[1160px] mx-auto grid lg:grid-cols-[1fr_1.05fr] gap-12 lg:gap-[72px] items-center">
          <div data-reveal>
            <div className={EYEBROW}>Realtime, not &ldquo;close enough&rdquo;</div>
            <h2 id="proof-title" className={SECTION_TITLE}>
              A pause in Mumbai lands in Toronto at the same moment.
            </h2>
            <p className="mt-5 max-w-[30rem] text-base leading-relaxed text-secondary-foreground text-pretty">
              Rooms run on realtime channels. When someone drifts behind, a buffer, a slow
              connection, a tab in the background, SyncFlix pulls them back to the host&apos;s
              position. You see who is in sync and who is catching up.
            </p>
          </div>

          <div
            data-reveal
            className="rounded-2xl bg-card p-6 shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_30px_60px_-30px_rgba(0,0,0,0.8)]"
          >
            <div className="flex items-center justify-between mb-6">
              <span className="text-xs tracking-[0.04em] text-muted-foreground">
                ROOM · <span className="font-mono-data text-foreground">4F2K9A</span>
              </span>
              <span className="relative inline-flex">
                <span data-demo-badge="drift" className="badge-warning border-transparent">
                  Drifting
                </span>
                <span
                  data-demo-badge="synced"
                  className="badge-synced border-transparent absolute right-0 opacity-0"
                >
                  Synced
                </span>
              </span>
            </div>

            <div className="space-y-5">
              <div>
                <div className="flex items-baseline justify-between mb-2 text-[13px]">
                  <span className="font-medium text-foreground">
                    Aarav<span className="ml-1.5 font-normal text-[#6b6b80]">Host · Mumbai</span>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                  <div
                    data-demo-fill="host"
                    className="h-full w-full rounded-full bg-primary origin-left"
                    style={{ transform: 'scaleX(0)' }}
                  />
                </div>
              </div>

              <div>
                <div className="flex items-baseline justify-between mb-2 text-[13px]">
                  <span className="font-medium text-foreground">
                    Sam<span className="ml-1.5 font-normal text-[#6b6b80]">Viewer · Toronto</span>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                  <div
                    data-demo-fill="viewer"
                    className="h-full w-full rounded-full bg-secondary-foreground origin-left"
                    style={{ transform: 'scaleX(0)' }}
                  />
                </div>
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-white/[0.08] flex justify-between text-xs text-[#6b6b80]">
              <span>2 in room</span>
              <span>Different countries, one timeline</span>
            </div>
          </div>
        </div>
      </section>

      {/* ============ The veil: a shared screen vs your own stream ============
          The dithered frame is what screen sharing turns a film into; the
          full-colour window under the cursor is what SyncFlix viewers get,
          because each of them plays the title themselves. */}
      <section aria-labelledby="veil-title" className="px-6 pb-24 sm:pb-28">
        <div className="max-w-[1160px] mx-auto">
          <div
            data-reveal
            className="flex flex-col md:flex-row md:items-end md:justify-between gap-5 mb-8"
          >
            <div>
              <div className={EYEBROW}>Picture quality</div>
              <h2 id="veil-title" className={`${SECTION_TITLE} max-w-[17ch]`}>
                Screen sharing turns a film into a slideshow.
              </h2>
            </div>
            <p className="max-w-[24rem] text-[15px] leading-relaxed text-secondary-foreground text-pretty">
              SyncFlix never sends the picture. Everyone plays the title from their own account, at
              full quality, and only the timing travels.{' '}
              <span className="text-muted-foreground">
                {isTouchDevice ? 'Tap the frame to see it.' : 'Move across the frame to see it.'}
              </span>
            </p>
          </div>

          <figure data-reveal>
            <div
              ref={veilSlotRef}
              className="relative h-[300px] sm:h-[440px] lg:h-[560px] overflow-hidden rounded-2xl bg-background shadow-[0_0_0_1px_rgba(255,255,255,0.08)]"
            >
              {veilReady ? (
                <DitherVeil
                  src={FILM_STILL}
                  fit="cover"
                  pattern="floyd"
                  pixelSize={2}
                  inkColor="#0a0a0f"
                  paperColor="#e8e8f0"
                  contrast={1.2}
                  brightness={0.02}
                  revealRadius={190}
                  softness={0.55}
                  linger={1.2}
                  rim={0.2}
                  rimColor="#6ee7b7"
                  wander={isTouchDevice}
                  clickBurst
                />
              ) : (
                <div aria-hidden="true" className="absolute inset-0 bg-background" />
              )}
            </div>
            <figcaption className="mt-3 flex flex-wrap justify-between gap-x-6 gap-y-1 text-xs text-[#6b6b80]">
              <span>
                <span className="text-muted-foreground">Dithered:</span> a shared screen.{' '}
                <span className="text-muted-foreground">In colour:</span> your own stream, in sync.
              </span>
              <a
                href="https://unsplash.com/photos/Um9AkOiIDcU"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-muted-foreground transition-colors duration-150"
              >
                Photo: Ryan Spencer / Unsplash
              </a>
            </figcaption>
          </figure>
        </div>
      </section>

      {/* ============ Features: one lead, the rest as a list ============ */}
      <section id="features" aria-labelledby="features-title" className="px-6 py-24">
        <div className="max-w-[1160px] mx-auto grid lg:grid-cols-[320px_1fr] gap-10 lg:gap-[72px]">
          <div data-reveal className="lg:sticky lg:top-[104px] self-start">
            <div className={EYEBROW}>In every room</div>
            <h2 id="features-title" className={SECTION_TITLE}>
              Built for the movie, not the meeting.
            </h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
              Everything here exists so a group in different places can watch one thing at one pace.
            </p>
            <Link href="/features" className={`${TEXT_LINK} mt-5`}>
              Every feature in detail
              <ArrowRight size={14} />
            </Link>
          </div>

          <div>
            <div data-reveal className="pb-10 border-b border-white/[0.08]">
              <h3
                className={`${DISPLAY} text-[30px] sm:text-[40px] leading-[1.08] tracking-[-0.015em] text-balance`}
              >
                Play, pause and seek, mirrored the moment they happen.
              </h3>
              <p className="mt-3 max-w-[36rem] text-[17px] leading-relaxed text-secondary-foreground">
                The extension drives the real video player on the page: YouTube, Netflix and Prime
                Video today. Everyone watches from their own account; only the timing travels.
              </p>
            </div>
            <div data-reveal-group className="grid sm:grid-cols-2 gap-x-12">
              {FEATURES.map((feature) => (
                <div key={feature.title} className="py-7 border-b border-white/[0.08]">
                  <h3 className="text-base font-semibold tracking-[-0.01em]">{feature.title}</h3>
                  <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted-foreground">
                    {feature.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ============ How it works: one line, three beats ============ */}
      <section
        id="how-it-works"
        aria-labelledby="steps-title"
        className="px-6 py-[88px]"
        style={{
          background:
            'linear-gradient(to bottom, transparent, rgba(255,255,255,.018) 30%, rgba(255,255,255,.018) 70%, transparent)',
        }}
      >
        <div className="max-w-[1160px] mx-auto">
          <div data-reveal>
            <div className={EYEBROW}>How it works</div>
            <h2 id="steps-title" className={SECTION_TITLE}>
              Under a minute from link to play.
            </h2>
          </div>
          <ol data-reveal-group className="mt-12 grid md:grid-cols-3 gap-8">
            {STEPS.map((step, i) => (
              <li
                key={step.title}
                className={`pt-5 border-t ${i === 0 ? 'border-primary' : 'border-white/[0.14]'}`}
              >
                <span className="font-mono-data text-xs text-[#6b6b80]">{pad(i + 1)}</span>
                <h3 className="mt-3 text-lg font-semibold tracking-[-0.015em]">{step.title}</h3>
                <p className="mt-1.5 max-w-[22rem] text-[15px] leading-relaxed text-muted-foreground">
                  {step.description}
                </p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ============ Platforms + extension ============ */}
      <section
        id="extension"
        aria-labelledby="platforms-title"
        className="px-6 pt-24 sm:pt-28 pb-24"
      >
        <div className="max-w-[1160px] mx-auto grid lg:grid-cols-[1.1fr_1fr] gap-12 lg:gap-[72px] items-start">
          <div data-reveal>
            <div className={EYEBROW}>Works with</div>
            <h2 id="platforms-title" className={SECTION_TITLE}>
              The players you already pay for.
            </h2>
            <ul className="mt-8 border-t border-white/[0.08]">
              {PLATFORM_LINKS.map(({ href, label, note }) => (
                <li key={href}>
                  <Link
                    href={href}
                    className="group flex items-center justify-between gap-4 py-[18px] min-h-[44px] border-b border-white/[0.08] text-xl font-medium tracking-[-0.015em] transition-colors duration-150 hover:text-primary"
                  >
                    {label}
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-normal tracking-normal text-[#6b6b80] group-hover:text-primary">
                      {note}
                      <ArrowRight size={13} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div
            data-reveal
            className="rounded-2xl bg-card p-8 shadow-[0_0_0_1px_rgba(255,255,255,0.08)]"
          >
            <h3 className="text-[22px] font-semibold tracking-[-0.02em]">
              The extension does the syncing.
            </h3>
            <p className="mt-2.5 text-[15px] leading-relaxed text-secondary-foreground">
              It connects your room to the video player on the page, so playback follows the host
              automatically. Install it once and every room works.
            </p>
            {/* Phones and tablets get the pitch but not the button: the download
                is a Chrome unpacked bundle installed from chrome://extensions,
                which no mobile browser can reach. */}
            {isTouchDevice ? (
              <p className="mt-6 text-sm leading-relaxed text-muted-foreground">
                Open this page on a computer to download the extension. Rooms still work here - you
                can join, chat and follow along on your phone or tablet.
              </p>
            ) : (
              <>
                <a
                  href="/downloads/syncflix-extension.zip"
                  download
                  className={`${BTN_PRIMARY} mt-6`}
                >
                  <Download size={16} />
                  Download extension
                </a>
                <p className="mt-3.5 text-[13px] leading-normal text-[#6b6b80]">
                  Load it unpacked via{' '}
                  <code className="font-mono-data text-muted-foreground">chrome://extensions</code>.
                  Step-by-step instructions are in the room page.
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      {/* ============ FAQ ============
          The same five are published as FAQPage data by app/page.tsx, and
          structured data has to match what the page says. <details> keeps every
          answer in the DOM, so it still does. */}
      <section id="faq" aria-labelledby="faq-title" className="px-6 py-24">
        <div className="max-w-[1160px] mx-auto grid lg:grid-cols-[320px_1fr] gap-8 lg:gap-[72px]">
          <div data-reveal>
            <div className={EYEBROW}>FAQ</div>
            <h2 id="faq-title" className={SECTION_TITLE}>
              Before you send the code.
            </h2>
          </div>
          <div data-reveal>
            <div className="border-t border-white/[0.08]">
              {HOME_FAQS.map((faq, i) => (
                <details key={faq.q} open={i === 0} className="group border-b border-white/[0.08]">
                  <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-6 py-[22px] text-[17px] font-medium tracking-[-0.01em] hover:text-white [&::-webkit-details-marker]:hidden">
                    <h3 className="font-medium">{faq.q}</h3>
                    <span
                      aria-hidden="true"
                      className="font-mono-data text-lg text-[#6b6b80] transition-transform duration-200 ease-out group-open:rotate-45 group-open:text-secondary-foreground"
                    >
                      +
                    </span>
                  </summary>
                  <p className="pb-6 max-w-[40rem] text-[15.5px] leading-[1.65] text-secondary-foreground">
                    {faq.a}
                  </p>
                </details>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap gap-7">
              <Link href="/faq" className={TEXT_LINK}>
                All questions
                <ArrowRight size={14} />
              </Link>
              <Link href="/how-it-works" className={TEXT_LINK}>
                How SyncFlix works
                <ArrowRight size={14} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ============ Close ============ */}
      <section aria-labelledby="close-title" className="px-6 pt-28 pb-32 sm:pt-32 sm:pb-[136px]">
        <div data-reveal className="max-w-[1160px] mx-auto">
          <h2
            id="close-title"
            className={`${DISPLAY} max-w-[16ch] text-[40px] sm:text-[58px] lg:text-[76px] leading-[0.98] tracking-[-0.02em] text-balance`}
          >
            Same movie. Same second.{' '}
            <em className="italic font-normal text-[#8a8aa0]">Wherever they are.</em>
          </h2>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link href="/start" className={BTN_PRIMARY}>
              Create a room
              <ArrowRight size={16} />
            </Link>
            <span className="ml-2 text-[13px] text-[#6b6b80]">Free · no sign-up</span>
          </div>
        </div>
      </section>

      {/* Footer - shared with every content page, and what links this page
          to all of them. */}
      <SiteFooter />
    </div>
  );
}
