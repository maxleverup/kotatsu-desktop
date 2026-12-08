// src/shortcuts.ts — TypeScript / reader inputs and scroll geometry / WebView2
export const shortcutLabels = {
  nextChapter: 'Chương sau', prevChapter: 'Chương trước', nextPage: 'Trang sau', prevPage: 'Trang trước',
  scrollDown: 'Cuộn xuống', scrollUp: 'Cuộn lên', toggleHud: 'Ẩn hoặc hiện thanh đọc',
  toggleChapters: 'Danh sách chương', toggleSettings: 'Thiết lập đọc', toggleBookmark: 'Đánh dấu trang',
  toggleFullscreen: 'Toàn màn hình', toggleErase: 'Chế độ tẩy ảnh', zoomIn: 'Phóng to', zoomOut: 'Thu nhỏ',
  fitToggle: 'Đổi cách vừa ảnh', back: 'Quay lại',
} as const;
export type ShortcutAction = keyof typeof shortcutLabels;
export type ReaderShortcuts = Record<ShortcutAction, string>;
export const shortcutActions = Object.keys(shortcutLabels) as ShortcutAction[];
export const defaultShortcuts: Readonly<ReaderShortcuts> = Object.freeze({
  nextChapter: 'BracketRight', prevChapter: 'BracketLeft', nextPage: 'ArrowRight', prevPage: 'ArrowLeft',
  scrollDown: 'PageDown', scrollUp: 'PageUp', toggleHud: 'KeyH', toggleChapters: 'KeyC',
  toggleSettings: 'KeyS', toggleBookmark: 'KeyB', toggleFullscreen: 'KeyF', toggleErase: 'KeyE',
  zoomIn: 'Equal', zoomOut: 'Minus', fitToggle: 'KeyW', back: 'Escape',
});
const validCode = /^(?:Key[A-Z]|Digit[0-9]|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal)|Arrow(?:Left|Right|Up|Down)|Escape|Space|Home|End|PageUp|PageDown|Backspace|Delete|Bracket(?:Left|Right)|Equal|Minus|Comma|Period|Slash|Backslash|Semicolon|Quote|Backquote|F(?:[2-4]|[6-9]))$/;
const mods = ['Ctrl', 'Alt', 'Shift'] as const;
function normalizeCombo(combo: string): string | null {
  if (!combo) return '';
  const parts = combo.split('+'), code = parts.pop()!;
  if (!validCode.test(code) || new Set(parts).size !== parts.length || parts.some(p => !mods.some(m => m === p))) return null;
  if ((parts.includes('Alt') && ['F4', 'ArrowLeft', 'ArrowRight', 'Space', 'Escape'].includes(code)) ||
      (parts.includes('Ctrl') && ['KeyL', 'KeyR', 'KeyW', 'KeyT', 'KeyN', 'Escape'].includes(code))) return null;
  return [...mods.filter(m => parts.includes(m)),code].join('+');
}
export function eventToCombo(e: Pick<KeyboardEvent, 'code'|'ctrlKey'|'altKey'|'shiftKey'|'metaKey'> & {isComposing?: boolean}): string | null {
  if (!e.code || e.metaKey || e.isComposing) return null;
  return normalizeCombo([e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code].filter(Boolean).join('+'));
}
const keycaps: Record<string,string> = {
  ArrowLeft:'←', ArrowRight:'→', ArrowUp:'↑', ArrowDown:'↓', BracketLeft:'[', BracketRight:']',
  Equal:'=', Minus:'−', Escape:'Esc', Space:'Space', PageDown:'PgDn', PageUp:'PgUp',
  Backspace:'Backspace', Delete:'Del', Comma:',', Period:'.', Slash:'/', Backslash:'\\', Semicolon:';', Quote:"'", Backquote:'`',
};
export function formatShortcut(combo: string, unassignedLabel = 'Chưa gán'): string {
  if (!combo) return unassignedLabel;
  return combo.split('+').map(key => keycaps[key] ?? key.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ')).join(' + ');
}
export function sanitizeShortcuts(raw: unknown): ReaderShortcuts {
  const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string,unknown> : {};
  const result = {} as ReaderShortcuts, used = new Set<string>();
  for (const action of shortcutActions) {
    const value = values[action];
    const combo = typeof value === 'string' && value.length < 60 ? normalizeCombo(value) : null;
    if (combo === null) continue;
    result[action] = used.has(combo) ? '' : combo;
    if (combo) used.add(combo);
  }
  for (const action of shortcutActions) {
    if (result[action] !== undefined) continue;
    const combo = defaultShortcuts[action];
    result[action] = used.has(combo) ? '' : combo;
    if (result[action]) used.add(combo);
  }
  return result;
}
const finite = (n: number) => Number.isFinite(n) ? n : 0;
const clamp01 = (n: number) => Math.min(1, Math.max(0, finite(n)));
const span = (height: number, viewport: number) => Math.max(0, finite(height) - Math.max(0, finite(viewport)));
export const formatPercent3 = (ratio: number) => `${(clamp01(ratio) * 100).toFixed(3)}%`;
export function calcWebtoonChapterProgress(scrollTop: number, segTop: number, segHeight: number, viewHeight: number): number {
  const distance = span(segHeight, viewHeight);
  return distance ? clamp01((finite(scrollTop) - finite(segTop)) / distance) : 0;
}
export function calcWebtoonTargetScroll(ratio: number, segTop: number, segHeight: number, viewHeight: number): number {
  return Math.max(0, finite(segTop)) + clamp01(ratio) * span(segHeight, viewHeight);
}
