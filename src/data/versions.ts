import { useEffect, useState } from 'react';
import {
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
  type DocumentData,
  type WriteBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { countWords, LAYOUT, pageFromData, plainTextOf, type Page, type PageContent, type Sticker } from './pages';
import { pageDoc, photoDoc, scrapsCol, versionDoc, versionsCol } from './paths';

// Saving a page replaces the whole document, and a save made offline lands
// blindly when the connection returns: there's no moment to ask "has this
// changed?". So every save also writes the same words to a version document
// that only this sitting writes to, in the same batch. Whichever device
// lands last, the other's version is still there. Each version names the one
// it grew from; one the page didn't grow from was written somewhere else.

/** A version as it was at one moment: the same id is written again as the sitting goes on. */
export type VersionRef = { id: string; editedAt: number };

export type PageVersion = PageContent &
  VersionRef & {
    day: string;
    plainText: string;
    wordCount: number;
    /** What it grew from; null for a page begun from nothing. */
    base: VersionRef | null;
    /** Kept from a page saved before versions existed: its own past is unknown. */
    adopted: boolean;
    /** Written elsewhere, and the owner has decided about it. */
    settled: boolean;
    /** Every photo that was on the page during this version, even if taken off again. */
    photoIds: string[];
  };

export type VersionWrite = VersionRef & {
  content: PageContent;
  base: VersionRef | null;
  photoIds: string[];
  adopted?: boolean;
};

export const newVersionId = (day: string) => `${day}_${crypto.randomUUID()}`;

export const photoRefs = (stickers: Sticker[]) => stickers.filter((s) => s.kind === 'photo').map((s) => s.ref);

/** The version that keeps a page saved before versions existed. The id is fixed, so keeping it twice adds nothing. */
export function adoptedVersion(page: Page): VersionWrite {
  const { title, body, mood, stickers, scrapIds } = page;
  return {
    id: `${page.day}_was_${page.editedAt}`,
    editedAt: page.editedAt,
    content: { title, body, mood, stickers, scrapIds },
    base: null,
    photoIds: photoRefs(stickers),
    adopted: true,
  };
}

export function putVersion(batch: WriteBatch, uid: string, day: string, v: VersionWrite): void {
  const plainText = plainTextOf(v.content.body);
  batch.set(versionDoc(uid, v.id), {
    day,
    title: v.content.title,
    body: v.content.body,
    plainText,
    mood: v.content.mood,
    stickers: v.content.stickers,
    layout: LAYOUT,
    scrapIds: v.content.scrapIds,
    wordCount: countWords(plainText),
    editedAt: v.editedAt,
    base: v.base,
    photoIds: v.photoIds,
    ...(v.adopted && { adopted: true }),
    savedAt: serverTimestamp(),
  });
}

function isRef(v: unknown): v is VersionRef {
  const r = v as VersionRef;
  return !!r && typeof r.id === 'string' && typeof r.editedAt === 'number';
}

export function versionFromData(id: string, d: DocumentData): PageVersion | null {
  if (typeof d.day !== 'string' || !d.body || typeof d.editedAt !== 'number') return null;
  const { title, body, mood, stickers, scrapIds } = pageFromData(d.day, d);
  const plainText = plainTextOf(body);
  return {
    id,
    day: d.day,
    title,
    body,
    mood,
    stickers,
    scrapIds,
    plainText,
    wordCount: countWords(plainText),
    editedAt: d.editedAt,
    base: isRef(d.base) ? { id: d.base.id, editedAt: d.base.editedAt } : null,
    adopted: d.adopted === true,
    settled: d.settled === true,
    photoIds: Array.isArray(d.photoIds) ? d.photoIds.filter((x: unknown) => typeof x === 'string') : photoRefs(stickers),
  };
}

const VERSION_MS = 10 * 60 * 1000;

/**
 * Whether the next edit starts a new version instead of rewriting this one:
 * every ten minutes, or at once when a good part of the words has gone.
 */
export function startsNewVersion(current: { startedAt: number; mostWords: number }, words: number, now: number): boolean {
  if (now - current.startedAt >= VERSION_MS) return true;
  return current.mostWords - words >= Math.max(25, current.mostWords * 0.2);
}

/**
 * Versions the page didn't grow from: words written on another device that
 * this page then replaced. Walks back from the page's own version.
 */
export function strayVersions(current: VersionRef | null, versions: PageVersion[]): PageVersion[] {
  if (!current) return []; // last saved by a copy of the app that keeps no versions
  const byId = new Map(versions.map((v) => [v.id, v]));
  const included = new Map<string, number>();
  // Where the trail ends because the past was tidied away or never kept,
  // anything older than that is taken as part of it.
  let horizon = -Infinity;
  let ref: VersionRef | null = current;
  while (ref && !included.has(ref.id)) {
    included.set(ref.id, ref.editedAt);
    const v: PageVersion | undefined = byId.get(ref.id);
    if (!v || v.adopted) horizon = ref.editedAt;
    ref = v?.base ?? null;
  }
  return versions.filter((v) => !v.settled && v.id !== current.id && v.editedAt > (included.get(v.id) ?? horizon));
}

/** The same page to look at: title, words, mood and stickers. */
export function sameContent(a: PageContent, b: PageContent): boolean {
  return stable([a.title, a.body, a.mood, a.stickers]) === stable([b.title, b.body, b.mood, b.stickers]);
}

/** JSON with its keys in order: Firestore doesn't keep the order they were written in. */
export function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  );
}

