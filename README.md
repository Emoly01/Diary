# Daybook

A private sticker journal. One person, one book. The full brief is in [BRIEF.md](BRIEF.md), and
the redesign in [REDESIGN.md](REDESIGN.md), which wins where they disagree. The current design
boards are in `design/redesign/`; the pastel ones in `design/project/` are kept for history.

**Status:** all six phases are built:
- **Phase 1:** Google sign-in, the owner lock, Firestore rules and tests, theme and fonts, the app shell.
- **Phase 2:** quick capture at `/catch` (text, photo, mood) that works offline, the scrap tray on the
  desk, and installing as an app.
- **Phase 3:** one page per day with the TipTap editor and autosave, filing scraps from the tray onto
  the page (text as paragraphs, photos as polaroids), and the tablet and phone layouts.
- **Phase 4:** the sticker sheet (eight presets, six washi tapes), photos added at the desk from
  the device or a pasted link, and drag, rotate, scale, delete and stacking order for every sticker.
- **Phase 5:** On this day, the Pages archive with search, and the settings sheet (day start, export,
  sign out).
- **Phase 6, ember grimoire:** the desk as an open book (the pocket page, today's page, index tabs,
  the inkwell tray and the sticker cabinet), 27 watercolour stickers, word labels, mood moons and ten
  washi tapes that stretch, the 640 px page (older pages are converted when opened), and the new
  look for Catch, Pages, Settings, Sign in and Locked.
- **Since then:** your own sticker packs in the cabinet's Mine drawer, writing pages on the phone,
  earlier versions of every page, undo for stickers, and copying an exported book back in.

## Run it locally

