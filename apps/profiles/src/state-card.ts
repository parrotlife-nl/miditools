/**
 * Core's `stateCard` with the `level` option the PM ruled in #7 (06:52 UTC): a card's heading is h2 when it fills the
 * main area, h3 inside a section headed h2, h4 inside a section headed h3 (#7, 08:08 UTC). Core builds it as
 * `level?: 2 | 3 | 4` (default 2), fixed when the card is made.
 * Until it lands in `@miditools/ui`, this keeps the same name and signature, so the switch is an import change and
 * deleting this file.
 */
import { stateCard as coreStateCard, type StateCard as CoreStateCard, type StateCardContent } from '@miditools/ui';

export interface LevelledStateCardContent extends StateCardContent {
  /** The heading's level: 2 when the card fills the main area, 3 inside a section headed h2, 4 inside one headed h3. Default 2. */
  level?: 2 | 3 | 4;
}

export interface StateCard extends Omit<CoreStateCard, 'update'> {
  update(content: LevelledStateCardContent): void;
}

export function stateCard(content: LevelledStateCardContent): StateCard {
  const level = content.level ?? 2;
  const card = coreStateCard(content);
  const same = (c: LevelledStateCardContent) => {
    if ((c.level ?? 2) !== level) throw new RangeError(`stateCard: level ${c.level ?? 2}; this card was made at level ${level}`);
  };
  if (level === 2) return { ...card, update: (c: LevelledStateCardContent) => (same(c), card.update(c)) };
  // The package's heading is an h2: an h3 or h4 takes its place, with its id (the card's name), class and tabindex. The
  // package keeps writing the heading's text to its own element, so update() copies it across.
  const old = card.card.querySelector<HTMLElement>('.mt-state-heading')!;
  const heading = document.createElement(`h${level}`);
  for (const a of ['id', 'class', 'tabindex']) heading.setAttribute(a, old.getAttribute(a)!);
  heading.textContent = old.textContent;
  old.replaceWith(heading);
  return {
    ...card,
    update(c: LevelledStateCardContent) {
      same(c);
      card.update(c);
      if (heading.textContent !== c.heading) heading.textContent = c.heading;
    },
    focus: () => heading.focus(),
  };
}

/** A card inside a section sits in the flow with the section's other parts, not centred in a host of its own. */
export function inSection(cardHost: HTMLElement): HTMLElement {
  cardHost.classList.add('state-in-section');
  return cardHost;
}

/**
 * A card with the links that lead on from it (#7, 08:08 UTC): a card holds buttons only, and a page to go to stays a
 * real link (middle-click, open in a new tab), so the links follow the card in a row of their own.
 */
export function withLinks(cardHost: HTMLElement, links: readonly { label: string; href: string }[]): HTMLElement {
  if (!links.length) return cardHost;
  const row = document.createElement('p');
  row.className = 'actions state-links';
  for (const l of links) {
    const a = document.createElement('a');
    a.className = 'btn';
    a.href = l.href;
    a.textContent = l.label;
    row.append(a);
  }
  const group = document.createElement('div');
  group.className = 'state-group';
  group.append(cardHost, row);
  return group;
}
