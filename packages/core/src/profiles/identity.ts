/**
 * Recognising a device from its Identity Reply (Profiles proposal §4.1, §7 "Test on the device"), against the
 * `identity.identity_reply` pattern of the extension schema (the byte pattern syntax of ./pattern).
 */
import { matchBytePattern } from './pattern';
import { ProfileError } from './schema';
import type { DeviceProfile } from './types';

/** Whether `reply` (one whole SysEx message, F0 … F7) matches an `identity_reply` pattern. */
export function matchIdentity(reply: ArrayLike<number>, pattern: string): boolean {
  try {
    return matchBytePattern(reply, pattern);
  } catch (err) {
    throw new ProfileError(`Not an Identity Reply pattern: ${pattern}`, [{ path: null, message: (err as Error).message }]);
  }
}

/** The first profile whose `identity_reply` pattern matches `reply`, or null. */
export function findByIdentity<P extends Pick<DeviceProfile, 'identity'>>(profiles: readonly P[], reply: ArrayLike<number>): P | null {
  return profiles.find((p) => p.identity.identity_reply !== undefined && matchIdentity(reply, p.identity.identity_reply)) ?? null;
}
