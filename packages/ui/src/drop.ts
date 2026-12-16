/**
 * Opening files the same way from every source (ui-conventions §3.5): the file types a tool reads, the refusal in §7's
 * words, and the page-wide drop target (`acceptDrop`). `openMenu` (menus.ts) opens through the same path.
 */
import type { ShelfEntry } from '@miditools/core';
import { h } from './dom';
import { TOOLS, type ToolId } from './shell';
import './menus.css';

/** Where a file came from; a shelf file brings its shelf entry (device, slot, note). */
export type FileSource = { from: 'computer' | 'drop' } | { from: 'shelf'; entry: ShelfEntry };

/** What a tool opens and how: shared by `openMenu` and `acceptDrop`, so a tool writes it once. */
export interface OpenFiles {
  tool: ToolId;
  /** File name extensions the tool reads, with the dot, in the order the words name them: `['.mid', '.midi']`. */
  types: readonly string[];
  /** The status bar line: a tool passes its shell's `say`. Errors get `Error:` there. */
  say(text: string, error?: boolean): void;
  /** Opens one file. A throw or rejection goes to the status bar as an error, with its message. */
  onOpen(file: File, source: FileSource): void | Promise<void>;
}

/** `.mid and .midi`; `.mid, .midi and .mtproj`. */
export function fileTypeWords(types: readonly string[]): string {
  if (types.length < 2) return types.join('');
  return `${types.slice(0, -1).join(', ')} and ${types[types.length - 1]}`;
}

/** Whether the tool reads a file of this name: its extension, case ignored. */
export function opensFile(name: string, types: readonly string[]): boolean {
  const n = name.toLowerCase();
  return types.some((t) => n.endsWith(t.toLowerCase()));
}

/** The status-bar refusal (§3.5): `Score opens .mid and .midi files.`; the shell puts `Error:` before it. */
export function refusalText(tool: ToolId, types: readonly string[]): string {
  return `${toolName(tool)} opens ${fileTypeWords(types)} files.`;
}

export const dropLineText = (types: readonly string[]) => `Drop to open ${fileTypeWords(types)} files`;

function toolName(tool: ToolId): string {
  const t = TOOLS.find((x) => x.id === tool);
  if (!t) throw new Error(`Unknown tool: ${tool}`);
  return t.name;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Opens one file through the tool, reporting a failure in the status bar. False when it failed. */
export async function openThrough(opts: OpenFiles, file: File, source: FileSource): Promise<boolean> {
  try {
    await opts.onOpen(file, source);
    return true;
  } catch (e) {
    opts.say(errorText(e), true);
    return false;
  }
}

/** PM ruling (#7): several files arrived and one opened. */
export const othersNotOpenedText = (name: string, others: number) =>
  `Opened ${name}; ${others} other ${others === 1 ? 'file' : 'files'} not opened.`;

/**
 * Opens the first file the tool reads (every one with `multiple`); when there is none, says which files the tool
 * opens. Without `multiple`, when more files came than the one opened, the status bar says how many were not.
 */
export async function openFiles(opts: OpenFiles, files: readonly File[], from: 'computer' | 'drop', multiple = false): Promise<void> {
  const ok = files.filter((f) => opensFile(f.name, opts.types));
  if (!ok.length) {
    if (files.length) opts.say(refusalText(opts.tool, opts.types), true);
    return;
  }
  if (multiple) {
    for (const f of ok) await openThrough(opts, f, { from });
    return;
  }
  const first = ok[0]!;
  if ((await openThrough(opts, first, { from })) && files.length > 1) opts.say(othersNotOpenedText(first.name, files.length - 1));
}

// ---------------------------------------------------------------------------------------------------- drop target

export interface AcceptDropOptions extends OpenFiles {
  /** Open every file dropped that the tool reads (Toolbox's batch), not just the first. */
  multiple?: boolean;
}

/** What tests read and drive without dragging. */
export interface DropTestHook {
  /** Whether the outline and the line show (a file is being dragged over the page). */
  active(): boolean;
  /** The line shown while dragging: `Drop to open .mid and .midi files`. */
  line(): string;
  /** Drops these files on the page, as a user would. */
  drop(files: readonly File[]): Promise<void>;
}

export interface DropTarget {
  readonly test: DropTestHook;
  /** Removes the outline and every listener. */
  dispose(): void;
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes('Files');

/**
 * The whole page takes a dropped file (§3.5). While a file is dragged over the page, `main` gets a dashed `--focus`
 * outline and the line `Drop to open <types> files`; a file the tool can't read gets §3.5's refusal in the status bar.
 * A drop that an element inside the page already handled (it called preventDefault: Librarian's folder zone) is left
 * to it, and the outline hides while the file is over that element.
 */
export function acceptDrop(main: HTMLElement, opts: AcceptDropOptions): DropTarget {
  const doc = main.ownerDocument;
  const line = h('p', { class: 'mt-drop-line' }, dropLineText(opts.types));
  // Fixed over the main area rather than inside it: the tool owns main's content, and main scrolls.
  const overlay = h('div', { class: 'mt-drop', 'aria-hidden': 'true' }, line);
  overlay.hidden = true;
  doc.body.append(overlay);

  const active = () => !overlay.hidden;
  function show() {
    if (!active()) {
      const r = main.getBoundingClientRect();
      Object.assign(overlay.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
      overlay.hidden = false;
      // No mouse events arrive during a drag; one arriving means the drag ended somewhere the page didn't hear of.
      doc.addEventListener('pointermove', hide);
    }
  }
  function hide() {
    if (!active()) return;
    overlay.hidden = true;
    doc.removeEventListener('pointermove', hide);
  }

  function onOver(e: DragEvent) {
    if (!hasFiles(e)) return;
    if (e.defaultPrevented) return hide();
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    show();
  }
  function onLeave(e: DragEvent) {
    // Leaving the window has no element to go to. Safari never gives one, so the next dragover shows it again.
    const to = e.relatedTarget as Node | null;
    if (!to || !doc.documentElement.contains(to)) hide();
  }
  function onDrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    hide();
    if (e.defaultPrevented) return;
    // Without this the browser would leave the page to show the file.
    e.preventDefault();
    void openFiles(opts, Array.from(e.dataTransfer!.files), 'drop', opts.multiple);
  }
  doc.addEventListener('dragenter', onOver);
  doc.addEventListener('dragover', onOver);
  doc.addEventListener('dragleave', onLeave);
  doc.addEventListener('drop', onDrop);
  // A drag that started in the page (a link, a picture) and ended: nothing more will come.
  doc.addEventListener('dragend', hide);

  return {
    test: {
      active,
      line: () => line.textContent ?? '',
      drop: (files) => openFiles(opts, files, 'drop', opts.multiple),
    },
    dispose() {
      hide();
      doc.removeEventListener('dragenter', onOver);
      doc.removeEventListener('dragover', onOver);
      doc.removeEventListener('dragleave', onLeave);
      doc.removeEventListener('drop', onDrop);
      doc.removeEventListener('dragend', hide);
      overlay.remove();
    },
  };
}
