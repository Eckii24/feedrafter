import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CatalogSettings } from './CatalogSettings';
import { GeneralSettings } from './GeneralSettings';
import { ImportSection } from './ImportSection';
import { ProcessingSettings } from './ProcessingSettings';
import { ScoreColorSettings } from './ScoreColorSettings';
import { ScoreSettings } from './ScoreSettings';
import { SourceSettings } from './SourceSettings';
import { SummaryPromptSettings } from './SummaryPromptSettings';
import { FormattingSettings } from './FormattingSettings';
import { IntegrationSettings } from './IntegrationSettings';
import type { ShowArticles } from './settings-ui';
import type { ThemeMode } from '../../lib/theme';
import { ReadingListSettings } from '../reading-list/ReadingListSettings';
import { ListLayoutSettings } from './ListLayoutSettings';
import type { ReadingListApi } from '../reading-list/useReadingList';

/**
 * Grouped by what you adjust: the reader itself and the import, the sources, how it is organised, what the AI judges and writes,
 * and what the AI may use. Each tab lists its sections in the same pattern: heading, short description, "+" action, list.
 */
const tabs = [
  { id: 'general', label: 'Allgemein' },
  { id: 'sources', label: 'Quellen' },
  { id: 'catalog', label: 'Kategorien & Schlagwörter' },
  { id: 'scores', label: 'Bewertungen & Zusammenfassung' },
  { id: 'processing', label: 'KI & Limits' },
] as const;
export type SettingsTab = (typeof tabs)[number]['id'];
export function settingsTabFromHash(hash: string): SettingsTab | null {
  if (hash === '#settings') return 'general';
  if (!hash.startsWith('#settings/')) return null;
  return tabs.find(item => hash === `#settings/${item.id}`)?.id ?? 'general';
}

/** One settings page with five tabs, "Allgemein" first. Panels stay mounted so unsaved edits survive a tab switch. */
export function SettingsPage({ tab, onTab, online, onBack, onShowArticles, theme, onTheme, readingList }: { tab: SettingsTab; onTab: (tab: SettingsTab) => void; online: boolean; onBack: () => void; onShowArticles: ShowArticles; theme: ThemeMode; onTheme(mode: ThemeMode): void; readingList: ReadingListApi }) {
  // Bumped when the vote half-life changes, so the tag list drops weights and cursors computed with the old one.
  const [halfLifeRevision, setHalfLifeRevision] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const buttons = useRef(new Map<SettingsTab, HTMLButtonElement>());
  useEffect(() => { heading.current?.focus(); }, []);
  // On narrow screens the tab row scrolls sideways; the selected tab stays in view.
  useEffect(() => { buttons.current.get(tab)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [tab]);

  // Arrow keys, Home and End move between tabs (roving tabindex: only the selected tab is in the tab order).
  function onKeyDown(event: KeyboardEvent, index: number) {
    const last = tabs.length - 1;
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + last) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    onTab(tabs[next]!.id);
    buttons.current.get(tabs[next]!.id)?.focus();
  }

  return <main className="mx-auto w-full max-w-5xl px-3 py-4 sm:px-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold text-slate-900 focus:outline-none">Einstellungen</h1>
      <button type="button" onClick={onBack} className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50">← Zurück zur Liste</button>
    </div>
    <div role="tablist" aria-label="Einstellungsbereiche" className="-mx-3 mt-4 flex gap-1 overflow-x-auto border-b border-slate-300 px-3 sm:mx-0 sm:px-0">
      {tabs.map((item, index) => <button key={item.id} type="button" role="tab" id={`settings-tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`settings-panel-${item.id}`}
        tabIndex={tab === item.id ? 0 : -1} onClick={() => onTab(item.id)} onKeyDown={event => onKeyDown(event, index)}
        ref={node => { if (node) buttons.current.set(item.id, node); else buttons.current.delete(item.id); }}
        className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-lg px-3 text-sm font-medium ${tab === item.id ? 'border-b-2 border-brand-700 text-brand-900' : 'text-slate-600 hover:text-slate-900'}`}>{item.label}</button>)}
    </div>
    <div id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general" hidden={tab !== 'general'} tabIndex={0} className="pt-6"><div className="space-y-10"><GeneralSettings online={online} theme={theme} onTheme={onTheme} onHalfLifeSaved={() => setHalfLifeRevision(r => r + 1)} /><ReadingListSettings online={online} readingList={readingList} /><ListLayoutSettings online={online} /><ImportSection online={online} /><IntegrationSettings online={online} /></div></div>
    <div id="settings-panel-sources" role="tabpanel" aria-labelledby="settings-tab-sources" hidden={tab !== 'sources'} tabIndex={0} className="pt-6"><SourceSettings online={online} onShowArticles={onShowArticles} /></div>
    <div id="settings-panel-catalog" role="tabpanel" aria-labelledby="settings-tab-catalog" hidden={tab !== 'catalog'} tabIndex={0} className="pt-6"><CatalogSettings online={online} revision={halfLifeRevision} onShowArticles={onShowArticles} /></div>
    <div id="settings-panel-scores" role="tabpanel" aria-labelledby="settings-tab-scores" hidden={tab !== 'scores'} tabIndex={0} className="pt-6"><div className="space-y-10"><div><ScoreSettings online={online} /></div><ScoreColorSettings online={online} /><SummaryPromptSettings online={online} /><FormattingSettings online={online} /></div></div>
    <div id="settings-panel-processing" role="tabpanel" aria-labelledby="settings-tab-processing" hidden={tab !== 'processing'} tabIndex={0} className="pt-6"><ProcessingSettings online={online} /></div>
  </main>;
}
