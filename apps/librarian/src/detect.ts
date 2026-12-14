/**
 * Recognising a connected device (Librarian proposal §9): an Identity Request, and the profile whose Identity Reply
 * pattern matches the answer, through core's profile API.
 */
import { exchangeSysex, findByIdentity, IDENTITY_REQUEST, SysexTimeoutError } from '@miditools/core';
import type { DeviceProfile, SysexPorts, TimerClock } from '@miditools/core';

/** How long to wait for an Identity Reply, ms: devices answer in a few ms; a second leaves room for a busy USB hub. */
export const IDENTITY_TIMEOUT_MS = 1000;

/** Universal non-realtime Identity Reply: F0 7E <device> 06 02 … F7. */
export const isIdentityReply = (d: Uint8Array) => d.length >= 6 && d[0] === 0xf0 && d[1] === 0x7e && d[3] === 0x06 && d[4] === 0x02;

/** Sends an Identity Request; resolves to the reply, or null when nothing answered in time. */
export async function askIdentity(ports: SysexPorts, opts: { clock?: TimerClock; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Uint8Array | null> {
  try {
    const [reply] = await exchangeSysex(ports, IDENTITY_REQUEST, { accept: isIdentityReply, timeoutMs: opts.timeoutMs ?? IDENTITY_TIMEOUT_MS, clock: opts.clock, signal: opts.signal });
    return reply?.data ?? null;
  } catch (e) {
    if (e instanceof SysexTimeoutError) return null;
    throw e;
  }
}

/** The SysEx device id the device answered with (byte 2 of its reply). */
export const replyDeviceId = (reply: Uint8Array) => reply[2]! & 0x7f;

/** The software revision of an Identity Reply: its last four data bytes, as the device numbers them. */
export function replyFirmware(reply: Uint8Array): string | undefined {
  if (reply.length < 10) return undefined;
  return Array.from(reply.slice(-5, -1)).join('.');
}

/** The profile a reply belongs to, or null. */
export const recognise = <P extends Pick<DeviceProfile, 'identity'>>(profiles: readonly P[], reply: Uint8Array): P | null => findByIdentity(profiles, reply);
