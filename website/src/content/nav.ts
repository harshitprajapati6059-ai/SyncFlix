import type { Faq } from './types';

/**
 * Link lists for the header and footer, and the handful of questions the
 * landing page answers.
 *
 * Kept apart from the page content on purpose: the landing page is a client
 * component, and importing the full content registry there would ship every
 * article's text in its JavaScript. This file is all it needs.
 */

export const HEADER_LINKS = [
  { href: '/features', label: 'Features' },
  { href: '/watch-together', label: 'Platforms' },
  { href: '/solutions', label: 'Solutions' },
  { href: '/guides', label: 'Guides' },
  { href: '/faq', label: 'FAQ' },
];

export const FOOTER_COLUMNS: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: 'Watch together',
    links: [
      { href: '/watch-together/netflix', label: 'Netflix watch party' },
      { href: '/watch-together/youtube', label: 'YouTube watch party' },
      { href: '/watch-together/prime-video', label: 'Prime Video watch party' },
      { href: '/features/local-file-streaming', label: 'Your own video files' },
    ],
  },
  {
    title: 'Features',
    links: [
      { href: '/features/real-time-sync', label: 'Real-time sync' },
      { href: '/features/video-chat', label: 'Video calls and chat' },
      { href: '/features/watch-mode-sidebar', label: 'Watch mode sidebar' },
      { href: '/features/brb-pause', label: 'BRB pause' },
      { href: '/features/ai-co-watcher', label: 'SyncFlix AI' },
    ],
  },
  {
    title: 'Solutions',
    links: [
      { href: '/solutions/long-distance-movie-night', label: 'Long-distance movie night' },
      { href: '/solutions/videos-out-of-sync', label: 'Videos out of sync' },
      { href: '/solutions/screen-share-black-screen', label: 'Screen share black screen' },
      { href: '/solutions/watch-party-without-sign-up', label: 'No sign-up watch party' },
      { href: '/solutions/watch-party-on-phone', label: 'Watch party on a phone' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { href: '/how-it-works', label: 'How SyncFlix works' },
      { href: '/guides/host-a-watch-party', label: 'Host a watch party' },
      { href: '/guides/install-syncflix-extension', label: 'Install the extension' },
      { href: '/guides/fix-out-of-sync-playback', label: 'Fix sync problems' },
      { href: '/faq', label: 'FAQ' },
    ],
  },
];

/** Shown on the landing page and emitted there as FAQPage data. */
export const HOME_FAQS: Faq[] = [
  {
    q: 'What is SyncFlix?',
    a: 'SyncFlix is a free watch party app. It keeps video playback in sync for everyone in a room, so a play, pause or seek by one person happens for the whole group, and it adds chat and video calls alongside.',
  },
  {
    q: 'Which streaming services does SyncFlix work with?',
    a: 'Netflix, YouTube and Prime Video through the SyncFlix browser extension, plus video files from your own computer. YouTube also plays inside the room without the extension, including on phones.',
  },
  {
    q: 'Is SyncFlix free, and do I need an account?',
    a: 'It is free and there is no SyncFlix account. You pick a display name, get a 6-character room code, and share it. For Netflix and Prime Video each person signs in to their own subscription as usual.',
  },
  {
    q: 'Does SyncFlix stream or share the video itself?',
    a: 'No. For streaming services everyone plays the title from their own account in their own browser; SyncFlix only sends timing signals such as play, pause and the current position.',
  },
  {
    q: 'Can I use SyncFlix on my phone?',
    a: 'Yes. On a phone you can join a room, chat, join the video call and watch YouTube or a shared video file in sync. Netflix and Prime Video sync needs the extension on a desktop browser.',
  },
];
