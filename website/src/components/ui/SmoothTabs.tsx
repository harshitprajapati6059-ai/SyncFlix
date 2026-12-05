'use client';

/**
 * The room's tab bar: a row of destinations with a filled pill that slides to
 * whichever one is open.
 *
 * The pill is a single element measured against the selected button rather than
 * a background on the button itself. That is the whole point of it - one object
 * that travels between tabs, so the bar shows you the move it just made instead
 * of blinking a highlight on somewhere new. It also means the colour can change
 * per destination without four elements cross-fading.
 *
 * Measured, not computed: the buttons are equal-width grid columns and the
 * arithmetic would be easy, but padding, borders and a scrollbar-driven resize
 * all feed into it, and reading the box back is the version that cannot drift
 * from what is actually on screen.
 *
 * Two bars in the room drive the same panels (see RoomLayout) - the desktop one
 * across the top of the right column, the phone one across the bottom of the
 * screen - so ids are namespaced per bar and the panels carry their own
 * `aria-label` rather than pointing back at a tab that may not be rendered.
 */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';

/** Layout runs before paint in the browser and not at all on the server. */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface SmoothTabItem<T extends string> {
  id: T;
  label: string;
  /** A tally shown beside the label, in the inline bar only. */
  count?: number;
  /** Phone bar only. A glyph is what makes a destination recognisable at a glance. */
  Icon?: LucideIcon;
  /** Any CSS colour. The room passes the `--tab-*` tokens. */
  color: string;
  /** Rendered inside the button, positioned by the caller. */
  badge?: React.ReactNode;
}

interface SmoothTabsProps<T extends string> {
  items: SmoothTabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  /**
   * `stacked` puts the glyph over the label, for the bar at the bottom of a
   * phone where five destinations share ~360pt.
   */
  layout?: 'inline' | 'stacked';
  /** Namespaces this bar's tab ids, since the room renders two bars. */
  idPrefix: string;
  /** Panel id for a given tab, so each tab can point at what it opens. */
  panelId: (id: T) => string;
  label: string;
  className?: string;
}

interface PillBox {
  left: number;
  width: number;
}

export default function SmoothTabs<T extends string>({
  items,
  value,
  onChange,
  layout = 'inline',
  idPrefix,
  panelId,
  label,
  className = '',
}: SmoothTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const [pill, setPill] = useState<PillBox | null>(null);

  const measure = useCallback(() => {
    const button = buttonRefs.current.get(value);
    const container = containerRef.current;
    if (!button || !container) return;

    const buttonBox = button.getBoundingClientRect();
    const containerBox = container.getBoundingClientRect();
    // A hidden bar - the desktop one on a phone, and the other way around -
    // measures as zero. Writing that in would park the pill at the left edge,
    // and it would then animate into place the moment the bar became visible.
    if (buttonBox.width === 0) return;

    setPill({ left: buttonBox.left - containerBox.left, width: buttonBox.width });
  }, [value]);

  useIsomorphicLayoutEffect(measure, [measure]);

  // The columns are a share of the window, so the bar is re-measured from its
  // own box rather than from window resize: a sidebar that changes width
  // without the window changing size still has to move the pill.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [measure]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = items.length - 1;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    if (e.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = last;
    if (next === null) return;

    e.preventDefault();
    const target = items[next];
    onChange(target.id);
    buttonRefs.current.get(target.id)?.focus();
  };

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={label}
      // bg-card rather than bg-card/80: the palette's colours are bare
      // `var(--card)` rather than channel triples, so Tailwind cannot build an
      // alpha variant of one and quietly emits no rule at all - which leaves the
      // bar with no background rather than a slightly translucent one.
      className={`relative shrink-0 rounded-2xl border border-border bg-card p-1.5 ${className}`}
    >
      {/* Sits behind the labels and takes no clicks of its own, so the button
          underneath it stays the whole hit area. */}
      <span
        aria-hidden="true"
        className="smooth-tab-pill pointer-events-none absolute top-1.5 bottom-1.5 left-0 rounded-xl"
        style={{
          width: pill?.width ?? 0,
          transform: `translateX(${pill?.left ?? 0}px)`,
          backgroundColor: items.find((item) => item.id === value)?.color,
          // Until the first measurement there is nowhere honest to put it.
          opacity: pill ? 1 : 0,
        }}
      />

      <div
        className="relative z-[1] grid gap-1"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item, index) => {
          const active = item.id === value;
          return (
            <button
              key={`${idPrefix}-${item.id}`}
              id={`${idPrefix}-${item.id}`}
              ref={(el) => {
                if (el) buttonRefs.current.set(item.id, el);
                else buttonRefs.current.delete(item.id);
              }}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={panelId(item.id)}
              // Arrow keys move between tabs, so only the open one is a tab
              // stop - otherwise Tab walks all five before reaching the panel.
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(item.id)}
              onKeyDown={(e) => handleKeyDown(e, index)}
              className={`relative min-w-0 rounded-xl font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                layout === 'stacked'
                  ? 'flex flex-col items-center justify-center gap-1 h-14 text-[10px] leading-none'
                  : 'px-2 py-2 text-xs'
              } ${
                // Every pill colour is a light one, so the open tab's label goes
                // dark against it rather than staying on the palette's text
                // colour, which would all but disappear.
                active ? 'text-background' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {/* With a glyph the badge belongs on its shoulder, so it hangs
                  off the icon; without one there is nothing to hang it on and
                  it is placed against the button, as the text bar has it. */}
              {item.Icon && (
                <span className="relative">
                  <item.Icon size={18} strokeWidth={active ? 2.4 : 2} />
                  {item.badge}
                </span>
              )}
              <span className="block truncate">
                {item.label}
                {layout === 'inline' && item.count !== undefined && (
                  <span className="ml-1.5 font-mono-data font-medium opacity-70">{item.count}</span>
                )}
              </span>
              {!item.Icon && item.badge}
            </button>
          );
        })}
      </div>
    </div>
  );
}
