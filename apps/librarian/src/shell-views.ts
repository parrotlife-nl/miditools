/**
 * Which view-nav link is the current page. The shell sets `aria-current` only when it is mounted, and the Librarian's
 * pages are addresses after `#`, so the mark must follow each route. Written as the shell method it should become
 * (`shell.setCurrentView(href)`, asked of Core); until then it finds the links in the shell's view nav.
 */
import type { AppShell } from '@miditools/ui';

/** Marks the view link to `href` as the current page; null marks none (a page below a view, such as a device's). */
export function setCurrentView(shell: AppShell, href: string | null): void {
  for (const a of shell.root.querySelectorAll<HTMLAnchorElement>('.mt-shell-views a')) {
    // While navigation is locked the shell keeps a link's address in data-href.
    const to = a.getAttribute('href') ?? a.dataset.href;
    if (href !== null && to === href) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}
