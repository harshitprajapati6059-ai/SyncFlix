import type { Metadata } from 'next';
import MarketingShell, {
  Breadcrumbs,
  CtaBand,
  RelatedLinks,
  formatUpdated,
  type Crumb,
} from '@/components/marketing/MarketingShell';
import { AnswerBox, FaqList } from '@/components/marketing/ContentPageView';
import { FAQ_GROUPS, FAQ_UPDATED } from '@/content/faq';
import { JsonLd, breadcrumbLd, faqLd } from '@/lib/seo/jsonld';
import { SITE_DESCRIPTION, buildMetadata } from '@/lib/seo/site';

const PATH = '/faq';

export const metadata: Metadata = buildMetadata({
  title: 'SyncFlix FAQ: Watch Party Questions Answered',
  description:
    'Answers to common SyncFlix questions: supported platforms, devices, the browser extension, how sync works, pricing and privacy.',
  path: PATH,
});

const CRUMBS: Crumb[] = [
  { name: 'Home', path: '/' },
  { name: 'FAQ', path: PATH },
];

export default function FaqPage() {
  return (
    <MarketingShell>
      <JsonLd data={breadcrumbLd(CRUMBS)} />
      <JsonLd data={faqLd(FAQ_GROUPS.flatMap((group) => group.faqs))} />

      <div className="mx-auto max-w-3xl px-5 sm:px-6 pt-8 sm:pt-12 pb-16 sm:pb-24">
        <Breadcrumbs items={CRUMBS} />

        <header className="mt-6 sm:mt-8">
          <h1 className="font-display font-normal text-4xl sm:text-[56px] tracking-[-0.015em] leading-[1.04] text-balance">
            Frequently asked questions
          </h1>
          <p className="mt-4 text-xs text-secondary-foreground">
            Updated <time dateTime={FAQ_UPDATED}>{formatUpdated(FAQ_UPDATED)}</time>
          </p>
        </header>

        <div className="mt-8">
          <AnswerBox text={SITE_DESCRIPTION} />
        </div>

        <nav aria-label="On this page" className="mt-8 flex flex-wrap gap-2 text-sm">
          {FAQ_GROUPS.map((group) => (
            <a
              key={group.id}
              href={`#${group.id}`}
              className="inline-flex min-h-[40px] items-center rounded-full border border-border bg-card px-4 text-secondary-foreground hover:border-primary/60 hover:text-foreground"
            >
              {group.title}
            </a>
          ))}
        </nav>

        <div className="mt-12 space-y-12 text-base leading-relaxed text-secondary-foreground">
          {FAQ_GROUPS.map((group) => (
            <section key={group.id} aria-labelledby={group.id}>
              <h2
                id={group.id}
                className="scroll-mt-24 font-display font-normal text-[28px] sm:text-[34px] leading-[1.1] tracking-[-0.01em] text-foreground"
              >
                {group.title}
              </h2>
              <div className="mt-5">
                <FaqList faqs={group.faqs} />
              </div>
            </section>
          ))}
        </div>

        <div className="mt-16 space-y-16">
          <CtaBand />
          <RelatedLinks
            paths={[
              '/how-it-works',
              '/guides/host-a-watch-party',
              '/watch-together/netflix',
              '/guides/fix-out-of-sync-playback',
            ]}
          />
        </div>
      </div>
    </MarketingShell>
  );
}
