import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import AppHeader from '../components/AppHeader';
import { TrashIcon } from '../components/Icons';
import SlideOver from '../components/SlideOver';
import { useOwner } from '../auth/AuthProvider';
import { bookDay, formatClock, formatDayLong, isBookDay } from '../data/day';
import { PAGE_WIDTH, usePage } from '../data/pages';
import type { Scrap } from '../data/scraps';
import { usePageScraps, useTrayScraps } from '../data/scraps';
import { useSettings } from '../data/settings';
import Book, { BookTabs, Ribbon } from '../desk/Book';
import DeskPage from '../desk/DeskPage';
import EditorToolbar from '../desk/EditorToolbar';
import OnThisDay from '../desk/OnThisDay';
import PhoneSheet from '../desk/PhoneSheet';
import PocketPage from '../desk/PocketPage';
import { usePageSession } from '../desk/usePageSession';
import Versions from '../desk/Versions';
import { dropVersions, sameContent, strayVersions, useVersions, versionsToDrop, type PageVersion } from '../data/versions';
import { customBox } from '../stickers/geometry';
import InkwellTray from '../stickers/InkwellTray';
import { stickerLabel } from '../stickers/StickerLayer';
import { useBookStatus } from '../useBookStatus';
import { useLayout } from '../useMediaQuery';
import { useNow } from '../useNow';
import '../components/Shell.css';
import './Desk.css';

/** `/` is today's page; `/day/:day` opens any other day. */
export default function Desk() {
  const { uid } = useOwner();
  const params = useParams();
  const settings = useSettings(uid);
  const today = bookDay(useNow(), settings.dayStartsAt, settings.timezone);

  if (params.day !== undefined && !isBookDay(params.day)) return <Navigate to="/" replace />;
  const day = params.day ?? today;

  // A fresh session per day: at 04:00, "/" rolls over to the new page.
  return (
    <DeskForDay
      key={day}
      uid={uid}
      day={day}
      today={today}
      timezone={settings.timezone}
      startedAt={settings.startedAt}
    />
  );
}

// Room for about this much italic text beside the time on a photo's frame.
const CAPTION_CHARS = 22;

/** A photo's caption from the scrap it came with: its first words and the time it was caught. */
function captionsFrom(scraps: Scrap[], timezone: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of scraps) {
    if (!s.photoId) continue;
    // The first sentence, cut back to whole words that fit.
    let lead = '';
    for (const word of s.text.trim().split(/[.!?\n]/)[0].split(/\s+/).filter(Boolean)) {
      if (lead && lead.length + word.length + 1 > CAPTION_CHARS) break;
      lead = lead ? `${lead} ${word}` : word;
    }
    lead = lead.replace(/[,;:]+$/, '');
    const at = formatClock(s.capturedAt, timezone);
    out[s.photoId] = lead ? `${lead}, ${at}` : at;
  }
  return out;
}

