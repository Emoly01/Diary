import { useCallback, useEffect, useRef, useState } from 'react';
import { doc, Timestamp } from 'firebase/firestore';
import { useEditor, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { clearDraft, pickStart, readDraft, writeDraft } from '../data/drafts';
import {
  countWords,
  emptyBody,
  emptyContent,
  plainTextOf,
  savePage,
  usePage,
  type Page,
  type PageContent,
  type SaveExtras,
  type Sticker,
  type StickerKind,
} from '../data/pages';
import {
  adoptedVersion,
  newVersionId,
  photoRefs,
  startsNewVersion,
  type VersionRef,
  type VersionWrite,
} from '../data/versions';
import { photosCol } from '../data/paths';
import type { PreparedPhoto } from '../data/photos';
import type { Scrap } from '../data/scraps';
import { emptyHistory, record, redo, undo, type StickerHistory } from '../stickers/history';
import { bottomZ, clampPosition, newSticker, topZ } from '../stickers/geometry';
import { Illuminated } from './illuminated';

const AUTOSAVE_MS = 1000;

export type SaveStatus =
  | { kind: 'loading' }
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; editedAt: number }
  | { kind: 'error' };

export type PageSession = {
  editor: Editor | null;
  content: PageContent;
  wordCount: number;
  status: SaveStatus;
  /** True while the last save is only on this device. */
  pending: boolean;
  setTitle: (title: string) => void;
  setMood: (mood: PageContent['mood']) => void;
  file: (scrap: Scrap) => void;
  /** The sticker with handles showing, if any. Not saved. */
  selected: string | null;
  select: (id: string | null) => void;
  /** Move a sticker on screen during a gesture, without saving. */
  previewSticker: (s: Sticker) => void;
  /** Keep a sticker's new place, size or angle. */
  commitSticker: (s: Sticker) => void;
  /** `box` is a custom sticker's unscaled size. */
  addSticker: (
    kind: Exclude<StickerKind, 'photo'>,
    ref: string,
    center: { x: number; y: number },
    box?: { w: number; h: number },
  ) => void;
  addPhoto: (photo: PreparedPhoto, center: { x: number; y: number }) => void;
  removeSticker: (id: string) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Take back the last change to a sticker, or make it again. Text has the editor's own undo. */
  undoSticker: () => void;
  redoSticker: () => void;
  forgetUndo: () => void;
  /** Put an earlier version on the page. What's there now stays as a version of its own. */
  bringBack: (v: PageContent & { id: string }, extras: Pick<SaveExtras, 'file' | 'unfile'>) => void;
  /** The version this sitting is writing, if it has written anything. */
  versionId: string | null;
};

/** The version document this sitting writes to. */
type OpenVersion = { id: string; base: VersionRef | null; startedAt: number; mostWords: number; photoIds: Set<string>; flushed: boolean };

/** Where a newly filed photo lands: the right-hand side, cascading down. */
function nextPolaroid(photoId: string, stickers: Sticker[]): Sticker {
  const photos = stickers.filter((s) => s.kind === 'photo').length;
  return clampPosition({
    id: crypto.randomUUID(),
    kind: 'photo',
    ref: photoId,
    x: 380 + (photos % 2) * 37,
    y: 100 + photos * 80,
    rotation: photos % 2 ? 3 : -3,
    scale: 1,
    z: topZ(stickers),
  });
}

/**
 * One open page: the editor, the autosave, and the draft safety net.
 * Every edit is copied to a local draft at once and saved to Firestore a
 * second after typing stops, or immediately when the tab hides or the page
 * closes. On open, a draft newer than the saved page wins.
 */
