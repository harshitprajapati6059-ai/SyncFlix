import type { Metadata } from 'next';

// A development bench, not a destination. Its page is a client component and
// so cannot export metadata itself; this layout exists to keep it out of search.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
