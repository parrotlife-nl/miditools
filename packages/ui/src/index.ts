// Public API of @miditools/ui (Core spec §3). Importing it also loads the design tokens, so every page that uses
// the package gets them.
import './tokens.css';

export * from './dom';
export { GrooveStrip, type GrooveRow, type GrooveStripOptions } from './groove';
export * from './pianoroll';
export * from './shelf';
export {
  midiChip, refusedNotice,
  type MidiChip, type MidiChipHub, type MidiChipInputs, type MidiChipOption, type MidiChipOptions, type MidiChipSelection,
  type MidiChipState, type MidiChipTestHook, type MidiPanelState,
} from './midichip';
export { FakeMidiHub } from './midichip-fake';
export { popover, type Popover, type PopoverKind, type PopoverOptions, type PopoverTestHook } from './popover';
export {
  exportMenu, openMenu, settingsPopover,
  type ExportItem, type ExportMenu, type ExportMenuOptions, type MenuAction, type MenuItemReading, type MenuTestHook, type OpenMenu,
  type OpenMenuOptions, type OpenMenuTestHook, type SettingsItem, type SettingsPopover, type SettingsPopoverOptions,
} from './menus';
export {
  acceptDrop, dropLineText, fileTypeWords, opensFile, refusalText,
  type AcceptDropOptions, type DropTarget, type DropTestHook, type FileSource, type OpenFiles,
} from './drop';
export { typing } from './keytarget';
export {
  SHARED_KEYS, registerKeys,
  type KeyDef, type KeyRow, type Keys, type KeysOptions, type KeysTestHook, type SharedKey, type SharedKeyId,
} from './keys';
export {
  TOOLS, buildAppBar, mountAppShell,
  type AppBarParts, type AppShell, type AppShellOptions, type ShellKey, type ShellPanelOptions, type ShellPart, type ShellPiece, type ShellSide, type ShellTab, type ShellTestHook,
  type ShellView, type ToolId, type ToolInfo,
} from './shell';
export {
  LOADING_DELAY_MS, clockLostNotice, loadingLine, noMidiDevicesCard, noWebMidiCard, noticeBar, nothingComingInNotice, showNotice, stateCard,
  storageNearlyFullNotice, unpluggedNotice,
  type LoadingLine, type LoadingTimer, type Notice, type NoticeBar, type NoticeKind, type NoticeReading, type StateButton, type StateCard,
  type ShowNoticeOptions, type StateAction, type StateCardContent, type StateCardReading, type StateLink, type StateTextLink,
} from './states';
export * from './storage';
export { EditableRoll, type RollMerge, type RollOptions, type RollTool } from './roll/editable';
export { applyEdits, nudgeEdits, rollKeyAction, type NudgeKind, type NudgeTotal, type RollKeyAction } from './roll/keys';
export {
  barEdgeNear, drawSpan, loopFromDrag, moveDelta, moveLoopEdge, notesWord, resizeEnds, velBarAt, velFromY, velocityLine,
  type RollEdit,
} from './roll/edit';
export {
  ROLL_GRIDS, barAt, barRange, bbt, gridTicks, isBlackKey, noteAt, noteName, noteRect, notesAtLabel, notesInBox, rollBars,
  rollLanes, rowName, snapTo, tickToX, xToTick,
  type DrumNamer, type RollBar, type RollData, type RollLane, type RollLayout, type RollMeter, type RollNote, type RollRect,
} from './roll/model';
