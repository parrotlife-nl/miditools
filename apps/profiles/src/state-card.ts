/**
 * Core's `stateCard` with the `level` option the PM ruled in #7 (06:52 UTC): a card's heading is h2 when it fills the
 * main area, h3 inside a section headed h2. Core builds it as `level?: 2 | 3` (default 2), fixed when the card is made.
 * Until it lands in `@miditools/ui`, this keeps the same name and signature, so the switch is an import change and
 * deleting this file.
 */
import { stateCard as coreStateCard, type StateCard as CoreStateCard, type StateCardContent } from '@miditools/ui';

export interface LevelledStateCardContent extends StateCardContent {
  /** The heading's level: 2 when the card fills the main area, 3 inside a section headed h2. Default 2. */
  level?: 2 | 3;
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
  // The package's heading is an h2: an h3 takes its place, with its id (the card's name), class and tabindex. The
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
