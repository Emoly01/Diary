import { useRef, useState } from 'react';
import { formatDayLong } from '../data/day';
import { parseCopy, planRestore, readBook, RestoreError, restoreBook, type Book, type RestorePlan } from '../data/restore';

type State =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'ready'; copy: Book; book: Book; plan: RestorePlan }
  | { kind: 'working'; done: number; total: number }
  | { kind: 'done' }
  | { kind: 'error'; message: string };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Copying a book back in: pick the file, see what it would change, then say so. */
export default function RestoreBook({ uid }: { uid: string }) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [replace, setReplace] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setReplace(false);
    setState({ kind: 'reading' });
    try {
      const copy = parseCopy(await file.text());
      const book = await readBook(uid);
      setState({ kind: 'ready', copy, book, plan: planRestore(copy, book) });
    } catch (err) {
      console.error(err);
      setState({
        kind: 'error',
        message: err instanceof RestoreError ? err.message : 'Couldn’t compare it with your book. That needs a connection.',
      });
    }
  }

  async function run() {
    if (state.kind !== 'ready') return;
    const { copy, plan } = state;
    setState({ kind: 'working', done: 0, total: 1 });
    try {
      // The book may have moved on while the preview was open: a page begun
      // or changed since then is left alone.
      const book = await readBook(uid);
      const now = planRestore(copy, book);
      const agreed: RestorePlan = {
        ...now,
        newPages: now.newPages.filter((d) => plan.newPages.includes(d)),
        changedPages: now.changedPages.filter((d) => plan.changedPages.includes(d)),
      };
      await restoreBook(uid, copy, book, agreed, replace, (done, total) => setState({ kind: 'working', done, total }));
      setState({ kind: 'done' });
    } catch (err) {
      console.error(err);
      setState({ kind: 'error', message: 'It stopped partway. Nothing was lost; copy the same file in again to finish.' });
    }
  }

  const plan = state.kind === 'ready' ? state.plan : null;
  const adds = plan ? plan.newPages.length + plan.newScraps.length + plan.newStickers.length + plan.newVersions.length : 0;
  const busy = state.kind === 'reading' || state.kind === 'working';

  return (
    <>
      <button type="button" className="btn btn-quiet settings-restore" disabled={busy} onClick={() => fileRef.current?.click()}>
        Copy a book back in
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <div role="status" className="settings-restore-status">
        {state.kind === 'idle' && <p className="settings-hint">From a file you copied out. You’ll see what it changes first.</p>}
        {state.kind === 'reading' && <p className="settings-hint">Comparing it with your book…</p>}
        {state.kind === 'working' && (
          <p className="settings-hint">
            Copying it in, {state.done} of {state.total}… Keep this open.
          </p>
        )}
        {state.kind === 'done' && <p className="settings-hint">Done. It’s all in the book.</p>}
        {state.kind === 'error' && <p className="settings-warn">{state.message}</p>}
        {plan && adds + plan.changedPages.length === 0 && (
          <p className="settings-hint">Everything in that copy is already in your book.</p>
        )}
        {plan && adds + plan.changedPages.length > 0 && (
          <div className="settings-plan">
            {adds > 0 && (
              <p>
                Adds what your book doesn’t have:{' '}
                {(
                  [
                    [plan.newPages.length, 'page'],
                    [plan.newScraps.length, 'scrap'],
                    [plan.newStickers.length, 'sticker'],
                    [plan.newVersions.length, 'earlier version'],
                  ] as const
                )
                  .filter(([n]) => n > 0)
                  .map(([n, one]) => plural(n, one))
                  .join(', ')}
                .
              </p>
            )}
            {plan.changedPages.length > 0 && (
              <>
                <p>
                  {plural(plan.changedPages.length, 'page')} {plan.changedPages.length === 1 ? 'is' : 'are'} different in the copy:
                </p>
                <ul>
                  {plan.changedPages.slice(0, 8).map((d) => (
                    <li key={d}>{formatDayLong(d)}</li>
                  ))}
                  {plan.changedPages.length > 8 && <li>and {plan.changedPages.length - 8} more</li>}
                </ul>
                <label className="settings-check">
                  <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                  <span>Use the copy for these. What’s on them now stays in their earlier versions.</span>
                </label>
              </>
            )}
            <div className="settings-plan-actions">
              <button type="button" className="btn btn-ember settings-export" disabled={adds === 0 && !replace} onClick={() => void run()}>
                Copy it in
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setState({ kind: 'idle' })}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
