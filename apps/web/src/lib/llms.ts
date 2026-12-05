import { requirementsLine, site } from '@/config/site';
import { copy } from '@/content/en';

type Page = { path: string; title: string; about: string };

/** The pages /llms.txt links to: the home page and the pages most questions lead to. */
const pages: readonly Page[] = [
  {
    path: '/',
    title: site.name,
    about: 'The whole game on one page: how loops claim ground, rivals, route titles, training, groups, progress, privacy and the waitlist.'
  },
  { path: '/support', title: 'Support', about: 'How to contact the team, help inside the app, and common questions.' },
  { path: '/privacy', title: 'Privacy', about: 'What Loopfield does with location, health and motion data, photos, posts and stories.' },
  { path: '/terms', title: 'Terms', about: 'Terms of use: who can play, fair play, staying safe and the pilot.' },
  { path: '/press', title: 'Press kit', about: 'Loopfield in one paragraph, with the logo, screenshots and a press contact.' }
];

/** Pages a reader can skip when context is short (llmstxt.org's "Optional" section). */
const optional: readonly Page[] = [
  { path: '/delete-account', title: 'Delete your account', about: 'How to delete an account in the app or without it, and what is deleted.' }
];

/**
 * /llms.txt in the llmstxt.org format: the site in Markdown for language models. It is built from the page's own copy
 * and settings, so it never says anything the site doesn't: the name, the one-line summary, the detail, then the pages.
 * Headings appear only as the H1 and the H2 link lists, as the format asks.
 */
export function llmsTxt(url: string = site.url): string {
  const links = (list: readonly Page[]) => list.map((p) => `- [${p.title}](${url}${p.path}): ${p.about}`);
  return [
    `# ${site.name}`,
    '',
    `> ${copy.meta.description}`,
    '',
    copy.hero.body,
    '',
    `- Platforms: ${requirementsLine}`,
    `- Support: ${site.supportEmail}`,
    `- Published by: ${site.publisher}`,
    '',
    `**${copy.how.kicker}**`,
    '',
    ...copy.how.steps.map((s, i) => `${i + 1}. **${s.title}** ${s.body}`),
    '',
    '**Features**',
    '',
    `- **${copy.rivals.kicker}.** ${copy.rivals.body} ${copy.rivals.facts.map((f) => f.text).join(' ')}`,
    `- **${copy.titles.kicker}.** ${copy.titles.body} ${copy.titles.trust}`,
    `- **${copy.run.kicker}.** ${copy.run.body} ${copy.run.privacyNote}`,
    ...copy.run.features.map((f) => `  - ${f.title}: ${f.body}`),
    `- **${copy.clubs.kicker}.** ${copy.clubs.body}`,
    `- **${copy.progress.kicker}.** ${copy.progress.body}`,
    `- **${copy.privacy.kicker}.** ${copy.privacy.lead}`,
    ...copy.privacy.cards.map((c) => `  - ${c.title} ${c.body}`),
    `- **${copy.app.kicker}.**`,
    ...copy.app.screens.map((s) => `  - ${s.title}: ${s.body}`),
    '',
    `**${copy.faq.title}**`,
    '',
    ...copy.faq.items.map((i) => `- **${i.q}** ${i.a}`),
    '',
    '## Pages',
    '',
    ...links(pages),
    '',
    '## Optional',
    '',
    ...links(optional),
    ''
  ].join('\n');
}
