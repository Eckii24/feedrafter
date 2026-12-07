import { useEffect, useRef, useState } from 'react';
import { ActivityButton, ActivityPanel } from './ActivityControl';
import type { Tone } from './activity';
import type { Activity } from './api';
import { DownloadIcon, MenuIcon, MonitorIcon, MoonIcon, RefreshIcon, SettingsIcon, SunIcon } from './icons';
import { nextTheme, themeText, type ThemeMode } from './theme';

type Props = {
  summary: { tone: Tone; label: string }; activity: Activity | null; activityFailed: boolean;
  online: boolean; importing: boolean; listStale: boolean; refreshing: boolean;
  theme: ThemeMode; onTheme(mode: ThemeMode): void;
  onImport(): void; onSettings(): void; onRefresh(): void;
};

const iconButton = 'relative grid size-11 shrink-0 place-items-center rounded-lg text-white hover:bg-white/10 focus-visible:outline-2 disabled:opacity-50';
/** Icon and label in the mobile menu; icon only (label for assistive technology and as tooltip) in the desktop bar. */
const headerButton = 'relative inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-white/10 disabled:opacity-50 sm:min-w-11 sm:justify-center sm:px-0';
const desktopHidden = 'sm:sr-only';
const themeIcon = { system: <MonitorIcon />, light: <SunIcon />, dark: <MoonIcon /> };
/** Amber dot: the list changed since it was loaded. */
const StaleDot = () => <span aria-hidden="true" className="absolute top-2 right-2 size-2.5 rounded-full bg-amber-300 ring-2 ring-header" />;

export function ReaderHeader({ summary, activity, activityFailed, online, importing, listStale, refreshing, theme, onTheme, onImport, onSettings, onRefresh }: Props) {
  const [panel, setPanel] = useState<'menu' | 'activity' | null>(null);
  const header = useRef<HTMLElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const menuOpen = panel === 'menu';
  useEffect(() => {
    if (!menuOpen) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { setPanel(null); menu.current?.focus(); }
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !header.current?.contains(event.target)) setPanel(null);
    }
    window.addEventListener('keydown', escape);
    window.addEventListener('pointerdown', outside);
    return () => { window.removeEventListener('keydown', escape); window.removeEventListener('pointerdown', outside); };
  }, [menuOpen]);

  function closeActivity() {
    setPanel(null);
    const activityButton = document.getElementById('nav-activity');
    (activityButton?.getClientRects().length ? activityButton : menu.current)?.focus({ preventScroll: true });
  }
  const refreshLabel = listStale ? 'Liste aktualisieren – Änderungen verfügbar' : 'Liste aktualisieren';

  return <header ref={header} data-no-pull="" className="sticky top-0 z-30 bg-header text-white shadow-md">
    <div className="relative mx-auto flex max-w-5xl items-center gap-1 px-3 py-2 sm:gap-2 sm:px-6">
      <div className="mr-auto flex min-w-0 items-center gap-2.5">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-header-accent font-serif text-lg font-bold text-header">F</span>
        <h1 className="truncate text-base font-semibold leading-tight">Feedrafter</h1>
      </div>
      <span id="list-stale-note" className="sr-only" role="status">{listStale ? 'Änderungen an der Artikelliste verfügbar.' : ''}</span>
      <button ref={menu} id="nav-menu" type="button" aria-label="Menü" aria-describedby={listStale ? 'list-stale-note' : undefined} aria-expanded={menuOpen} aria-controls="reader-navigation"
        className={`${iconButton} sm:hidden`} onClick={() => setPanel(menuOpen ? null : 'menu')}><MenuIcon />{listStale && <StaleDot />}</button>
      <nav id="reader-navigation" aria-label="Hauptnavigation"
        className={`${menuOpen ? 'flex' : 'hidden'} absolute inset-x-2 top-full z-40 mt-2 min-w-0 flex-col gap-1 rounded-xl bg-header p-2 shadow-xl sm:static sm:mt-0 sm:flex sm:flex-row sm:items-center sm:gap-2 sm:p-0 sm:shadow-none`}>
        <ActivityButton summary={summary} open={panel === 'activity'} onToggle={() => panel === 'activity' ? closeActivity() : setPanel('activity')} />
        <button type="button" className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg bg-header-accent px-3 text-sm font-semibold text-header hover:bg-header-accent-hover disabled:opacity-50"
          disabled={!online || importing} onClick={() => { if (menuOpen) { setPanel(null); menu.current?.focus(); } onImport(); }}><DownloadIcon />Importieren</button>
        <button type="button" className={headerButton} aria-label={refreshLabel} title={`${refreshLabel} (ab Seite 1)`} disabled={!online || refreshing}
          onClick={() => { if (menuOpen) { setPanel(null); menu.current?.focus(); } onRefresh(); }}>
          <RefreshIcon /><span aria-hidden="true" className={desktopHidden}>Aktualisieren</span>{listStale && <StaleDot />}
        </button>
        <button type="button" className={headerButton} aria-label={`Darstellung: ${themeText[theme]}`} title={`Darstellung: ${themeText[theme]} – wechseln zu ${themeText[nextTheme[theme]]}`}
          onClick={() => onTheme(nextTheme[theme])}>
          {themeIcon[theme]}<span aria-hidden="true" className={desktopHidden}>Darstellung: {themeText[theme]}</span>
        </button>
        <button id="nav-settings" type="button" className={headerButton} title="Einstellungen" onClick={onSettings}>
          <SettingsIcon /><span className={desktopHidden}>Einstellungen</span>
        </button>
      </nav>
      {panel === 'activity' && <ActivityPanel activity={activity} failed={activityFailed} onClose={closeActivity} />}
    </div>
  </header>;
}
