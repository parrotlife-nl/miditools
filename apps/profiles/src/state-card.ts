/**
 * A card inside a section sits in the flow with the section's other parts, not centred in a host of its own. Core
 * places a card only in a host of its own.
 */
export function inSection(cardHost: HTMLElement): HTMLElement {
  cardHost.classList.add('state-in-section');
  return cardHost;
}