const MAX_VERSIONS = 30;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** Versions old enough to let go: past the newest 30, or a month old. Never the page's own, never an unsettled stray. */
export function versionsToDrop(current: VersionRef | null, versions: PageVersion[], now: number): PageVersion[] {
  if (!current) return [];
  const keep = new Set([current.id, ...strayVersions(current, versions).map((v) => v.id)]);
  return [...versions]
    .sort((a, b) => b.editedAt - a.editedAt)
    .filter((v, i) => !keep.has(v.id) && (i >= MAX_VERSIONS || now - v.editedAt > MAX_AGE_MS));
}

/** Photos only the dropped versions still remember. */
export function photosToDrop(dropped: PageVersion[], kept: PageVersion[], page: PageContent, scrapPhotoIds: string[]): string[] {
  const used = new Set([...kept.flatMap((v) => v.photoIds), ...photoRefs(page.stickers), ...scrapPhotoIds]);
  return [...new Set(dropped.flatMap((v) => v.photoIds))].filter((id) => !used.has(id));
}

/**
 * Lets old versions of a page go, with the photos nothing else uses. `all`
 * keeps only what's on the page now. Works from the server's list, so it
 * needs a connection.
 */
export async function dropVersions(uid: string, day: string, all = false): Promise<void> {
  const [pageSnap, versionSnap, scrapSnap] = await Promise.all([
    getDocFromServer(pageDoc(uid, day)),
    getDocsFromServer(query(versionsCol(uid), where('day', '==', day))),
    getDocsFromServer(query(scrapsCol(uid), where('pageDay', '==', day))),
  ]);
  const data = pageSnap.data();
  if (!data) return;
  const page = pageFromData(day, data);
  const current = page.version ? { id: page.version, editedAt: page.editedAt } : null;
  const versions = versionSnap.docs.map((d) => versionFromData(d.id, d.data())).filter((v): v is PageVersion => v !== null);
  const dropped = all ? versions.filter((v) => v.id !== current?.id) : versionsToDrop(current, versions, Date.now());
  const kept = versions.filter((v) => !dropped.includes(v));
  const scrapPhotos = scrapSnap.docs.map((d) => d.get('photoId')).filter((x): x is string => typeof x === 'string');
  // Forgetting everything also forgets photos taken off during the current version.
  const photos = all ? photosToDrop(versions, [], page, scrapPhotos) : photosToDrop(dropped, kept, page, scrapPhotos);
  const refs = [...photos.map((id) => photoDoc(uid, id)), ...dropped.map((v) => versionDoc(uid, v.id))];
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + 400)) batch.delete(ref);
    await batch.commit();
  }
  if (all && current) {
    const batch = writeBatch(db);
    batch.set(versionDoc(uid, current.id), { photoIds: photoRefs(page.stickers) }, { merge: true });
    await batch.commit();
  }
}

/** Marks a version written elsewhere as decided about. */
export function settleVersion(uid: string, id: string): Promise<void> {
  const batch = writeBatch(db);
  batch.set(versionDoc(uid, id), { settled: true }, { merge: true });
  return batch.commit();
}

/** A page's versions, newest first. */
export function useVersions(uid: string, day: string): PageVersion[] {
  const [versions, setVersions] = useState<PageVersion[]>([]);
  useEffect(
    () =>
      onSnapshot(
        query(versionsCol(uid), where('day', '==', day)),
        (snap) => {
          const list = snap.docs.map((d) => versionFromData(d.id, d.data())).filter((v): v is PageVersion => v !== null);
          list.sort((a, b) => b.editedAt - a.editedAt);
          setVersions(list);
        },
        (err) => console.error(err),
      ),
    [uid, day],
  );
  return versions;
}
