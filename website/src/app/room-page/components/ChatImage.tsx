'use client';

/**
 * A picture in a chat bubble, and the full-screen view it opens into.
 *
 * The box takes its final shape from the picture's announced size before a
 * single byte of it has arrived, with the blurred preview filling it - so the
 * conversation never jumps when the real thing lands on top.
 */

import React, { useCallback, useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Download, ImageOff, RotateCw, X } from 'lucide-react';
import type { ChatImageRef } from '@/types/room';
import type { ChatImageState, ChatMediaManager } from '@/services/chatMedia';

/** Largest a picture is drawn in the conversation, in CSS pixels. */
const MAX_W = 240;
const MAX_H = 300;
const MIN_W = 96;

export function useChatImage(media: ChatMediaManager, id: string): ChatImageState | undefined {
  return useSyncExternalStore(
    media.subscribe,
    () => media.get(id),
    () => undefined
  );
}

function boxSize(ref: ChatImageRef) {
  const scale = Math.min(MAX_W / ref.w, MAX_H / ref.h, 1);
  const w = Math.max(MIN_W, Math.round(ref.w * scale));
  const h = Math.max(48, Math.round(ref.h * scale));
  return { w, h };
}

interface Props {
  image: ChatImageRef;
  /** userId of whoever sent it - who to fetch it from. */
  fromUserId: string;
  media: ChatMediaManager;
  onOpen: (image: ChatImageRef) => void;
}

export default function ChatImage({ image, fromUserId, media, onOpen }: Props) {
  const state = useChatImage(media, image.id);
  const { w, h } = boxSize(image);

  // Normally asked for the moment the message arrives (see RoomContext). This
  // covers a bubble that mounts with nothing known about its picture.
  useEffect(() => {
    if (!state) media.fetch(image, fromUserId);
  }, [state, media, image, fromUserId]);

  const status = state?.status ?? 'loading';
  const retry = useCallback(() => media.retry(image, fromUserId), [media, image, fromUserId]);

  return (
    <div
      className="relative overflow-hidden rounded-xl bg-black/30"
      // Width is capped by the bubble as well; the ratio keeps the height true
      // when it is.
      style={{ width: w, maxWidth: '100%', aspectRatio: `${w} / ${h}` }}
    >
      {image.thumb && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image.thumb}
          alt=""
          aria-hidden
          draggable={false}
          className="absolute inset-0 h-full w-full scale-110 object-cover blur-md"
        />
      )}

      {status === 'ready' && state?.url && (
        <button
          type="button"
          onClick={() => onOpen(image)}
          aria-label="Open picture"
          className="absolute inset-0 block h-full w-full cursor-zoom-in"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={state.url}
            alt="Picture sent in chat"
            draggable={false}
            className="chat-image-in h-full w-full object-cover"
            // iOS answers a hold on an image with its own preview sheet,
            // which would cover the message actions the hold is asking for.
            style={{ WebkitTouchCallout: 'none' }}
          />
        </button>
      )}

      {status === 'loading' && (
        <div
          className="absolute inset-0 flex items-center justify-center bg-black/25"
          role="status"
          aria-label="Loading picture"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55">
            <span className="h-5 w-5 rounded-full border-2 border-white/25 border-t-white animate-spin" />
          </span>
        </div>
      )}

      {status === 'failed' && (
        <button
          type="button"
          onClick={retry}
          className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/55 px-2 text-center text-white"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15">
            <RotateCw size={14} />
          </span>
          <span className="text-[10px] font-semibold leading-tight">
            Couldn&apos;t load. Tap to retry
          </span>
        </button>
      )}

      {status === 'gone' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/60 px-2 text-center text-white/80">
          <ImageOff size={16} />
          <span className="text-[10px] font-medium leading-tight">
            Picture is no longer available
          </span>
        </div>
      )}
    </div>
  );
}

/** The picture on its own, over everything, until dismissed. */
export function ImageLightbox({
  image,
  media,
  onClose,
}: {
  image: ChatImageRef;
  media: ChatMediaManager;
  onClose: () => void;
}) {
  const state = useChatImage(media, image.id);
  const url = state?.status === 'ready' ? state.url : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // Deleted for everyone while it was open: nothing left to show.
  useEffect(() => {
    if (!url) onClose();
  }, [url, onClose]);

  if (!url || typeof document === 'undefined') return null;

  const extension = image.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'jpg';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Picture"
      onClick={onClose}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/90 p-3 pad-t-safe pad-b-safe fade-in"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt="Picture sent in chat"
        onClick={(e) => e.stopPropagation()}
        className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
      />
      <div
        className="absolute right-3 flex items-center gap-2"
        style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
      >
        <a
          href={url}
          download={`syncflix-${image.id.replace(/[^a-z0-9]+/gi, '-').slice(-16)}.${extension}`}
          onClick={(e) => e.stopPropagation()}
          aria-label="Save picture"
          title="Save picture"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur transition-colors hover:bg-white/20"
        >
          <Download size={18} />
        </a>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close picture"
          title="Close"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur transition-colors hover:bg-white/20"
        >
          <X size={18} />
        </button>
      </div>
    </div>,
    document.body
  );
}
