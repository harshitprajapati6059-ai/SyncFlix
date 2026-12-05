import React from 'react';
import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import { Toaster } from 'sonner';
import '../styles/tailwind.css';
import { OG_IMAGE, SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE, SITE_URL } from '@/lib/seo/site';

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
  // The on-screen keyboard resizes the page rather than sliding over it, so a
  // composer pinned to the bottom of the room rides up with the keyboard.
  // Chrome and Firefox on Android honour this; iOS ignores it, which is what
  // hooks/useKeyboardViewport covers.
  interactiveWidget: 'resizes-content',
};

const HOME_TITLE = 'SyncFlix - Watch Netflix, YouTube & Prime Video Together in Sync';

export const metadata: Metadata = {
  // Resolves every relative URL in metadata (canonicals, Open Graph images)
  // against the public origin. Without it they resolve against localhost at
  // build time and the tags are useless.
  metadataBase: new URL(SITE_URL),
  title: {
    default: HOME_TITLE,
    template: '%s | SyncFlix',
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  category: 'entertainment',
  // Defaults for pages that set nothing of their own. Content pages replace
  // these wholesale through buildMetadata (lib/seo/site.ts).
  openGraph: {
    title: HOME_TITLE,
    description: SITE_DESCRIPTION,
    siteName: SITE_NAME,
    locale: 'en_US',
    type: 'website',
    images: [{ ...OG_IMAGE, alt: `${SITE_NAME} - ${SITE_TAGLINE}` }],
  },
  twitter: {
    card: 'summary_large_image',
    title: HOME_TITLE,
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE.url],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, 'max-snippet': -1, 'max-image-preview': 'large' },
  },
  // Search Console / Bing Webmaster ownership tags. Set the env vars in
  // Netlify to the codes those tools hand out; unset, no tag is emitted.
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION,
    other: process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION
      ? { 'msvalidate.01': process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION }
      : undefined,
  },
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
      <head></head>
      <body className={geistSans.className} suppressHydrationWarning>
        {children}
        {/* Mirrors document.hidden onto <html> so CSS can pause looping
            animations in a background tab - see .pulse-dot. A plain script
            rather than a component: it needs nothing from React and should
            be in place before anything animates. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){var d=document,h=d.documentElement;function s(){h.toggleAttribute('data-page-hidden',d.hidden)}s();d.addEventListener('visibilitychange',s)})();`,
          }}
        />
        <Toaster
          position="bottom-right"
          offset={{ bottom: 'var(--toast-offset-bottom)', top: 'var(--toast-offset-top)' }}
          mobileOffset={{
            bottom: 'var(--toast-mobile-offset-bottom)',
            top: 'var(--toast-mobile-offset-top)',
          }}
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