```sh
npm install
cp .env.example .env.local   # fill in the Firebase web config
npm run dev
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Vite dev server against the real Firebase project in `.env.local` |
| `npm run build` | Typecheck and production build into `dist/` (includes the service worker) |
| `npm run typecheck` | TypeScript only |
| `npm test` | Unit tests (`src/**/*.test.ts`), e.g. the 04:00 day rollover |
| `npm run test:rules` | Starts the Firestore emulator and runs `tests/rules.test.ts` (needs Java 11+) |
| `npm run emulators` | Starts the Auth and Firestore emulators for local dev |
| `npm run dev:emulator` | Dev server against those emulators (settings in `.env.emulator`) |

With the emulators, the Google pop-up signs you in as a fake emulator account. That account is
locked out unless it has the owner UID. Create one from the browser console with
`daybookEmulatorSignIn('<uid>')`, which exists only in emulator builds.

The rules tests use whatever UID is written in `firestore.rules`, so they run before and
after you fill in the real one.

## One-time setup

### Firebase (console.firebase.google.com)

1. **Create a project** on the free Spark plan. **Turn Google Analytics off** in the wizard.
2. **Add a Web app** (the `</>` icon). Copy the config values. Leave Firebase Hosting unticked.
3. **Authentication → Get started → Sign-in method → Google → Enable.**
4. **Firestore Database → Create database**, location **europe-west3 (Frankfurt)**,
   **production mode**. The location can't be changed later.

### Vercel

5. **Add New → Project → import `Emoly01/Diary`.** Framework preset: Vite.
6. **Environment variables:** every `VITE_FIREBASE_*` value from step 2.
   Leave `VITE_OWNER_UID` out for now. Deploy.
7. Back in Firebase: **Authentication → Settings → Authorized domains → Add** the Vercel
   production domain (e.g. `daybook-xyz.vercel.app`). Preview URLs change per deploy, so
   test sign-in on production.

### Lock it to you

8. Open the production site and sign in. You'll see "This book is locked" with your
   account ID and a copy button (that only shows while no owner is set).
9. Put that ID in two places:
   - `firestore.rules`: replace `OWNER_UID`, commit.
   - Vercel: add `VITE_OWNER_UID`, then redeploy.
10. **Deploy the rules**, either:
    - paste `firestore.rules` into **Firestore → Rules → Publish**, or
    - `npx firebase login` then `npx firebase deploy --only firestore:rules --project <project-id>`.
11. Reload the site. The desk opens on today's page. If a yellow banner says the lock refused
    this account, the UID in the deployed rules doesn't match.

### Prove it

12. Sign in with a second Google account: it gets "This book is locked" and is signed out.
    The rules deny it every read and write regardless (`npm run test:rules`).

## Notes

- The Firebase web config isn't secret; the rules are the lock. The owner UID is in
  `firestore.rules` in plain text on purpose: it's an identifier, not a credential.
- `package.json` pins `@firebase/app` and `@firebase/app-compat` via `overrides`. Firebase
  12.19 pins older copies than npm hoists for its other packages, which splits the SDK
  into two registries ("Service firestore is not available"). Drop the overrides when
  upgrading Firebase and check that `npm ls @firebase/app` shows a single version.
- No analytics, no third-party scripts. Fonts are self-hosted via `@fontsource`.
- Two requests to Google hosts come from the Firebase SDK itself:
  - `apis.google.com/js/api.js`: Firebase Auth's pop-up helper, loaded when you sign in.
  - `www.google.com/images/cleardot.gif`: Firestore's connectivity probe, sent while the
    network is down.
- The photo compressor's web worker script is served from the app (see `src/data/photos.ts`).
  Without that, `browser-image-compression` loads it from `cdn.jsdelivr.net`.
- Scrap lists are sorted on the device, so Firestore needs no composite indexes.
- **Autosave and drafts.** The page saves to Firestore a second after typing stops, and at once
  when the tab hides or closes. Every keystroke is also copied to a draft in `localStorage`, so a
  reload never loses text: on open, a draft newer than the saved page wins. A draft is deleted
  once Firestore has the page.
- `/` is today's page, using the 04:00 rollover; `/day/YYYY-MM-DD` opens any other day.
- Filing is one-way: deleting a filed scrap's paragraph doesn't send it back to the tray.
- **Stickers** are stored on the page as logical-px positions on the 960 px page, so they sit in the
  same spot at every window size and on every device. Handling them:
  - **Mouse or touch:** drag to move, pinch to scale and turn on touch, or use the handles.
  - **Keyboard** (on a focused sticker): arrows move it (Shift for 1 px steps), `[` and `]` turn it,
    `+` and `-` resize it, and Delete or Backspace removes it.
  - **Undo:** Ctrl+Z (Cmd+Z) outside the text, or the Undo button, takes back the last sticker
    change; add Shift to redo. In the text and title, the same keys undo typing.
- Removing a photo added at the desk keeps the stored picture for as long as an earlier version of
  the page has it, so undo and older versions can show it. **Forget earlier versions** deletes it
  at once. A filed scrap's picture always stays, because the scrap still uses it.
- **Earlier versions** (`versions/{id}`, see `src/data/versions.ts`). Every page save also writes the
  same words to a version document that only that sitting writes to, in the same batch. A new one
  starts every ten minutes, on every reopening, and when a good part of the words is deleted.
  - Each names the version it grew from. If two devices write the same page and one replaces the
    other, the replaced one isn't in the page's line, and the desk says so and offers both.
    This works offline: nothing has to be checked at the moment of saving.
  - The newest 30 are kept, for a month, and tidied when the page is opened. An unsettled clash
    is never tidied away.
  - Pages from before versions existed are kept as they were at their first new edit.
- **Your own stickers:** Mine → **Add stickers** takes a sticker pack's zip (or loose PNG, WebP,
  GIF or JPEG pictures). Each sticker is stored in the book, behind the lock, as it came: PNG stays
  PNG, so transparent edges stay transparent. Pictures over 800 px or ~300 KB are shrunk to WebP
  (PNG where the browser can't write WebP). Packs are named after the zip's folder; adding the
  same pack again adds nothing. **Put away** takes a pack out of the drawer, and pages that use
  its stickers keep them.
- Pasted image links must be `https`, and they're loaded with `referrerpolicy="no-referrer"`.
- **On this day** reads `pages/{same date}` for each of the last ten years: one direct read per
  year, no query. Its cards open the page read-only (`/day/YYYY-MM-DD?read`).
- **Pages and search:** the archive listens to the `pages` collection and shows this device's
  offline copy at once, then the server's full list. Search is Fuse.js over titles and `plainText`,
  on the device.
- **Export** (Settings → Copy out the whole book) downloads one JSON file with settings and every
  page, version, sticker, scrap and photo (base64), with dates as ISO strings. If any of it came from the offline
  copy, it says so.
- An ember dot on the account button means it's been a month since the last full export.
- **Restore** (Settings → Copy a book back in) reads that file, compares it with the server's copy and
  shows what would change. It adds what's missing and never deletes. Pages that differ stay as they
  are unless you tick the box, and then the current page is kept as an earlier version. It needs a
  connection, and running it twice does no harm.
- **Each screen is its own bundle**, so Catch opens without the editor. The rest load two seconds later,
  and the service worker keeps them all for offline use.
- **New scraps are also kept in a `localStorage` outbox** until Firestore confirms them. Firestore
  takes a few milliseconds to record a write in its offline store; closing the app inside that
  window used to lose a fresh scrap. On the next start, anything left in the outbox that isn't
  in the book is written again under the same id. Edits and deletes don't have this cover: one
  made in the last ~30 ms before the app closes may not stick. (Losing a new scrap loses writing;
  losing an edit doesn't, so the extra machinery wasn't worth it.)
- **Screen sizes:**
  - **1600 px and up:** tray, page and sticker sheet, side by side.
  - **1280–1599 px:** tray and page; the sticker sheet opens from the **Stickers** button. This
    keeps page text at 16–18 px; three columns would shrink it to ~10 px.
  - **900–1279 px:** the page alone; tray and sheet slide over.
  - **Under 900 px:** **Write** shows the page's words at full size, reflowing to the phone, with
    the formatting tools pinned on top; **See the page** shows the decorated page, to look at. The
    pocket sits below, so scraps from Catch can be bound in. Stickers are added at the desk.

## Installing on a phone

Open the site in the phone's browser and sign in once.
- **iPhone (Safari):** Share → Add to Home Screen.
- **Android (Chrome):** menu (⋮) → Install app.

The installed app opens at Catch and works with no signal. Scraps and photos caught offline
sync the next time there's a connection; until then they show "not synced yet".
