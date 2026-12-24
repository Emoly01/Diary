import { describe, expect, it } from 'vitest';
import type { Sticker } from '../data/pages';
import { emptyHistory, record, redo, undo } from './history';

const s = (id: string, x = 0): Sticker => ({ id, kind: 'preset', ref: 'moon-1', x, y: 0, rotation: 0, scale: 1, z: 1 });

describe('sticker history', () => {
  it('puts a removed sticker back, and removes it again', () => {
    const h = record(emptyHistory(), { id: 'a', before: s('a'), after: null, at: 1 });
    const back = undo(h, [s('b')])!;
    expect(back.stickers.map((x) => x.id)).toEqual(['b', 'a']);
    expect(redo(back.history, back.stickers)!.stickers.map((x) => x.id)).toEqual(['b']);
  });
  it('leaves stickers that arrived since alone', () => {
    const h = record(emptyHistory(), { id: 'a', before: s('a', 0), after: s('a', 50), at: 1 });
    expect(undo(h, [s('a', 50), s('filed', 9)])!.stickers).toEqual([s('a', 0), s('filed', 9)]);
  });
  it('joins quick key presses into one step, but not slow ones', () => {
    let h = record(emptyHistory(), { id: 'a', before: s('a', 0), after: s('a', 10), at: 1000 });
    h = record(h, { id: 'a', before: s('a', 10), after: s('a', 20), at: 1200 });
    expect(h.done).toHaveLength(1);
    expect(undo(h, [s('a', 20)])!.stickers[0].x).toBe(0);
    expect(record(h, { id: 'a', before: s('a', 20), after: s('a', 30), at: 5000 }).done).toHaveLength(2);
  });
  it('never joins a removal to a move', () => {
    const h = record(emptyHistory(), { id: 'a', before: s('a', 0), after: s('a', 10), at: 1000 });
    expect(record(h, { id: 'a', before: s('a', 10), after: null, at: 1100 }).done).toHaveLength(2);
  });
  it('has nothing to undo when empty, and a new change clears redo', () => {
    expect(undo(emptyHistory(), [])).toBeNull();
    const u = undo(record(emptyHistory(), { id: 'a', before: null, after: s('a'), at: 1 }), [s('a')])!;
    expect(record(u.history, { id: 'b', before: null, after: s('b'), at: 2 }).undone).toEqual([]);
  });
});
