// @vitest-environment jsdom
/**
 * The page against core's setup announcements: a reload that runs while a save of the page's own is on its way must
 * not switch away from a setup that save is still writing (a new one).
 */
import { beforeEach, expect, test } from 'vitest';
import { listSetups, updateSetup } from '@miditools/core';
import { App } from '../src/app';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

beforeEach(() => {
  installFakeIndexedDB();
  document.body.replaceChildren();
});

/** Lets every queued storage step and announcement run. */
async function settle() {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
}

test('New stays on the new setup when another setup is written while its save is queued', async () => {
  const app = new App();
  const root = document.createElement('div');
  document.body.append(root);
  await app.init(root);
  await settle();
  const page = app as unknown as { setup: { id: string; name: string }; createSetup(): Promise<void> };
  const first = page.setup.id;

  // As after a round trip: the run's measurement is written to the first setup while New is being saved.
  const made = page.createSetup();
  const newId = page.setup.id;
  expect(newId).not.toBe(first);
  await updateSetup(first, (s) => {
    s.roundTripMs = 2.95;
  });
  await made;
  await settle();

  expect(page.setup.id).toBe(newId);
  expect((document.getElementById('setup-name') as HTMLInputElement).value).toBe(page.setup.name);
  const list = await listSetups();
  expect(list.current).toBe(newId);
  expect(list.setups.find((s) => s.id === first)?.roundTripMs).toBe(2.95);
});
