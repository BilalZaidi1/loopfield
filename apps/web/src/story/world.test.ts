import { describe, expect, it } from 'vitest';
import { beats, cityLightAt, DARK_SECTIONS, finalCall, SECTIONS, sectionIndex, THEME_MEETINGS, themeCoversAt } from './world';

describe('final call landing', () => {
  // "Join the waitlist" and every other link to #download must land with the form showing.
  it('lands after the violet block opens and before it unpins', () => {
    const { heightVh, landVh } = finalCall;
    const landing = (landVh + 50) / heightVh; // progress is read at the middle of the screen
    const opened = beats.final.iris[1] - sectionIndex('final');
    const unpins = 1 - 50 / heightVh; // the 100vh stage stays pinned until the section's bottom reaches the screen's
    // The margin covers Lenis landing 64px above the target and a plain jump landing on it.
    expect(landing).toBeGreaterThan(opened + 0.05);
    expect(landing).toBeLessThan(unpins - 0.05);
  });
});

describe('light and dark sections', () => {
  // Section heights in screens: desktop, phone (taller pinned stretches, longer flowing sections) and a short window.
  const layouts = {
    desktop: [1, 3, 1.3, 2.2, 2.6, 1.1, 2.2, 1.2, 1.1, 4, 2.6, 1.4],
    phone: [1, 2.8, 2.4, 2.2, 2.6, 2.6, 2.2, 2.9, 2.1, 3.6, 2.6, 3.2],
    short: [1, 3, 0.9, 2.2, 2.6, 0.8, 2.2, 0.9, 0.8, 4, 2.6, 0.9]
  };

  it('meet where the page switches between them', () => {
    expect(THEME_MEETINGS).toEqual([1, 2, 3, 4, 10, 11]);
    expect(DARK_SECTIONS.every((id) => SECTIONS.includes(id))).toBe(true);
  });

  it('give the city the theme of the section it is behind', () => {
    for (const spans of Object.values(layouts)) {
      SECTIONS.forEach((id, i) => {
        const light = cityLightAt(i + 0.5, spans);
        expect(light, id).toBe(DARK_SECTIONS.includes(id) ? 0 : 1);
      });
    }
  });

  // The defect this guards: one theme's city showing through the other theme's section, half changed, at the edge.
  it('never show the city in a theme that is not their own', () => {
    for (const [layout, spans] of Object.entries(layouts)) {
      for (let T = 0; T <= SECTIONS.length; T += 0.0005) {
        const light = cityLightAt(T, spans);
        const cover = themeCoversAt(T, spans);
        const at = `${layout} T=${T.toFixed(4)}`;
        if (cover.light < 1) expect(light, at).toBeGreaterThan(0.999);
        if (cover.dark < 1) expect(light, at).toBeLessThan(0.001);
      }
    }
  });

  it('show the city in every section away from an edge', () => {
    for (const spans of Object.values(layouts)) {
      SECTIONS.forEach((id, i) => {
        const cover = themeCoversAt(i + 0.5, spans);
        expect(DARK_SECTIONS.includes(id) ? cover.dark : cover.light, id).toBe(0);
      });
    }
  });
});
