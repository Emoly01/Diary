import { useState } from 'react';
import SlideOver from '../components/SlideOver';
import { formatMoment } from '../data/day';
import { dropVersions, photoRefs, settleVersion, type PageVersion } from '../data/versions';
import './Versions.css';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The page's earlier versions, and any written on another device. */
export default function Versions({
  uid,
  day,
  timezone,
  versions,
  currentId,
  strays,
  onBringBack,
  onForgotten,
  onClose,
}: {
  uid: string;
  day: string;
  timezone: string;
  /** Newest first. */
  versions: PageVersion[];
  currentId: string | null;
  strays: PageVersion[];
  /** Absent while the page is only being looked at. */
  onBringBack?: (v: PageVersion) => void;
  onForgotten: () => void;
  onClose: () => void;
}) {
  const [open, setOpen] = useState<string | null>(strays[0]?.id ?? null);
  const [forget, setForget] = useState<'idle' | 'sure' | 'working' | 'error'>('idle');
  const elsewhere = new Set(strays.map((v) => v.id));
  const current = versions.find((v) => v.id === currentId);
  const removedPhoto = !!current && current.photoIds.some((id) => !photoRefs(current.stickers).includes(id));
  const canForget = removedPhoto || versions.some((v) => v.id !== currentId);

  async function runForget() {
    if (forget !== 'sure') return setForget('sure');
    setForget('working');
    try {
      await dropVersions(uid, day, true);
      onForgotten();
      setForget('idle');
    } catch (err) {
      console.error(err);
      setForget('error');
    }
  }

  return (
    <SlideOver side="right" label="versions-heading" closeLabel="Close versions" onClose={onClose} variant="page">
      <div className="versions">
        <h2 id="versions-heading">Earlier versions</h2>
        {strays.length > 0 && (
          <p className="versions-hint">
            This page was written in two places at once. The last one to sync is on the page; the other is marked below.
          </p>
        )}
        {versions.length === 0 ? (
          <p className="versions-hint">None yet. They’re kept as you write.</p>
        ) : (
          <ul className="versions-list">
            {versions.map((v) => {
              const isCurrent = v.id === currentId;
              const shown = open === v.id;
              return (
                <li key={v.id} className={`version${elsewhere.has(v.id) ? ' is-elsewhere' : ''}`}>
                  <button type="button" className="version-head" aria-expanded={shown} onClick={() => setOpen(shown ? null : v.id)}>
                    <span className="label">{formatMoment(new Date(v.editedAt), timezone)}</span>
                    <span className="version-title">{v.title || 'Untitled'}</span>
                    <span className="label">
                      {plural(v.wordCount, 'word')} · {plural(v.stickers.length, 'sticker')}
                    </span>
                    {isCurrent && <span className="version-mark">On the page now</span>}
                    {elsewhere.has(v.id) && <span className="version-mark">Written elsewhere</span>}
                  </button>
                  {shown && (
                    <div className="version-body">
                      <p className="version-text">{v.plainText || 'No words.'}</p>
                      <div className="version-actions">
                        {!isCurrent && onBringBack && (
                          <button type="button" className="btn btn-ember version-btn" onClick={() => onBringBack(v)}>
                            Bring this one back
                          </button>
                        )}
                        {elsewhere.has(v.id) && (
                          <button
                            type="button"
                            className="btn btn-quiet"
                            onClick={() => void settleVersion(uid, v.id).catch((err) => console.error(err))}
                          >
                            Keep the page as it is
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="versions-hint">
          The last thirty are kept for a month. Bringing one back keeps what’s on the page now, too.
        </p>
        {canForget && onBringBack && (
          <div className="versions-forget">
            <button type="button" className="btn btn-quiet" disabled={forget === 'working'} onClick={() => void runForget()}>
              {forget === 'sure' ? 'Tap again to forget them for good' : forget === 'working' ? 'Forgetting…' : 'Forget earlier versions'}
            </button>
            <p className="versions-hint" role="status">
              {forget === 'error'
                ? 'That didn’t work. It needs a connection.'
                : 'Also deletes photos that were taken off this page.'}
            </p>
          </div>
        )}
      </div>
    </SlideOver>
  );
}