export function usePageSession(
  uid: string,
  day: string,
  readOnly: boolean,
): PageSession {
  const pageState = usePage(uid, day);
  const [selected, setSelected] = useState<string | null>(null);

  const [content, setContentState] = useState<PageContent>(emptyContent);
  const [wordCount, setWordCount] = useState(0);
  const [status, setStatus] = useState<SaveStatus>({ kind: 'loading' });

  // Refs hold the truth for saving, so timers and unload handlers never see stale state.
  const contentRef = useRef<PageContent>(emptyContent());
  const editedAt = useRef(0); // last local edit
  const shownEditedAt = useRef(0); // version currently on screen
  const dirty = useRef(false);
  const createdAt = useRef<Timestamp | null>(null);
  const loaded = useRef(false);
  const applying = useRef(false);
  const focused = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  // Versions (see versions.ts): the one being written, what it grows from,
  // and a page from before versions existed, to keep with the first save.
  const version = useRef<OpenVersion | null>(null);
  const base = useRef<VersionRef | null>(null);
  const adopt = useRef<VersionWrite | null>(null);
  const shownVersion = useRef<string | null>(null);
  // Whether the live page has reported this sitting's last save back.
  const echoed = useRef(true);

  const history = useRef<StickerHistory>(emptyHistory());
  const [steps, setSteps] = useState({ canUndo: false, canRedo: false });
  const setHistory = useCallback((h: StickerHistory) => {
    history.current = h;
    setSteps({ canUndo: h.done.length > 0, canRedo: h.undone.length > 0 });
  }, []);
  // A sticker as it was before the gesture now moving it.
  const beforeGesture = useRef<Sticker | null>(null);

  const flush = useCallback(
    (extras: SaveExtras = {}) => {
      window.clearTimeout(timer.current);
      const hasExtras = Object.values(extras).some((x) => x.length > 0);
      if (!dirty.current && !hasExtras) return;
      dirty.current = false;
      const at = editedAt.current || Date.now();
      shownEditedAt.current = at;
      createdAt.current ??= Timestamp.now();
      const v = version.current;
      const keep = v ? adopt.current : null;
      let write: VersionWrite | null = null;
      if (v) {
        adopt.current = null;
        v.flushed = true;
        v.mostWords = Math.max(v.mostWords, countWords(plainTextOf(contentRef.current.body)));
        for (const id of photoRefs(contentRef.current.stickers)) v.photoIds.add(id);
        write = { id: v.id, editedAt: at, content: contentRef.current, base: v.base, photoIds: [...v.photoIds] };
        shownVersion.current = v.id;
      }
      echoed.current = false;
      savePage(uid, day, contentRef.current, { editedAt: at, createdAt: createdAt.current, version: write, keep }, extras).catch((err) => {
        console.error(err);
        setStatus({ kind: 'error' });
      });
      setStatus({ kind: 'saved', editedAt: at });
    },
    [uid, day],
  );

  const touch = useCallback(() => {
    // Nothing counts as an edit until the saved page (or draft) is on screen.
    if (!loaded.current) return;
    const now = Date.now();
    const open = version.current;
    const turns = open?.flushed && startsNewVersion(open, countWords(plainTextOf(contentRef.current.body)), now);
    if (!open || turns) {
      if (open) base.current = { id: open.id, editedAt: shownEditedAt.current };
      version.current = { id: newVersionId(day), base: base.current, startedAt: now, mostWords: 0, photoIds: new Set(), flushed: false };
    }
    editedAt.current = now;
    dirty.current = true;
    const { id, base: from } = version.current!;
    writeDraft(uid, day, { ...contentRef.current, editedAt: now, version: { id, base: from } });
    setStatus({ kind: 'saving' });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flush(), AUTOSAVE_MS);
  }, [uid, day, flush]);

  const update = useCallback(
    (patch: Partial<PageContent>) => {
      contentRef.current = { ...contentRef.current, ...patch };
      setContentState(contentRef.current);
      touch();
    },
    [touch],
  );

  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] } }), Illuminated],
    content: emptyBody(),
    editable: false,
    editorProps: { attributes: { class: 'page-body', 'aria-label': 'Page text' } },
    onUpdate: ({ editor: e, transaction }) => {
      // Only real text changes. (Toggling editable also fires "update".)
      if (applying.current || !transaction.docChanged) return;
      const body = e.getJSON();
      contentRef.current = { ...contentRef.current, body };
      setWordCount(countWords(plainTextOf(body)));
      touch();
    },
    onFocus: () => {
      focused.current = true;
    },
  });

  useEffect(() => {
    // `false`: don't emit an update. TipTap does by default, and it would read as an edit.
    editor?.setEditable(!readOnly && status.kind !== 'loading', false);
  }, [editor, readOnly, status.kind]);

  // Show words (saved page, draft or earlier version) without counting it as an edit.
  const show = useCallback(
    ({ title, body, mood, stickers: list, scrapIds }: PageContent, at: number) => {
      if (!editor) return;
      contentRef.current = { title, body, mood, stickers: list, scrapIds };
      beforeGesture.current = null;
      setHistory(emptyHistory());
      setContentState(contentRef.current);
      applying.current = true;
      // Kept out of the editor's undo, or Ctrl+Z on a page just opened would empty it.
      editor.chain().setMeta('addToHistory', false).setContent(body as JSONContent, { emitUpdate: false }).run();
      applying.current = false;
      shownEditedAt.current = at;
      setWordCount(countWords(plainTextOf(body)));
    },
    [editor, setHistory],
  );

  // The next edit starts a version that grows from this saved page.
  const growFrom = useCallback((page: Page | null) => {
    version.current = null;
    adopt.current = page && !page.version ? adoptedVersion(page) : null;
    base.current = adopt.current
      ? { id: adopt.current.id, editedAt: adopt.current.editedAt }
      : page?.version
        ? { id: page.version, editedAt: page.editedAt }
        : null;
    shownVersion.current = page?.version ?? null;
    echoed.current = true;
  }, []);

  useEffect(() => {
    if (pageState.status !== 'ready' || !editor) return;
    const page = pageState.page;
    if (page?.createdAt) createdAt.current ??= page.createdAt;
    const draft = readDraft(uid, day);

    if (!loaded.current) {
      loaded.current = true;
      const start = pickStart(page, draft);
      growFrom(page);
      if (start.from === 'draft' && draft) {
        show(draft, draft.editedAt);
        // Not saved yet: save it now, as the version it was being written as.
        // Its base may not be the page as it is now, which is how a clash shows.
        version.current = {
          id: draft.version?.id ?? newVersionId(day),
          base: draft.version ? draft.version.base : base.current,
          startedAt: Date.now(),
          mostWords: 0,
          photoIds: new Set(),
          flushed: false,
        };
        editedAt.current = draft.editedAt;
        dirty.current = true;
        flush();
      } else {
        show(page ?? emptyContent(), start.editedAt);
        setStatus(page ? { kind: 'saved', editedAt: page.editedAt } : { kind: 'idle' });
        // Saved before layout 2: keep the converted stickers, once, at the desk.
        if (page?.migrated && !readOnly) {
          editedAt.current = page.editedAt;
          dirty.current = true;
          flush();
        }
      }
      return;
    }

    if (page && page.editedAt === shownEditedAt.current && page.version === shownVersion.current) echoed.current = true;

    // The saved page has caught up with the draft: the draft has done its job.
    // (Firestore records the write in its offline store before it reports it here.)
    if (page && draft && page.editedAt >= draft.editedAt) clearDraft(uid, day);

    // Another tab or device has replaced the page, while nothing is unsaved here.
    // A device that was offline can land words with an older time, so once our
    // own save has been seen, any other version counts.
    const replaced = page && (page.editedAt > shownEditedAt.current || (echoed.current && page.version !== shownVersion.current));
    if (page && !dirty.current && replaced) {
      show(page, page.editedAt);
      growFrom(page);
      setStatus({ kind: 'saved', editedAt: page.editedAt });
    }
  }, [pageState, editor, uid, day, readOnly, show, growFrom, flush]);

  // Save at once when the tab hides or the page goes away.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    const onPageHide = () => flush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      flush();
    };
  }, [flush]);

  const setTitle = useCallback((title: string) => update({ title }), [update]);
  const setMood = useCallback((mood: PageContent['mood']) => update({ mood }), [update]);

  const file = useCallback(
    (scrap: Scrap) => {
      if (!editor || readOnly || contentRef.current.scrapIds.includes(scrap.id)) return;
      const paragraphs = scrap.text
        .split(/\n+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
      if (paragraphs.length) {
        // At the cursor if the owner has been writing, else at the end.
        const chain = editor.chain();
        (focused.current ? chain.focus() : chain.focus('end')).insertContent(paragraphs).run();
      }
      const { stickers, scrapIds } = contentRef.current;
      update({
        stickers: scrap.photoId ? [...stickers, nextPolaroid(scrap.photoId, stickers)] : stickers,
        scrapIds: [...scrapIds, scrap.id],
      });
      // Filing saves straight away, with the scrap marked filed in the same batch.
      flush({ file: [scrap.id] });
    },
    [editor, readOnly, update, flush],
  );

  const stickers = () => contentRef.current.stickers;
  const replace = (s: Sticker) => stickers().map((x) => (x.id === s.id ? s : x));

  /** Change one sticker (null: it wasn't there, or it goes), so that it can be taken back. */
  const change = useCallback(
    (id: string, before: Sticker | null, after: Sticker | null) => {
      const rest = stickers();
      const next = !after ? rest.filter((x) => x.id !== id) : before ? replace(after) : [...rest, after];
      setHistory(record(history.current, { id, before, after, at: Date.now() }));
      update({ stickers: next });
    },
    [setHistory, update],
  );

  const previewSticker = useCallback((s: Sticker) => {
    if (beforeGesture.current?.id !== s.id) beforeGesture.current = stickers().find((x) => x.id === s.id) ?? null;
    contentRef.current = { ...contentRef.current, stickers: replace(clampPosition(s)) };
    setContentState(contentRef.current);
  }, []);

  const commitSticker = useCallback(
    (s: Sticker) => {
      const before = beforeGesture.current?.id === s.id ? beforeGesture.current : (stickers().find((x) => x.id === s.id) ?? null);
      beforeGesture.current = null;
      // Gone meanwhile: another device's version landed mid-drag.
      if (before && stickers().some((x) => x.id === s.id)) change(s.id, before, clampPosition(s));
    },
    [change],
  );

  const addSticker = useCallback(
    (kind: Exclude<StickerKind, 'photo'>, ref: string, center: { x: number; y: number }, box?: { w: number; h: number }) => {
      if (readOnly) return;
      const s = newSticker(kind, ref, center, stickers(), Math.random, box);
      change(s.id, null, s);
      setSelected(s.id);
    },
    [readOnly, change],
  );

  const addPhoto = useCallback(
    (photo: PreparedPhoto, center: { x: number; y: number }) => {
      if (readOnly) return;
      const id = doc(photosCol(uid)).id;
      const s = newSticker('photo', id, center, stickers());
      change(s.id, null, s);
      setSelected(s.id);
      // The photo and the sticker that shows it land in one batch.
      flush({ addPhotos: [{ id, photo }] });
    },
    [readOnly, uid, change, flush],
  );

  const removeSticker = useCallback(
    (id: string) => {
      const gone = stickers().find((s) => s.id === id);
      if (!gone) return;
      // A photo's picture stays in the book: undo and earlier versions show it.
      // It goes when the last version that had it does (dropVersions).
      change(id, gone, null);
      setSelected(null);
    },
    [change],
  );

  const restack = useCallback(
    (id: string, z: (all: Sticker[]) => number) => {
      const s = stickers().find((x) => x.id === id);
      if (s) change(id, s, { ...s, z: z(stickers().filter((x) => x.id !== id)) });
    },
    [change],
  );
  const bringToFront = useCallback((id: string) => restack(id, topZ), [restack]);
  const sendToBack = useCallback((id: string) => restack(id, bottomZ), [restack]);

  const step = useCallback(
    (go: typeof undo) => {
      if (readOnly) return;
      const r = go(history.current, stickers());
      if (!r) return;
      beforeGesture.current = null;
      setHistory(r.history);
      update({ stickers: r.stickers });
      setSelected(r.stickers.some((s) => s.id === r.id) ? r.id : null);
    },
    [readOnly, setHistory, update],
  );
  const undoSticker = useCallback(() => step(undo), [step]);
  const redoSticker = useCallback(() => step(redo), [step]);
  const forgetUndo = useCallback(() => {
    setHistory(emptyHistory());
    // Photos taken off are gone for good now, so this version stops counting them.
    version.current?.photoIds.clear();
  }, [setHistory]);

  const bringBack = useCallback(
    (v: PageContent & { id: string }, extras: Pick<SaveExtras, 'file' | 'unfile'>) => {
      if (readOnly || !loaded.current) return;
      flush();
      // What's on the page now closes as its own version, and the one brought back grows from it.
      const open = version.current;
      if (open) base.current = { id: open.id, editedAt: shownEditedAt.current };
      version.current = null;
      show(v, shownEditedAt.current);
      setSelected(null);
      touch();
      flush({ ...extras, settle: [v.id] });
    },
    [readOnly, flush, show, touch],
  );

  const pending = pageState.status === 'ready' && pageState.pending;
  return {
    editor,
    content,
    wordCount,
    status,
    pending,
    setTitle,
    setMood,
    file,
    selected,
    select: setSelected,
    previewSticker,
    commitSticker,
    addSticker,
    addPhoto,
    removeSticker,
    bringToFront,
    sendToBack,
    ...steps,
    undoSticker,
    redoSticker,
    forgetUndo,
    bringBack,
    versionId: version.current?.id ?? null,
  };
}
