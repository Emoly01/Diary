import type { Sticker } from '../data/pages';

/** One change to one sticker. `before` is null when it was added, `after` when it was removed. */
export type StickerChange = { id: string; before: Sticker | null; after: Sticker | null; at: number };

export type StickerHistory = { done: StickerChange[]; undone: StickerChange[] };

export const emptyHistory = (): StickerHistory => ({ done: [], undone: [] });

const MAX_STEPS = 100;
/** Key presses this close together on one sticker undo as one step. */
const JOIN_MS = 700;

export function record(h: StickerHistory, change: StickerChange): StickerHistory {
  const last = h.done[h.done.length - 1];
  if (last && last.id === change.id && last.before && last.after && change.before && change.after && change.at - last.at < JOIN_MS) {
    return { done: [...h.done.slice(0, -1), { ...change, before: last.before }], undone: [] };
  }
  return { done: [...h.done, change].slice(-MAX_STEPS), undone: [] };
}

const put = (stickers: Sticker[], id: string, s: Sticker | null) => {
  const at = stickers.findIndex((x) => x.id === id);
  if (!s) return stickers.filter((x) => x.id !== id);
  return at < 0 ? [...stickers, s] : stickers.map((x) => (x.id === id ? s : x));
};

/** Only the changed sticker is put back, so a photo filed in the meantime stays. */
export function undo(h: StickerHistory, stickers: Sticker[]): { history: StickerHistory; stickers: Sticker[]; id: string } | null {
  const c = h.done[h.done.length - 1];
  if (!c) return null;
  return { history: { done: h.done.slice(0, -1), undone: [...h.undone, c] }, stickers: put(stickers, c.id, c.before), id: c.id };
}

export function redo(h: StickerHistory, stickers: Sticker[]): { history: StickerHistory; stickers: Sticker[]; id: string } | null {
  const c = h.undone[h.undone.length - 1];
  if (!c) return null;
  // `at: 0` keeps the next key press from joining a step that was redone.
  return { history: { done: [...h.done, { ...c, at: 0 }], undone: h.undone.slice(0, -1) }, stickers: put(stickers, c.id, c.after), id: c.id };
}
