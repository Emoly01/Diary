import { collection, getDocFromServer, getDocsFromServer, Timestamp, writeBatch, type DocumentData, type WriteBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { isBookDay } from './day';
import { LAYOUT, pageFromData, plainTextOf, type Page } from './pages';
import { customStickerDoc, pageDoc, photoDoc, scrapDoc, settingsDoc, versionDoc } from './paths';
import { adoptedVersion, newVersionId, photoRefs, putVersion, sameContent, versionFromData } from './versions';

/** Documents by id, without the id inside. */
export type Docs = Map<string, DocumentData>;
export type Book = { settings: DocumentData | null; pages: Docs; scraps: Docs; photos: Docs; customStickers: Docs; versions: Docs };

const LISTS = ['pages', 'scraps', 'photos', 'customStickers', 'versions'] as const;

export class RestoreError extends Error {}

const DATES = ['createdAt', 'updatedAt', 'capturedAt', 'savedAt', 'lastCopiedAt'];

/** An exported document as Firestore keeps it: its dates are Timestamps again. */
function revive({ id: _id, ...raw }: DocumentData): DocumentData {
  for (const key of DATES) {
    if (typeof raw[key] !== 'string') continue;
    const ms = Date.parse(raw[key]);
    raw[key] = Number.isNaN(ms) ? null : Timestamp.fromMillis(ms);
  }
  return raw;
}

const GOOD: Record<(typeof LISTS)[number], (id: string, d: DocumentData) => boolean> = {
  pages: (id, d) => isBookDay(id) && !!d.body && typeof d.body === 'object',
  scraps: (_id, d) => typeof d.text === 'string' && typeof d.day === 'string',
  photos: (_id, d) => typeof d.data === 'string',
  customStickers: (_id, d) => typeof d.photoId === 'string',
  versions: (id, d) => versionFromData(id, d) !== null,
};

/** Reads a file made by "Copy out the whole book". Refuses anything else, whole: a half-read copy would look complete. */
export function parseCopy(text: string): Book {
  let file: Record<string, unknown>;
  try {
    file = JSON.parse(text);
  } catch {
    throw new RestoreError('That file can’t be read. It may be cut short, or not a copy of the book.');
  }
  if (!file || file.app !== 'Daybook') throw new RestoreError('That isn’t a copy of a Daybook.');
  if (file.version !== 1 && file.version !== 2) throw new RestoreError('That copy was made by a newer Daybook. Reload the app and try again.');
  const book: Book = {
    settings: file.settings && typeof file.settings === 'object' ? revive(file.settings as DocumentData) : null,
    pages: new Map(),
    scraps: new Map(),
    photos: new Map(),
    customStickers: new Map(),
    versions: new Map(),
  };
  for (const name of LISTS) {
    // The first copies had no versions, and the earliest no stickers of your own.
    const rows = file[name] ?? (name === 'versions' || name === 'customStickers' ? [] : null);
    if (!Array.isArray(rows)) throw new RestoreError('That copy is missing part of the book.');
    for (const row of rows) {
      const id = (row as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !id || id === '.' || id === '..' || id.includes('/') || !GOOD[name](id, row)) {
        throw new RestoreError('That copy is damaged, so nothing was copied in.');
      }
      book[name].set(id, revive(row));
    }
  }
  return book;
}

/** The book as the server has it. Throws without a connection: a guess here could copy in the wrong things. */
export async function readBook(uid: string): Promise<Book> {
  const col = async (name: string): Promise<Docs> =>
    new Map((await getDocsFromServer(collection(db, 'users', uid, name))).docs.map((d) => [d.id, d.data()]));
  const [settings, pages, scraps, photos, customStickers, versions] = await Promise.all([
    getDocFromServer(settingsDoc(uid)),
    ...LISTS.map(col),
  ] as const);
  return { settings: settings.data() ?? null, pages, scraps, photos, customStickers, versions } as Book;
}

export type RestorePlan = {
  newPages: string[];
  /** Pages in both, with different words, mood or stickers. */
  changedPages: string[];
  samePages: number;
  newScraps: string[];
  newStickers: string[];
  newVersions: string[];
};

const missing = (copy: Docs, book: Docs) => [...copy.keys()].filter((id) => !book.has(id));

export function planRestore(copy: Book, book: Book): RestorePlan {
  const both = [...copy.pages.keys()].filter((d) => book.pages.has(d));
  const changedPages = both.filter((d) => !sameContent(pageFromData(d, copy.pages.get(d)!), pageFromData(d, book.pages.get(d)!)));
  return {
    newPages: missing(copy.pages, book.pages).sort(),
    changedPages: changedPages.sort(),
    samePages: both.length - changedPages.length,
    newScraps: missing(copy.scraps, book.scraps),
    newStickers: missing(copy.customStickers, book.customStickers),
    newVersions: missing(copy.versions, book.versions),
  };
}

/** Where each scrap belongs once the pages are in: on a page only if that page lists it. */
export function scrapHomes(copy: Book, book: Book, pagesFromCopy: string[]): { id: string; pageDay: string | null; isNew: boolean }[] {
  const pages = new Map(book.pages);
  for (const day of pagesFromCopy) pages.set(day, copy.pages.get(day)!);
  const home = new Map<string, string>();
  for (const [day, p] of pages) for (const id of pageFromData(day, p).scrapIds) home.set(id, day);
  const touched = new Set(pagesFromCopy);
  const out: { id: string; pageDay: string | null; isNew: boolean }[] = [];
  for (const id of missing(copy.scraps, book.scraps)) out.push({ id, pageDay: home.get(id) ?? null, isNew: true });
  for (const [id, s] of book.scraps) {
    const now = typeof s.pageDay === 'string' ? s.pageDay : null;
    const next = home.get(id) ?? null;
    // Leave scraps alone unless a page that's coming in has a say.
    if (now !== next && ((now && touched.has(now)) || (next && touched.has(next)))) out.push({ id, pageDay: next, isNew: false });
  }
  return out;
}

type Write = { size: number; ops: number; put: (batch: WriteBatch) => void };

/** Firestore takes about 10 MiB per batch; stay well under it. */
const BATCH_BYTES = 4_000_000;

/**
 * Copies the book in: everything it lacks and, with `replace`, the copy's
 * version of pages that differ (the page as it was stays in its versions).
 * Pictures go first and pages last, so if it stops halfway nothing points at
 * something missing, and running it again picks up the rest.
 */
export async function restoreBook(
  uid: string,
  copy: Book,
  book: Book,
  plan: RestorePlan,
  replace: boolean,
  onProgress: (done: number, total: number) => void,
): Promise<void> {
  const writes: Write[] = [];
  const pagesFromCopy = [...plan.newPages, ...(replace ? plan.changedPages : [])];

  // Photos something will show. A copy can hold ones since taken off every page.
  const wanted = new Set<string>();
  const wantFrom = (b: Book, pages: Iterable<string>, scraps: Iterable<string>, stickers: Iterable<string>, versions: Iterable<string>) => {
    for (const d of pages) for (const s of pageFromData(d, b.pages.get(d)!).stickers) if (s.kind === 'photo' || s.kind === 'custom') wanted.add(s.ref);
    for (const id of scraps) if (typeof b.scraps.get(id)!.photoId === 'string') wanted.add(b.scraps.get(id)!.photoId);
    for (const id of stickers) wanted.add(b.customStickers.get(id)!.photoId);
    for (const id of versions) {
      const v = versionFromData(id, b.versions.get(id)!);
      for (const p of v?.photoIds ?? []) wanted.add(p);
      for (const s of v?.stickers ?? []) if (s.kind === 'custom') wanted.add(s.ref);
    }
  };
  wantFrom(copy, pagesFromCopy, plan.newScraps, plan.newStickers, plan.newVersions);
  wantFrom(book, book.pages.keys(), book.scraps.keys(), book.customStickers.keys(), book.versions.keys());

  for (const id of missing(copy.photos, book.photos)) {
    const d = copy.photos.get(id)!;
    if (wanted.has(id)) writes.push({ size: d.data.length, ops: 1, put: (b) => b.set(photoDoc(uid, id), d) });
  }
  const plain = (d: DocumentData, put: Write['put']) => writes.push({ size: JSON.stringify(d).length, ops: 1, put });
  for (const id of plan.newStickers) {
    const d = copy.customStickers.get(id)!;
    plain(d, (b) => b.set(customStickerDoc(uid, id), d));
  }
  for (const id of plan.newVersions) {
    const d = copy.versions.get(id)!;
    plain(d, (b) => b.set(versionDoc(uid, id), d));
  }
  for (const { id, pageDay, isNew } of scrapHomes(copy, book, pagesFromCopy)) {
    if (isNew) {
      const d = { ...copy.scraps.get(id)!, pageDay };
      plain(d, (b) => b.set(scrapDoc(uid, id), d));
    } else {
      writes.push({ size: 100, ops: 1, put: (b) => b.update(scrapDoc(uid, id), { pageDay }) });
    }
  }
  for (const day of plan.newPages) {
    const d = copy.pages.get(day)!;
    plain(d, (b) => b.set(pageDoc(uid, day), d));
  }
  if (replace) {
    for (const day of plan.changedPages) {
      const now = Date.now();
      const old = pageFromData(day, book.pages.get(day)!);
      const next: Page = pageFromData(day, copy.pages.get(day)!);
      const keep = old.version ? null : adoptedVersion(old);
      const id = newVersionId(day);
      const { title, body, mood, stickers, scrapIds } = next;
      const d = {
        ...copy.pages.get(day)!,
        plainText: plainTextOf(body),
        stickers,
        layout: LAYOUT,
        editedAt: now,
        version: id,
      };
      writes.push({
        size: 3 * JSON.stringify(d).length + JSON.stringify(old).length,
        ops: 3,
        put: (b) => {
          if (keep) putVersion(b, uid, day, keep);
          putVersion(b, uid, day, {
            id,
            editedAt: now,
            content: { title, body, mood, stickers, scrapIds },
            base: { id: keep?.id ?? old.version!, editedAt: old.editedAt },
            photoIds: photoRefs(stickers),
          });
          b.set(pageDoc(uid, day), d);
        },
      });
    }
  }

  const settings = restoredSettings(copy.settings, book.settings, book.pages.size === 0);
  if (settings) writes.push({ size: 100, ops: 1, put: (b) => b.set(settingsDoc(uid), settings, { merge: true }) });

  let batch = writeBatch(db);
  let size = 0;
  let ops = 0;
  let done = 0;
  onProgress(0, writes.length);
  for (const [i, w] of writes.entries()) {
    if (ops && (size + w.size > BATCH_BYTES || ops + w.ops > 400)) {
      await batch.commit();
      onProgress((done = i), writes.length);
      batch = writeBatch(db);
      size = 0;
      ops = 0;
    }
    w.put(batch);
    size += w.size;
    ops += w.ops;
  }
  if (ops) await batch.commit();
  if (done < writes.length) onProgress(writes.length, writes.length);
}

/** An empty book takes the copy's settings; any book keeps the earlier of the two first days. */
export function restoredSettings(copy: DocumentData | null, book: DocumentData | null, empty: boolean): DocumentData | null {
  if (!copy) return null;
  const out: DocumentData = {};
  if (empty) for (const key of ['dayStartsAt', 'timezone']) if (typeof copy[key] === 'string' && copy[key] !== book?.[key]) out[key] = copy[key];
  const first = copy.createdAt;
  if (first instanceof Timestamp && !(book?.createdAt instanceof Timestamp && book.createdAt.toMillis() <= first.toMillis())) out.createdAt = first;
  return Object.keys(out).length ? out : null;
}
