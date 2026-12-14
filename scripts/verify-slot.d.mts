export const VERIFY_SLOTS: number;
export const SLOT_DIR: string;
export const SLOT_MAX_AGE_MS: number;
export const WAITING_MESSAGE: string;
export function pidAlive(pid: number): boolean;
export interface SlotOptions {
  dir?: string;
  slots?: number;
  pid?: number;
  alive?: (pid: number) => boolean;
  now?: () => number;
  maxAgeMs?: number;
}
export function tryTakeSlot(options?: SlotOptions): string | null;
export function waitForSlot(
  options?: SlotOptions & { log?: (line: string) => void; sleep?: (ms: number) => Promise<void>; pollMs?: number },
): Promise<string>;
export function releaseSlot(file: string, pid?: number): void;
