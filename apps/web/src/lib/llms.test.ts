import { describe, expect, it } from 'vitest';
import sitemap from '@/app/sitemap';
import { copy } from '@/content/en';
import { llmsTxt } from './llms';

describe('llms.txt', () => {
  const text = llmsTxt('https://loopfield.example');

  it('has the llmstxt.org shape: one H1, the summary as a quote, and H2 sections that only list links', () => {
    const lines = text.split('\n');
    expect(lines[0]).toBe('# Loopfield');
    expect(lines[2]).toBe(`> ${copy.meta.description}`);
    expect(text.match(/^# /gm)).toHaveLength(1);
    const [intro = '', ...sections] = text.split(/^## /m);
    expect(intro.match(/^#{2,} /gm)).toBeNull();
    expect(sections.map((s) => s.split('\n')[0])).toEqual(['Pages', 'Optional']);
    for (const section of sections) {
      for (const line of section.split('\n').slice(1).filter(Boolean)) {
        expect(line).toMatch(/^- \[[^\]]+\]\(https:\/\/loopfield\.example\/[^)]*\): \S/);
      }
    }
  });

  it('answers every question the page answers, in the page’s words', () => {
    for (const item of copy.faq.items) expect(text).toContain(`- **${item.q}** ${item.a}`);
  });

  it('links the same pages as the sitemap', () => {
    const base = llmsTxt();
    const linked = [...base.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]!.replace(/\/$/, ''));
    expect(new Set(linked)).toEqual(new Set(sitemap().map((p) => p.url.replace(/\/$/, ''))));
  });
});
