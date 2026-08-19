import React from 'react';
import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import { Toaster } from 'sonner';
import '../styles/tailwind.css';

const geistSans = Geist({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-geist-sans',
  display: 'swap',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-geist-mono',
  display: 'swap',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Lets the page fill the display on notched phones, which is also what makes
  // env(safe-area-inset-*) report anything other than zero. Everything that
  // touches an edge - the room header, the mobile tab bar - pads itself from
  // those insets, so this is what stops the notch and the home indicator
  // sitting on top of the UI rather than beside it.
  viewportFit: 'cover',
};

export const metadata: Metadata = {
  title: {
    default: 'SyncFlix - Watch Together in Perfect Sync',
    template: '%s | SyncFlix',
  },
  description:
    'SyncFlix synchronizes video playback between friends across any streaming platform. No streaming, just sync.',
  icons: {
    icon: '/icon.svg?v=2',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Browser extensions stamp attributes on html and body before React
  // hydrates, which reads as a mismatch. suppressHydrationWarning is scoped to
  // the element it sits on, so real mismatches inside it still surface.
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} dark`}
      suppressHydrationWarning
    >
      <head>
        {/* Every emoji in the app is an Apple PNG from this host. Opening the
            connection during page load means the first one costs an image
            rather than an image plus a DNS lookup and a TLS handshake. */}
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://cdn.jsdelivr.net" />
      </head>
      <body className={geistSans.className} suppressHydrationWarning>
        {children}
        <Toaster
          position="bottom-right"
          toastOptions={{
            style: {
              background: 'var(--card)',
              border: '1px solid var(--border)',
              color: 'var(--foreground)',
              fontFamily: 'var(--font-sans)',
              fontSize: '13px',
            },
          }}
        />
      </body>
    </html>
  );
}
