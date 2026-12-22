/**
 * Placing Core's state cards: in a section's flow, and with the links that lead on from them. Core's cards hold
 * buttons only until it adds link actions.
 */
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
