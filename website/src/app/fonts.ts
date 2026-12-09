import localFont from 'next/font/local';
import { IBM_Plex_Sans, Martian_Mono } from 'next/font/google';

/**
 * The site's three typefaces, loaded once in the root layout. Their CSS
 * variables feed the design tokens in styles/tailwind.css (--font-display,
 * --font-sans, --font-mono), so components pick them up through Tailwind's
 * font-display / font-sans / font-mono and the .font-mono-data class.
 *
 * - TeX Gyre Termes (display): page and section headlines. The TeX Users
 *   Group's extended Nimbus Roman, a Times-style newspaper serif. GUST Font
 *   License (free, OFL-style). Self-hosted from app/fonts, subset to Latin and
 *   converted to woff2 (~30KB a style). Set at 400; italic is the emphasis.
 * - IBM Plex Sans (sans): everything else - body copy, UI, buttons, the room.
 * - Martian Mono (mono): timecodes, room codes, clocks and other data.
 *
 * Plex and Martian are SIL Open Font License, self-hosted by next/font.
 */
export const fontDisplay = localFont({
  src: [
    {
      path: './fonts/tex-gyre-termes/texgyretermes-regular.woff2',
      weight: '400',
      style: 'normal',
    },
    { path: './fonts/tex-gyre-termes/texgyretermes-italic.woff2', weight: '400', style: 'italic' },
    { path: './fonts/tex-gyre-termes/texgyretermes-bold.woff2', weight: '700', style: 'normal' },
    {
      path: './fonts/tex-gyre-termes/texgyretermes-bolditalic.woff2',
      weight: '700',
      style: 'italic',
    },
  ],
  variable: '--font-termes',
  display: 'swap',
  fallback: ['Times New Roman', 'serif'],
});

export const fontSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  style: ['normal', 'italic'],
  variable: '--font-plex-sans',
  display: 'swap',
});

export const fontMono = Martian_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-martian-mono',
  display: 'swap',
});
