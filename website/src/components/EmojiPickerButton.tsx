'use client';

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import { Smile } from 'lucide-react';
import type { EmojiClickData, EmojiStyle, Theme } from 'emoji-picker-react';
import { appleEmojiUrlFromUnified } from '@/services/emojiAssets';

// Our own self-hosted copy of the same artwork, so the panel paints from the
// cache the rest of the room already warmed instead of from jsDelivr.
const getEmojiUrl = (unified: string) => appleEmojiUrlFromUnified(unified);

const EmojiPicker = dynamic(() => import('emoji-picker-react'), { ssr: false });

// EmojiStyle and Theme are runtime enums, so importing them for their values -
// rather than as the types above - is a static dependency on the whole package,
// and it silently undid the dynamic import right beneath it: the picker was
// loaded eagerly by every surface holding this button. These are the enums'
// own string values, cast back to the enum so the props stay typed.
const APPLE = 'apple' as EmojiStyle;
const DARK = 'dark' as Theme;

const VIEWPORT_MARGIN = 8;
const GAP = 8;
/**
 * Below this the panel stops being a popover next to a button and becomes a
 * sheet: it takes the full width it is allowed and as much height as there is
 * room for. Matches Tailwind's `sm`, which is where the rest of the room UI
 * switches between its phone and desktop arrangements.
 */
const SHEET_BELOW = 640;
/** Cap for the popover form. On a phone the width available wins instead. */
const MAX_WIDTH = 320;
const MAX_HEIGHT = 380;
/**
 * A phone has the height to show several rows of emoji, and the old 380 cap
 * left the grid in a letterbox with everything below the first category behind
 * a scroll. Bounded as a share of the viewport so the sheet still sits inside
 * whatever the keyboard leaves behind.
 */
const SHEET_HEIGHT_RATIO = 0.62;
const SHEET_MAX_HEIGHT = 460;
const MIN_HEIGHT = 160;

type PanelRect = { top: number; left: number; width: number; height: number };

/**
 * Emoji button. Opens an Apple-style emoji panel (same Apple emoji artwork
 * used everywhere else via AppleEmojiText) and hands the picked emoji back.
 * The panel is portaled to <body> and positioned against the viewport (not the
 * chat panel's clipped/narrow container) so it always fits and never gets cut
 * off, on any screen size.
 *
 * Used twice in chat: composing a message, and picking a reaction beyond the
 * quick row, hence the overridable trigger.
 */
export default function EmojiPickerButton({
  onEmojiSelect,
  icon,
  ariaLabel = 'Add emoji',
  buttonClassName,
  onOpenChange,
  closeOnSelect = true,
}: {
  onEmojiSelect: (emoji: string) => void;
  /** Trigger contents. Defaults to the composer's smiley. */
  icon?: React.ReactNode;
  ariaLabel?: string;
  /** Replaces the default trigger styling outright when supplied. */
  buttonClassName?: string;
  /**
   * Whether one pick dismisses the panel.
   *
   * False where picking is expected to repeat - writing a run of emoji into a
   * message, throwing reactions at a call - so the panel behaves like a
   * keyboard: it stays up until you put it away. The trigger, a click outside
   * and Escape all still close it.
   */
  closeOnSelect?: boolean;
  /**
   * Fires as the panel opens and closes. A surrounding popover needs this: the
   * panel is portaled to <body>, so clicks inside it look like outside clicks
   * and would otherwise tear that popover (and this button) down mid-click.
   */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  // The picker keeps the click handler it was mounted with, so with the panel
  // staying open across picks a callback passed by value would go stale after
  // the first one. Every pick goes through this ref to reach the current one.
  const onEmojiSelectRef = useRef(onEmojiSelect);
  onEmojiSelectRef.current = onEmojiSelect;
  useEffect(() => {
    onOpenChangeRef.current?.(open);
  }, [open]);
  const [rect, setRect] = useState<PanelRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const btnRect = btn.getBoundingClientRect();
    const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;

    // On a phone the panel spans everything between the margins. Capping it at
    // 320 there left a column of dead space beside a grid that was already
    // scrolling, which is the "not stretched" of it: the emoji were cramped
    // while the screen had room to spare.
    const asSheet = viewportWidth < SHEET_BELOW;
    const available = viewportWidth - VIEWPORT_MARGIN * 2;
    const width = asSheet ? available : Math.min(MAX_WIDTH, available);

    // Right-aligned to the button when it is a popover; hard against the left
    // margin when it is a full-width sheet, where there is nothing to align to.
    let left = asSheet ? VIEWPORT_MARGIN : btnRect.right - width;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, viewportWidth - width - VIEWPORT_MARGIN));

    const heightCap = asSheet
      ? Math.min(SHEET_MAX_HEIGHT, Math.round(viewportHeight * SHEET_HEIGHT_RATIO))
      : MAX_HEIGHT;
    const desiredHeight = Math.min(heightCap, viewportHeight - VIEWPORT_MARGIN * 2);
    const spaceAbove = btnRect.top - GAP - VIEWPORT_MARGIN;
    const spaceBelow = viewportHeight - btnRect.bottom - GAP - VIEWPORT_MARGIN;

    let top: number;
    let height: number;
    if (spaceAbove >= desiredHeight || spaceAbove >= spaceBelow) {
      height = Math.max(MIN_HEIGHT, Math.min(desiredHeight, spaceAbove));
      top = btnRect.top - GAP - height;
    } else {
      height = Math.max(MIN_HEIGHT, Math.min(desiredHeight, spaceBelow));
      top = btnRect.bottom + GAP;
    }
    top = Math.max(VIEWPORT_MARGIN, top);

    setRect({ top, left, width, height });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.visualViewport?.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.visualViewport?.removeEventListener('resize', updatePosition);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const closeOnSelectRef = useRef(closeOnSelect);
  closeOnSelectRef.current = closeOnSelect;

  const handleEmojiClick = useCallback((data: EmojiClickData) => {
    onEmojiSelectRef.current(data.emoji);
    if (closeOnSelectRef.current) setOpen(false);
  }, []);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={
          buttonClassName ??
          `shrink-0 p-1 rounded-lg transition-all duration-150 active:scale-95 ${
            open ? 'text-primary' : 'text-muted-foreground hover:text-primary'
          }`
        }
        aria-label={ariaLabel}
      >
        {icon ?? <Smile size={15} />}
      </button>

      {open &&
        rect &&
        createPortal(
          <div
            ref={panelRef}
            className="fixed z-50 shadow-2xl rounded-xl overflow-hidden border border-border"
            style={
              {
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
                '--epr-bg-color': 'var(--card)',
                '--epr-category-label-bg-color': 'var(--card)',
                '--epr-picker-border-color': 'var(--border)',
                '--epr-text-color': 'var(--foreground)',
                '--epr-search-input-bg-color': 'var(--input)',
                '--epr-hover-bg-color': 'var(--muted)',
                '--epr-focus-bg-color': 'var(--muted)',
                '--epr-highlight-color': 'var(--primary)',
                '--epr-search-border-color': 'var(--ring)',
              } as React.CSSProperties
            }
          >
            <EmojiPicker
              onEmojiClick={handleEmojiClick}
              emojiStyle={APPLE}
              getEmojiUrl={getEmojiUrl}
              theme={DARK}
              lazyLoadEmojis
              searchDisabled={false}
              skinTonesDisabled
              previewConfig={{ showPreview: false }}
              width="100%"
              height="100%"
            />
          </div>,
          document.body
        )}
    </>
  );
}
