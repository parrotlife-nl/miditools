/**
 * Two shell calls Profiles needs that `packages/ui` doesn't have yet, written as the shell methods they should become
 * (asked of Core). Until then they find their way in the shell's own DOM.
 */
import type { AppShell } from '@miditools/ui';

/**
 * Marks the view link to `href` as the current page; null marks none. The shell sets `aria-current` only when it is
 * mounted, and Profiles' pages are addresses after `#`, so the mark must follow each route.
 */
export function setCurrentView(shell: AppShell, href: string | null): void {
  for (const a of shell.root.querySelectorAll<HTMLAnchorElement>('.mt-shell-views a')) {
    // While navigation is locked the shell keeps a link's address in data-href.
    const to = a.getAttribute('href') ?? a.dataset.href;
    if (href !== null && to === href) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/**
 * Below 1100px, where the columns are tabs, shows the main area's tab: a section link in the left panel, or a new
 * page, must not leave its content behind a tab the user isn't on. Wider, every column shows and nothing changes.
 */
export function revealMain(shell: AppShell): void {
  if (!shell.root.hasAttribute('data-narrow')) return;
  shell.root.querySelector<HTMLButtonElement>('#mt-shell-tab-main[aria-selected="false"]')?.click();
}
