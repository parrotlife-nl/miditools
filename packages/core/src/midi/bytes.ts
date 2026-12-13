/** Bytes written as hex text ("F0 7E 7F 06 01 F7"), as fixtures and logs keep them. */

/** Parse hex text (spaces, commas and 0x prefixes allowed) or pass an array through. */
export function parseBytes(bytes: ArrayLike<number> | string): Uint8Array {
  if (typeof bytes !== 'string') return Uint8Array.from(bytes);
  const clean = bytes.replace(/0x/gi, '').replace(/[\s,]+/g, '');
  if (!/^([0-9a-f]{2})*$/i.test(clean)) throw new SyntaxError(`not hex bytes: ${bytes}`);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** "F0 7E 7F 06 01 F7". */
export function formatBytes(bytes: ArrayLike<number>): string {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/**
 * A typed byte stream (0–255 each) split into whole SysEx messages, F0 … F7. Every other byte goes to `stray`, in
 * stream order:
 * - bytes outside a message, an F7 with no F0 before it included;
 * - realtime bytes (F8–FF), which MIDI lets interleave with a message: the message goes on without them;
 * - a message that never ends: cut short by another F0 (which starts the next one), by any other status byte (80–F6,
 *   itself stray too), or by the end of the stream.
 */
export function splitSysex(bytes: ArrayLike<number>): { messages: Uint8Array[]; stray: number[] } {
  const messages: Uint8Array[] = [];
  // Stream index with each stray byte: realtime bytes go stray before the broken message they sat in.
  const stray: [number, number][] = [];
  let open: [number, number][] | null = null;
  const abandon = () => {
    if (open) stray.push(...open);
    open = null;
  };
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0xf8) stray.push([i, b]);
    else if (b === 0xf0) {
      abandon();
      open = [[i, b]];
    } else if (b === 0xf7 && open) {
      open.push([i, b]);
      messages.push(Uint8Array.from(open, ([, v]) => v));
      open = null;
    } else if (b >= 0x80) {
      abandon();
      stray.push([i, b]);
    } else if (open) open.push([i, b]);
    else stray.push([i, b]);
  }
  abandon();
  stray.sort((a, b) => a[0] - b[0]);
  return { messages, stray: stray.map(([, v]) => v) };
}
