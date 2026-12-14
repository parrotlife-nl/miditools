// A machine-wide limit on full verifies: several at once time tests out from load (PM decision, #7).
// A slot is a lock file in the OS temp folder holding the owner's pid. A slot whose owner is gone,
// or that is older than any verify runs, is taken over; that covers a verify killed without cleanup.
import { linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const VERIFY_SLOTS = 2;
export const SLOT_DIR = join(tmpdir(), 'miditools-verify-slots');
// Longer than any full verify; a slot this old belongs to a dead process even if its pid was reused.
export const SLOT_MAX_AGE_MS = 60 * 60 * 1000;
export const WAITING_MESSAGE = 'waiting for a verify slot';

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function readPid(file) {
  try {
    const pid = Number(readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// Creates `file` holding `pid` only if it doesn't exist. A hard link is atomic, so no reader ever
// sees an empty lock file.
function create(file, pid) {
  const tmp = `${file}.${pid}.tmp`;
  writeFileSync(tmp, String(pid));
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  } finally {
    unlinkSync(tmp);
  }
}

function stale(file, holder, alive, now, maxAgeMs) {
  if (holder === null || !alive(holder)) return true;
  try {
    return now() - statSync(file).mtimeMs > maxAgeMs;
  } catch {
    return false;
  }
}

// Moves a stale lock aside under a name only this process uses, then checks what it moved: if
// another process took the slot over in between, the moved lock is that process's and goes back.
function reap(file, pid, alive, now, maxAgeMs) {
  const aside = `${file}.${pid}.reaped`;
  try {
    renameSync(file, aside);
  } catch {
    return;
  }
  const holder = readPid(aside);
  if (stale(aside, holder, alive, now, maxAgeMs)) {
    unlinkSync(aside);
    return;
  }
  try {
    linkSync(aside, file);
  } finally {
    unlinkSync(aside);
  }
}

/** Takes a free slot and returns its lock file, or null when every slot has a live owner. */
export function tryTakeSlot({
  dir = SLOT_DIR,
  slots = VERIFY_SLOTS,
  pid = process.pid,
  alive = pidAlive,
  now = Date.now,
  maxAgeMs = SLOT_MAX_AGE_MS,
} = {}) {
  mkdirSync(dir, { recursive: true });
  for (let n = 1; n <= slots; n++) {
    const file = join(dir, `slot-${n}.lock`);
    if (create(file, pid)) return file;
    if (stale(file, readPid(file), alive, now, maxAgeMs)) {
      reap(file, pid, alive, now, maxAgeMs);
      if (create(file, pid)) return file;
    }
  }
  return null;
}

/** Waits until a slot is free, saying so once, and returns its lock file. */
export async function waitForSlot({
  log = console.log,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  pollMs = 5000,
  ...options
} = {}) {
  let said = false;
  for (;;) {
    const file = tryTakeSlot(options);
    if (file) return file;
    if (!said) {
      log(WAITING_MESSAGE);
      said = true;
    }
    await sleep(pollMs);
  }
}

/** Frees the slot, unless it has already been taken over by another process. */
export function releaseSlot(file, pid = process.pid) {
  if (readPid(file) !== pid) return;
  try {
    unlinkSync(file);
  } catch {
    // Already gone: nothing to free.
  }
}