function DeskForDay({
  uid,
  day,
  today,
  timezone,
  startedAt,
}: {
  uid: string;
  day: string;
  today: string;
  timezone: string;
  startedAt: Date | null;
}) {
  const isToday = day === today;
  const layout = useLayout();
  // `?read` (from On this day) opens a page to look at, not to edit.
  const [params] = useSearchParams();
  const reading = params.has('read');
  // On a phone the words are written in the sheet; the decorated page is to look at.
  const [phoneView, setPhoneView] = useState<'write' | 'page'>('write');
  const previewing = layout === 'phone' && phoneView === 'page';
  const readOnly = reading || previewing;
  const status = useBookStatus(uid);
  const unfiled = useTrayScraps(uid);
  const filed = usePageScraps(uid, day);
  const session = usePageSession(uid, day, readOnly);
  const { undoSticker, redoSticker } = session;
  const versions = useVersions(uid, day);
  const saved = usePage(uid, day);
  const current = useMemo(() => {
    const p = saved.status === 'ready' ? saved.page : null;
    return p?.version ? { id: p.version, editedAt: p.editedAt } : null;
  }, [saved]);
  // Written on another device and replaced here. Not worth a word if it says the same.
  const strays = useMemo(() => {
    const page = saved.status === 'ready' ? saved.page : null;
    return strayVersions(current, versions).filter((v) => v.id !== session.versionId && !(page && sameContent(v, page)));
  }, [current, versions, saved, session.versionId]);
  const [versionsOpen, setVersionsOpen] = useState(false);

  // Once per opening: let versions past their month go.
  const tidied = useRef(false);
  useEffect(() => {
    if (tidied.current || reading || versionsToDrop(current, versions, Date.now()).length === 0) return;
    tidied.current = true;
    dropVersions(uid, day).catch(() => {}); // offline: next time
  }, [current, versions, reading, uid, day]);

  // Ctrl+Z on the page is for stickers; in the text and the title it's the text's own.
  useEffect(() => {
    if (readOnly || layout === 'phone') return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const at = e.target instanceof HTMLElement ? e.target : null;
      if (at?.isContentEditable || at?.closest('input, textarea, [role="dialog"]')) return;
      const key = e.key.toLowerCase();
      if (key === 'z') (e.shiftKey ? redoSticker : undoSticker)();
      else if (key === 'y') redoSticker();
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [readOnly, layout, undoSticker, redoSticker]);

  function bringBack(v: PageVersion) {
    // Scraps bound in since then go back to the pocket; ones it had come out of it.
    const has = new Set(v.scrapIds);
    session.bringBack(v, {
      file: unfiled.filter((s) => has.has(s.id)).map((s) => s.id),
      unfile: filed.filter((s) => !has.has(s.id)).map((s) => s.id),
    });
    setVersionsOpen(false);
  }
  const [pocketOpen, setPocketOpen] = useState(false);
  const pageRef = useRef<HTMLElement>(null);
  const selected = session.content.stickers.find((s) => s.id === session.selected);
  const captions = useMemo(() => captionsFrom(filed, timezone), [filed, timezone]);

  /** The middle of the page's visible part, in logical px: where a new sticker lands. */
  const visibleCenter = () => {
    const r = pageRef.current?.getBoundingClientRect();
    if (!r) return { x: PAGE_WIDTH / 2, y: 300 };
    const scale = r.width / PAGE_WIDTH;
    const top = Math.max(r.top, 0);
    // The tray floats over the bottom of the window.
    const bottom = Math.min(r.bottom, window.innerHeight - 80);
    return { x: PAGE_WIDTH / 2, y: Math.max(0, ((top + bottom) / 2 - r.top) / scale) };
  };

  const letter = <OnThisDay uid={uid} day={day} startedAt={startedAt} />;

  const pocket = (headingId?: string) => (
    <PocketPage
      uid={uid}
      timezone={timezone}
      today={today}
      isToday={isToday}
      unfiled={unfiled}
      filed={filed}
      onFile={readOnly ? undefined : session.file}
      letter={letter}
      headingId={headingId}
    />
  );

  const page = (
    <DeskPage uid={uid} day={day} session={session} timezone={timezone} readOnly={readOnly} pageRef={pageRef} captions={captions} />
  );

  const banners = (
    <>
      {status === 'denied' && (
        <p className="desk-banner" role="alert">
          The lock refused this account. Check the UID in firestore.rules.
        </p>
      )}
      {reading && (
        <p className="desk-banner">
          You’re reading {formatDayLong(day)}. <Link to={`/day/${day}`}>Write in this page</Link>
        </p>
      )}
      {strays.length > 0 && !reading && (
        <div className="desk-banner desk-clash" role="status">
          <span>This page was also written somewhere else. Both are kept.</span>
          <button type="button" className="btn btn-quiet" onClick={() => setVersionsOpen(true)}>
            See the other one
          </button>
        </div>
      )}
    </>
  );

  const versionsPanel = versionsOpen && (
    <Versions
      uid={uid}
      day={day}
      timezone={timezone}
      versions={versions}
      currentId={current?.id ?? null}
      strays={strays}
      onBringBack={readOnly ? undefined : bringBack}
      onForgotten={session.forgetUndo}
      onClose={() => setVersionsOpen(false)}
    />
  );
  const versionsButton = !reading && (
    <button type="button" className="btn btn-gold" aria-expanded={versionsOpen} onClick={() => setVersionsOpen(true)}>
      Earlier versions
    </button>
  );

  // Phone: no book. The words at full size to write in, the decorated page
  // to look at, and the pocket below for filing what Catch caught.
  if (layout === 'phone') {
    const views = [
      { key: 'write', label: reading ? 'Read' : 'Write' },
      { key: 'page', label: 'See the page' },
    ] as const;
    return (
      <div className="app">
        <AppHeader />
        {banners}
        <main className="phone-desk">
          <div className="phone-views" role="group" aria-label="Show">
            {views.map((v) => (
              <button
                key={v.key}
                type="button"
                className="phone-view"
                aria-pressed={phoneView === v.key}
                onClick={() => setPhoneView(v.key)}
              >
                {v.label}
              </button>
            ))}
          </div>
          {phoneView === 'write' ? (
            <section className="phone-write" aria-label={isToday ? 'Today’s page' : 'Page'}>
              <PhoneSheet day={day} session={session} timezone={timezone} readOnly={readOnly} onSeePage={() => setPhoneView('page')} />
            </section>
          ) : (
            <section className="phone-page" aria-label={isToday ? 'Today’s page' : 'Page'}>
              {page}
            </section>
          )}
          <div className="phone-versions">{versionsButton}</div>
          <div className="phone-pocket">{pocket('pocket-heading')}</div>
        </main>
        {versionsPanel}
      </div>
    );
  }

  const tools = !readOnly && session.editor && (
    <div className="desk-tools">
      <div className="editor-toolbar">
        <EditorToolbar editor={session.editor} />
        {versionsButton}
        {(session.canUndo || session.canRedo) && (
          <div className="sticker-tools" role="group" aria-label="Sticker changes">
            <button type="button" className="btn btn-gold" aria-label="Undo sticker change" disabled={!session.canUndo} onClick={undoSticker}>
              Undo
            </button>
            <button type="button" className="btn btn-gold" aria-label="Redo sticker change" disabled={!session.canRedo} onClick={redoSticker}>
              Redo
            </button>
          </div>
        )}
      </div>
      {selected && (
        <div className="sticker-tools" role="toolbar" aria-label={`${stickerLabel(selected)} options`}>
          <button type="button" className="btn btn-gold" onClick={() => session.bringToFront(selected.id)}>
            To front
          </button>
          <button type="button" className="btn btn-gold" onClick={() => session.sendToBack(selected.id)}>
            To back
          </button>
          <button type="button" className="btn btn-gold" onClick={() => session.removeSticker(selected.id)}>
            <TrashIcon />
            Delete
          </button>
        </div>
      )}
    </div>
  );

  const tray = !readOnly && (
    <InkwellTray
      uid={uid}
      onSticker={(n) => session.addSticker('preset', n, visibleCenter())}
      onWashi={(n) => session.addSticker('washi', n, visibleCenter())}
      onCustom={(c) => session.addSticker('custom', c.photoId, visibleCenter(), customBox(c.width, c.height))}
      onPhoto={(p) => session.addPhoto(p, visibleCenter())}
      onLink={(u) => session.addSticker('link', u, visibleCenter())}
    />
  );

  return (
    <div className="app app-desk">
      <AppHeader
        actions={
          layout === 'tablet' && (
            <button type="button" className="btn btn-gold" aria-expanded={pocketOpen} onClick={() => setPocketOpen(true)}>
              The pocket · {unfiled.length}
            </button>
          )
        }
      />
      {banners}
      {tools}

      <main className="desk">
        <Book
          tabs={<BookTabs today={today} isToday={isToday} />}
          left={layout === 'desk' && <div className="book-page book-page-left">{pocket('pocket-heading')}</div>}
          right={
            <section className="book-page book-page-right" aria-label={isToday ? 'Today’s page' : 'Page'}>
              <Ribbon />
              {page}
            </section>
          }
          tray={tray}
        />
      </main>

      {versionsPanel}
      {layout === 'tablet' && pocketOpen && (
        <SlideOver side="left" label="pocket-panel-heading" closeLabel="Close the pocket" onClose={() => setPocketOpen(false)} variant="page">
          {pocket('pocket-panel-heading')}
        </SlideOver>
      )}
    </div>
  );
}
