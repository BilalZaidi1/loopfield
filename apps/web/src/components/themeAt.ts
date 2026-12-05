/**
 * Whether the section under a line of the screen is one of the dark chapters. The header and the phone bar ask about
 * their own line, so they change theme exactly as a light chapter's edge passes under them.
 */
export function darkAt(y: number): boolean {
  for (const el of document.querySelectorAll<HTMLElement>('[data-section]')) {
    const r = el.getBoundingClientRect();
    if (r.top <= y && r.bottom > y) return el.classList.contains('theme-dark');
  }
  return false;
}
