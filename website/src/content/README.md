# Content pages (SEO / AEO)

Every marketing page on the site is data in this folder, rendered through one
template (`src/components/marketing/ContentPageView.tsx`). To publish a page you
add an object to an array. The route, canonical URL, Open Graph card, structured
data, sitemap entry, `llms.txt` entry and hub-page card are all generated.

## Sections

| File | URL | Use it for |
| --- | --- | --- |
| `platforms.ts` | `/watch-together/<slug>` | One page per streaming service |
| `features.ts` | `/features/<slug>` | One page per product feature |
| `solutions.ts` | `/solutions/<slug>` | One page per problem we solve |
| `guides.ts` | `/guides/<slug>` | Step-by-step how-tos |
| `faq.ts` | `/faq` | Short question and answer pairs |
| `how-it-works.ts` | `/how-it-works` | The product explained end to end |
| `nav.ts` | - | Header and footer links, home page FAQ |

## The page format

Every page has the same parts in the same order. The type in `types.ts`
enforces the fields; these are the writing rules.

1. **`h1`** - the topic in the reader's words. One per page.
2. **`answer`** - 40 to 60 words that answer the page's question completely,
   without relying on the rest of the page. Name SyncFlix in it. This is the
   paragraph search engines and AI assistants quote, so write it first.
3. **`keyFacts`** - three to five short facts (price, devices, requirements).
4. **`sections`** - each `heading` is an h2 phrased as the question someone
   would type or ask. Open each section with its answer, then explain.
   Blocks available: `p`, `list`, `steps`, `table`, `note`.
5. **`faqs`** - two to four real follow-up questions. The first sentence of each
   answer must stand on its own.
6. **`related`** - three or four paths to read next.

Meta fields: `metaTitle` up to about 60 characters with the main search phrase
first; `description` up to about 150 characters; `slug` lowercase and hyphenated.

## Rules

- **Only write what the product does today.** No invented numbers, ratings,
  user counts or testimonials. If a limit exists (desktop only, needs the
  extension, needs each viewer's own subscription), say so plainly.
- **One page per search intent.** Before adding a page, check no existing page
  already targets the same question; if one does, improve that page instead.
- **Link inline** with `[label](/path)` - the only markup allowed in text. Each
  page should link to at least two others, using descriptive link text.
- **No emoji** in content.
- **Never change a published `slug`.** If a page must move, add a redirect in
  `next.config.mjs`.
- **Update `updated`** when the meaning of a page changes, not for typo fixes.
- Add important new pages to `FOOTER_COLUMNS` in `nav.ts`.

## Adding a page

1. Copy an existing object in the right file and rewrite it.
2. Run `npm run type-check`.
3. Open the page locally at a phone width and at desktop width.
