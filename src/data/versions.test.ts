import { describe, expect, it, vi } from 'vitest';

vi.mock('../firebase', () => ({ db: {} }));

import { emptyContent, type Sticker } from './pages';
import { photosToDrop, sameContent, startsNewVersion, strayVersions, versionFromData, versionsToDrop, type PageVersion } from './versions';

const v = (id: string, editedAt: number, base: [string, number] | null = null, more: Partial<PageVersion> = {}): PageVersion => ({
  ...emptyContent(),
  id,
  day: '2026-12-23',
  editedAt,
  plainText: '',
  wordCount: 0,
  base: base && { id: base[0], editedAt: base[1] },
  adopted: false,
  settled: false,
  photoIds: [],
  ...more,
});
const ids = (list: PageVersion[]) => list.map((x) => x.id).sort();

describe('strayVersions', () => {
  it('finds none in a straight line', () => {
    expect(strayVersions({ id: 'c', editedAt: 30 }, [v('a', 10), v('b', 20, ['a', 10]), v('c', 30, ['b', 20])])).toEqual([]);
  });
  it('finds the version another device wrote from the same start', () => {
    const list = [v('a', 10), v('desk', 40, ['a', 10]), v('phone', 30, ['a', 10])];
    expect(ids(strayVersions({ id: 'phone', editedAt: 30 }, list))).toEqual(['desk']);
    expect(ids(strayVersions({ id: 'desk', editedAt: 40 }, list))).toEqual(['phone']);
  });
  it('finds a version that went on after this one grew from it', () => {
    expect(ids(strayVersions({ id: 'b', editedAt: 30 }, [v('a', 25), v('b', 30, ['a', 10])]))).toEqual(['a']);
  });
  it('finds two devices that each began the page', () => {
    expect(ids(strayVersions({ id: 'b', editedAt: 12 }, [v('a', 10), v('b', 12)]))).toEqual(['a']);
  });
  it('says nothing about settled ones, or a past that was tidied away', () => {
    expect(strayVersions({ id: 'b', editedAt: 12 }, [v('a', 10, null, { settled: true }), v('b', 12)])).toEqual([]);
    expect(strayVersions({ id: 'c', editedAt: 30 }, [v('a', 10), v('c', 30, ['gone', 20])])).toEqual([]);
    expect(strayVersions({ id: 'c', editedAt: 30 }, [v('a', 10), v('was', 20, null, { adopted: true }), v('c', 30, ['was', 20])])).toEqual([]);
  });
  it('survives a loop, and a page with no version', () => {
    expect(strayVersions({ id: 'a', editedAt: 1 }, [v('a', 1, ['b', 1]), v('b', 1, ['a', 1])])).toEqual([]);
    expect(strayVersions(null, [v('a', 1)])).toEqual([]);
  });
});

describe('startsNewVersion', () => {
  const open = { startedAt: 0, mostWords: 200 };
  it('after ten minutes, or when many words go', () => {
    expect(startsNewVersion(open, 200, 60_000)).toBe(false);
    expect(startsNewVersion(open, 200, 600_000)).toBe(true);
    expect(startsNewVersion(open, 170, 1)).toBe(false);
    expect(startsNewVersion(open, 0, 1)).toBe(true);
    expect(startsNewVersion({ startedAt: 0, mostWords: 10 }, 0, 1)).toBe(false);
  });
});

describe('letting versions go', () => {
  const DAY = 86_400_000;
  it('keeps thirty for a month, the current one, and strays for as long as they wait', () => {
    const now = 100 * DAY;
    const chain = Array.from({ length: 35 }, (_, i) => v(`v${i}`, now - i * 1000, i < 34 ? [`v${i + 1}`, now - (i + 1) * 1000] : null));
    expect(ids(versionsToDrop({ id: 'v0', editedAt: now }, chain, now))).toEqual(['v30', 'v31', 'v32', 'v33', 'v34']);
    const old = [v('cur', DAY, ['a', 5]), v('a', 5), v('stray', 6)];
    expect(ids(versionsToDrop({ id: 'cur', editedAt: DAY }, old, now))).toEqual(['a']);
  });
  it('drops only photos nothing else uses', () => {
    const onPage = { id: 's', kind: 'photo', ref: 'page', x: 0, y: 0, rotation: 0, scale: 1, z: 1 } as Sticker;
    const dropped = [v('a', 1, null, { photoIds: ['page', 'kept', 'scrap', 'orphan'] })];
    const kept = [v('b', 2, null, { photoIds: ['kept'] })];
    expect(photosToDrop(dropped, kept, { ...emptyContent(), stickers: [onPage] }, ['scrap'])).toEqual(['orphan']);
  });
});

it('sameContent ignores the order of keys', () => {
  const a = { ...emptyContent(), body: { type: 'doc', content: [] } };
  const b = { ...emptyContent(), body: { content: [], type: 'doc' } };
  expect(sameContent(a, b)).toBe(true);
  expect(sameContent(a, { ...b, title: 'x' })).toBe(false);
});

it('versionFromData refuses a husk left by a merge', () => {
  expect(versionFromData('x', { settled: true })).toBeNull();
});
