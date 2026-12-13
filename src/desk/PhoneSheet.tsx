import { EditorContent } from '@tiptap/react';
import MoodRow from '../components/MoodRow';
import { formatDayLong } from '../data/day';
import { countWord, dateLine } from '../data/roman';
import EditorToolbar from './EditorToolbar';
import { statusText, TitleField } from './DeskPage';
import type { PageSession } from './usePageSession';

/**
 * The day's page for writing on a phone. The 640 px page shrinks to about
 * 10 px text on a phone, so here the words reflow at full size instead:
 * date, mood, title, the formatting tools pinned above the text, and the
 * text itself. Stickers aren't drawn here; they stay where they are on the
 * page, which reflows identically at the desk because its width is fixed.
 */
export default function PhoneSheet({
  day,
  session,
  timezone,
  readOnly,
  onSeePage,
}: {
  day: string;
  session: PageSession;
  timezone: string;
  readOnly: boolean;
  /** Switch to the decorated page. */
  onSeePage: () => void;
}) {
  const { content, editor } = session;
  const locked = readOnly || session.status.kind === 'loading';
  const status = statusText(session, timezone);
  const words = session.wordCount;
  const decorations = content.stickers.length;
  const count = countWord(decorations);

  return (
    <>
      {!readOnly && editor && (
        <div className="phone-tools">
          <EditorToolbar editor={editor} />
        </div>
      )}
      <article className="phone-sheet" aria-label={`Page for ${formatDayLong(day)}`}>
        <div className="page-dateline">
          <p className="page-date">{dateLine(day)}</p>
          <MoodRow mood={content.mood} onChange={session.setMood} readOnly={locked} />
        </div>

        {readOnly ? (
          <h1 className="page-title">{content.title || 'Untitled'}</h1>
        ) : (
          <TitleField value={content.title} onChange={session.setTitle} locked={locked} onDone={() => editor?.commands.focus('start')} />
        )}

        <EditorContent editor={editor} className="page-editor" />

        <footer className="page-foot">
          <span role="status">
            {status}
            {status && ' · '}
            {words === 1 ? '1 word' : `${words} words`}
          </span>
          {decorations > 0 && (
            <button type="button" className="phone-sheet-stickers" onClick={onSeePage}>
              {count.charAt(0).toUpperCase() + count.slice(1)} {decorations === 1 ? 'sticker' : 'stickers'} on the page
            </button>
          )}
        </footer>
      </article>
    </>
  );
}
