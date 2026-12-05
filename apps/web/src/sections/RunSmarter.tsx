import { Icon } from '@/components/Icon';
import { FadeUp, Lines } from '@/components/Reveal';
import { copy } from '@/content/en';

/** A product-breadth section that reuses the site's existing card, reveal and icon language. */
export function RunSmarter() {
  return (
    <section id="run" data-section="run" className="theme-light relative py-28 md:py-36">
      <div aria-hidden className="city-cover" />
      <div aria-hidden className="scrim-left pointer-events-none absolute inset-y-0 left-0 hidden w-[58%] md:block" />
      <div aria-hidden className="scrim-cover pointer-events-none absolute inset-0 md:hidden" />
      <div className="relative mx-auto w-full max-w-[1280px] px-5 sm:px-8 lg:px-12">
        <div>
          <p className="t-kicker text-green-text">{copy.run.kicker}</p>
          <Lines lines={copy.run.lines} className="t-display mt-4 max-w-[9em] text-ink" />
          <p className="t-body mt-6 max-w-[54ch] text-muted">{copy.run.body}</p>
        </div>

        <ul className="mt-12 grid gap-3 sm:grid-cols-2 lg:mt-16 lg:grid-cols-3">
          {copy.run.features.map((feature, i) => (
            <FadeUp key={feature.title} as="li" delay={(i % 2) * 80}>
              <div className="flex h-full min-h-[190px] gap-5 rounded-[24px] bg-surface p-6 ring-1 ring-line shadow-[var(--lf-shadow-raised)] backdrop-blur-xl sm:p-7">
                <span className="grid size-12 shrink-0 place-items-center rounded-full bg-green-soft text-green-text">
                  <Icon name={feature.icon} size={22} />
                </span>
                <div>
                  <h3 className="t-headline text-ink">{feature.title}</h3>
                  <p className="mt-2 max-w-[42ch] text-[16px] leading-6 text-muted">{feature.body}</p>
                </div>
              </div>
            </FadeUp>
          ))}
        </ul>

        <p className="t-caption mt-7 max-w-[72ch] text-subtle">{copy.run.privacyNote}</p>
      </div>
    </section>
  );
}
