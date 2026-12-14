/**
 * The MIDI channel a device's SysEx carries, for recipes with {channel} (the minilogue xd puts its global channel in
 * the header). Picked on the device screen and kept per device (profile and port name) for the life of the page, so
 * the restore screen uses the same one; until then it is the current setup's channel for that device, else 1.
 */
import { currentSetup } from '@miditools/core';
import { shownNotes, type Device } from './common';
import type { ReadableType } from './slots';

const CHANNEL = /\{channel\b/;

/** Whether any of these recipes needs a channel to be filled. */
export const usesChannel = (types: readonly ReadableType[]): boolean =>
  types.some((t) => [t.recipe.request, t.recipe.response, t.recipe.write].some((s) => !!s && CHANNEL.test(s)));

const picked = new Map<string, number>();
const keyOf = (d: Device) => `${d.profile?.id ?? ''}\n${d.name}`;

/** The current setup's channel for this device: the assignment of its profile on this port, else its only one. */
async function setupChannel(d: Device): Promise<number | undefined> {
  const setup = await currentSetup().catch(() => null);
  const mine = setup?.devices.filter((a) => a.profile === d.profile?.id) ?? [];
  return (mine.find((a) => a.port?.name === d.name) ?? (mine.length === 1 && !mine[0]!.port ? mine[0] : undefined))?.channel;
}

/** The channel to use for this device, 1–16. */
export async function deviceChannel(d: Device): Promise<number> {
  return picked.get(keyOf(d)) ?? (await setupChannel(d)) ?? 1;
}

export function setDeviceChannel(d: Device, channel: number): void {
  picked.set(keyOf(d), channel);
}

/** One line for the musician: where the channel is set on the device, when the profile's notes say so. */
export function channelHelp(d: Device): string {
  const notes = shownNotes((d.profile?.storage?.routes ?? []).flatMap((r) => [...(r.notes ?? []), ...Object.values(r.sysex_storage_recipes ?? {}).flatMap((x) => x?.notes ?? [])]));
  const where = notes.map((n) => /channel \(([^)]+)\)/i.exec(n)?.[1]).find((w) => !!w);
  return where ? `Pick the MIDI channel the device is set to (on the device: ${where}).` : 'Pick the MIDI channel the device is set to.';
}

/** For tests: forget every pick. */
export function forgetChannels(): void {
  picked.clear();
}
