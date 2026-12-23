import { describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase/firestore';

vi.mock('../firebase', () => ({ db: {} }));

import { toJson } from './memory';
import { parseCopy, planRestore, restoredSettings, scrapHomes, type Book } from './restore';
import { copyIsDue, defaultSettings } from './settings';

const body = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const page = (day: string, text: string, scrapIds: string[] = []) => ({ id: day, day, title: '', body: body(text), mood: null, stickers: [], scrapIds, layout: 2, editedAt: 1, createdAt: '2026-10-28T10:00:00.123Z' });
const file = (over: object = {}) =>
  JSON.stringify({ app: 'Daybook', version: 2, settings: null, pages: [], scraps: [], photos: [], customStickers: [], versions: [], ...over });
const scrap = (id: string, pageDay: string | null) => ({ id, text: id, day: '2026-10-28', pageDay, photoId: null });

describe('parseCopy', () => {
  it('turns dates back into what export read', () => {
    const at = Timestamp.fromMillis(1_790_000_000_123);
    const copy = parseCopy(file({ pages: [{ ...page('2026-10-28', 'hi'), createdAt: toJson(at) }] }));
    expect(copy.pages.get('2026-10-28')!.createdAt.toMillis()).toBe(at.toMillis());
    expect(copy.pages.get('2026-10-28')).not.toHaveProperty('id');
  });
  it('reads a first-format copy, with no versions', () => {
    expect(parseCopy(file({ version: 1, versions: undefined })).versions.size).toBe(0);
  });
  it('refuses what it can’t trust, whole', () => {
    for (const bad of ['{"app":', '{}', 'null', file({ version: 3 }), file({ photos: undefined }), file({ pages: [{ id: 'nope' }] }),
      file({ scraps: [{ ...scrap('a/b', null) }] }), file({ pages: [null] })]) {
      expect(() => parseCopy(bad)).toThrow();
    }
  });
});

describe('planRestore', () => {
  it('tells new, same and changed pages apart', () => {
    const copy = parseCopy(file({ pages: [page('2026-10-28', 'same'), page('2026-10-29', 'old words'), page('2026-10-30', 'lost')] }));
    const book = parseCopy(file({ pages: [page('2026-10-28', 'same'), page('2026-10-29', 'new words'), page('2026-10-31', 'since')] }));
    expect(planRestore(copy, book)).toMatchObject({ newPages: ['2026-10-30'], changedPages: ['2026-10-29'], samePages: 1 });
  });
});

describe('scrapHomes', () => {
  const day = '2026-10-29';
  const copy: Book = parseCopy(file({ pages: [page(day, 'old', ['a', 'lost'])], scraps: [scrap('a', day), scrap('lost', day)] }));
  const book: Book = parseCopy(file({ pages: [page(day, 'new', ['b'])], scraps: [scrap('a', null), scrap('b', day), scrap('c', null)] }));
  it('sends a scrap to the pocket when the page kept doesn’t list it', () => {
    expect(scrapHomes(copy, book, [])).toEqual([{ id: 'lost', pageDay: null, isNew: true }]);
  });
  it('follows the copy’s page when that one is used', () => {
    expect(scrapHomes(copy, book, [day])).toEqual([
      { id: 'lost', pageDay: day, isNew: true },
      { id: 'a', pageDay: day, isNew: false },
      { id: 'b', pageDay: null, isNew: false },
    ]);
  });
});

describe('settings', () => {
  const at = (ms: number) => Timestamp.fromMillis(ms);
  it('go into an empty book; a book in use keeps its own but remembers its first day', () => {
    const copy = { dayStartsAt: '05:00', timezone: 'Europe/Berlin', createdAt: at(1) };
    const book = { dayStartsAt: '04:00', timezone: 'Europe/Berlin', createdAt: at(2) };
    expect(restoredSettings(copy, book, true)).toEqual({ dayStartsAt: '05:00', createdAt: at(1) });
    expect(restoredSettings(copy, book, false)).toEqual({ createdAt: at(1) });
    expect(restoredSettings(book, copy, false)).toBeNull();
  });
  it('a copy is due a month after the last one, or after the book began', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    const day = (s: string) => new Date(`${s}T12:00:00Z`);
    expect(copyIsDue(defaultSettings(), now)).toBe(false);
    expect(copyIsDue({ ...defaultSettings(), startedAt: day('2026-10-28') }, now)).toBe(true);
    expect(copyIsDue({ ...defaultSettings(), startedAt: day('2026-10-28'), lastCopiedAt: day('2026-12-01') }, now)).toBe(false);
  });
});
