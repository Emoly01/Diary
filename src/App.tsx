import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './auth/AuthProvider';
import RequireOwner from './auth/RequireOwner';
import SvgDefs from './stickers/SvgDefs';

// Each screen is its own file, so Catch opens without waiting for the editor.
const screens = {
  desk: () => import('./screens/Desk'),
  catch: () => import('./screens/Catch'),
  pages: () => import('./screens/Pages'),
};

/**
 * A tab left open across an update may ask for a screen's old file, which is
 * gone. Reload for the new one, once. Only when the screen is being opened:
 * a reload for the quiet preload below could interrupt a scrap being typed.
 */
function screen(load: () => Promise<{ default: ComponentType }>) {
  return lazy(() =>
    load().catch((err) => {
      const last = Number(sessionStorage.getItem('daybook:reloaded') ?? 0);
      if (!navigator.onLine || Date.now() - last < 60_000) throw err;
      sessionStorage.setItem('daybook:reloaded', String(Date.now()));
      window.location.reload();
      return new Promise<never>(() => {});
    }),
  );
}
const Desk = screen(screens.desk);
const Catch = screen(screens.catch);
const Pages = screen(screens.pages);

const Boot = () => <div className="boot" aria-busy="true" aria-label="Opening your book" />;

export default function App() {
  // The other screens follow once this one has settled, so moving between them never waits.
  useEffect(() => {
    const id = window.setTimeout(() => {
      for (const load of Object.values(screens)) load().catch(() => {});
    }, 2000);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <AuthProvider>
      <SvgDefs />
      <BrowserRouter>
        <RequireOwner>
          <Suspense fallback={<Boot />}>
            <Routes>
              <Route path="/" element={<Desk />} />
              <Route path="/day/:day" element={<Desk />} />
              <Route path="/catch" element={<Catch />} />
              <Route path="/pages" element={<Pages />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </RequireOwner>
      </BrowserRouter>
    </AuthProvider>
  );
}
