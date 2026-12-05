import { ALL_PAGES, COLLECTIONS, COLLECTION_ORDER, getCollectionPages, pagePath } from '@/content';
import { FAQ_GROUPS } from '@/content/faq';
import { HOW_IT_WORKS } from '@/content/how-it-works';
import { plainText } from '@/lib/seo/jsonld';
import { SITE_DESCRIPTION, SITE_NAME, absoluteUrl } from '@/lib/seo/site';

/**
 * /llms.txt - a plain Markdown summary of the site for AI assistants.
 *
 * The convention (llmstxt.org): a title, a one-paragraph summary, then link
 * lists with a line about each page. An assistant answering "how do I watch
 * Netflix with friends" can read this one small file instead of crawling and
 * de-styling every page. Generated from the content registry, so it cannot go
 * stale. Rendered once at build time.
 */
export const dynamic = 'force-static';

export function GET() {
  const lines: string[] = [
    `# ${SITE_NAME}`,
    '',
    `> ${SITE_DESCRIPTION}`,
    '',
    '## Key facts',
    '',
    '- Price: free. No SyncFlix account; rooms are joined with a 6-character code.',
    '- Supported sources: Netflix, YouTube, Prime Video, and local video files.',
    '- SyncFlix synchronizes playback (play, pause, seek, position). It does not stream, store or redistribute video from streaming services; each viewer plays the title from their own account.',
    '- Browser extension (needed for Netflix and Prime Video): desktop Chrome 114+, Brave, Edge.',
    '- Phones and tablets: join rooms, chat, video call, and watch YouTube or shared files in sync in the mobile browser. No app.',
    '- Also included: video calls, text chat, watch mode sidebar, BRB pause with shared countdown, AI co-watcher (@ai in chat).',
    '',
    '## Start here',
    '',
    `- [${HOW_IT_WORKS.h1}](${absoluteUrl('/how-it-works')}): ${plainText(HOW_IT_WORKS.answer)}`,
    `- [Frequently asked questions](${absoluteUrl('/faq')}): ${FAQ_GROUPS.reduce((n, g) => n + g.faqs.length, 0)} short answers about platforms, devices, the extension, sync and privacy.`,
    `- [Create a room](${absoluteUrl('/start')}): start a watch party.`,
  ];

  for (const id of COLLECTION_ORDER) {
    lines.push('', `## ${COLLECTIONS[id].label}`, '');
    for (const page of getCollectionPages(id)) {
      lines.push(`- [${page.h1}](${absoluteUrl(pagePath(page))}): ${plainText(page.answer)}`);
    }
  }

  lines.push('', `Pages listed: ${ALL_PAGES.length + 2}.`, '');

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
