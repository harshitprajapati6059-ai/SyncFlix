import React from 'react';
import Link from 'next/link';

const LINK = /\[([^\]]+)\]\(([^)]+)\)/g;

/**
 * Renders content text, turning [label](/path) into a link. That is the only
 * markup content strings may carry (see src/content/README.md).
 */
export default function RichText({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    const [whole, label, href] = match;
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <Link
        key={`${href}-${at}`}
        href={href}
        className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
      >
        {label}
      </Link>
    );
    last = at + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
