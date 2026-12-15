import { useState } from 'react';
import { layoutItemText, menuSeparator, type DeviceLayout, type LayoutAction, type LayoutInfo, type ListLayout } from '../../../shared/list-layout';
import { actionZones, infoZones, isInfo, moveItem, shiftItem, tidyMenu, zoneItems, zoneText, type Zone } from './layout-moves';
import { defaultScoreThresholds } from '../../../shared/grouping';
import type { Article } from '../../lib/api';
import { ArticleRow } from './ArticleRow';
import { defaultFilters } from './filters';
import type { ListScoreResult } from './ArticleScores';
import type { ScoreOption } from './data';

type Device = 'mobile' | 'desktop';

const sample: Article = { id: 'preview', sourceId: 'preview-source', title: 'Beispielartikel: Warum Sicherungen getestet werden müssen', url: 'https://example.com/beispiel', author: null,
  publishedAt: new Date().toISOString(), importedAt: new Date().toISOString(), kind: 'article', isRead: false, isFavorite: true, outboxState: 'marked', scoreValue: null,
  hasSummary: true, hasFeedback: true, readingListState: 'saved', category: { id: 'preview-category', label: 'Technik' } };
const sampleScores: ListScoreResult[] = [{ scoreTargetId: 'preview-score', value: 82, stale: false, latestTask: null }];
const sampleDefinitions: ScoreOption[] = [{ id: 'preview-score', name: 'Relevanz', active: true, deletedAt: null }];
const noop = () => undefined;

const small = 'grid size-11 shrink-0 place-items-center rounded-lg border border-slate-300 bg-surface text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:size-8';

/**
 * Editor of a row layout: per device, every information and action with its place (a line, left or right of the title,
 * the menu or hidden) and its order there; separators for the menu; a live preview of a sample row below.
 */
export function LayoutEditor({ value, onChange, disabled = false }: { value: ListLayout; onChange(next: ListLayout): void; disabled?: boolean }) {
  const [device, setDevice] = useState<Device>('desktop');
  const layout = value[device];
  const set = (next: DeviceLayout) => onChange({ ...value, [device]: next });
  const zones: Zone[] = ['left', 'line0', 'line1', 'line2', 'right', 'menu', 'hidden'];
  return <div className="space-y-3">
    <div role="tablist" aria-label="Gerät" className="inline-flex gap-1 rounded-lg bg-slate-100 p-1">
      {(['desktop', 'mobile'] as const).map(d => <button key={d} type="button" role="tab" aria-selected={device === d} onClick={() => setDevice(d)}
        className={`min-h-11 rounded-md px-3 text-sm font-medium sm:min-h-9 ${device === d ? 'bg-surface text-slate-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900'}`}>{d === 'desktop' ? 'Desktop' : 'Mobil'}</button>)}
    </div>
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2">
      {zones.map(zone => {
        const items = zoneItems(layout, zone);
        return <section key={zone} aria-label={zoneText[zone]} className="min-w-0 rounded-lg bg-slate-50 p-2 ring-1 ring-slate-200">
          <h4 className="px-1 pb-1 text-xs font-semibold text-slate-600">{zoneText[zone]}</h4>
          {items.length === 0 && <p className="px-1 text-xs text-slate-500">Leer</p>}
          <ol className="space-y-1">
            {items.map((id, index) => {
              const separator = id === menuSeparator;
              const name = separator ? 'Trenner' : layoutItemText[id as LayoutInfo | LayoutAction];
              const places = separator ? [] : isInfo(id) ? infoZones.filter(z => id !== 'title' || z !== 'hidden') : actionZones;
              return <li key={`${id}-${index}`} className="flex items-center gap-1.5 rounded-md bg-surface px-2 py-1 ring-1 ring-slate-200">
                <span className={`min-w-0 flex-1 text-sm ${separator ? 'text-slate-500 italic' : 'text-slate-800'}`}>{separator ? '— Trenner —' : name}</span>
                {!separator && <select aria-label={`Platz: ${name}`} value={zone} disabled={disabled} onChange={event => set(moveItem(layout, id as LayoutInfo | LayoutAction, event.target.value as Zone))}
                  className="min-h-11 w-28 min-w-0 shrink rounded-md border border-slate-300 bg-surface px-1.5 text-xs sm:min-h-8 sm:w-40">
                  {places.map(place => <option key={place} value={place}>{zoneText[place]}</option>)}
                </select>}
                {zone !== 'hidden' && <>
                  <button type="button" aria-label={`${name} nach oben`} title="Nach oben" disabled={disabled || index === 0} onClick={() => set(shiftItem(layout, zone, index, -1))} className={small}>↑</button>
                  <button type="button" aria-label={`${name} nach unten`} title="Nach unten" disabled={disabled || index === items.length - 1} onClick={() => set(shiftItem(layout, zone, index, 1))} className={small}>↓</button>
                </>}
                {separator && <button type="button" aria-label="Trenner entfernen" title="Trenner entfernen" disabled={disabled}
                  onClick={() => set(tidyMenu({ ...layout, menu: layout.menu.filter((_, i) => i !== index) }))} className={`${small} text-red-700`}>✕</button>}
              </li>;
            })}
          </ol>
          {zone === 'menu' && <button type="button" disabled={disabled || layout.menu.length === 0 || layout.menu.at(-1) === menuSeparator}
            onClick={() => set({ ...layout, menu: [...layout.menu, menuSeparator] })}
            className="mt-1.5 min-h-11 rounded-md px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-8">＋ Trenner</button>}
        </section>;
      })}
    </div>
    {value[device].menu.at(-1) === menuSeparator && <p className="text-xs text-slate-500">Ein Trenner am Ende des Menüs wird erst sichtbar, wenn darunter eine Aktion steht.</p>}
    <section aria-label="Vorschau" className="space-y-1">
      <h4 className="text-xs font-semibold text-slate-600">Vorschau ({device === 'desktop' ? 'Desktop' : 'Mobil'})</h4>
      <ul inert className={`overflow-x-auto rounded-xl border border-slate-200 bg-surface ${device === 'mobile' ? 'max-w-sm' : ''}`}>
        <ArticleRow article={sample} expanded={false} online busy={false} sourceName="Beispielquelle" sourceIcon={null} filters={defaultFilters} onFilter={noop}
          scores={sampleScores} scoresFailed={false} definitions={sampleDefinitions} thresholds={defaultScoreThresholds}
          onToggle={noop} onRead={noop} onFavorite={noop} onOutbox={noop} selecting={false} selected={false} onSelect={noop} onChanged={noop}
          readingList={{ state: 'saved', busy: false, onSave: noop, onRemove: noop }} layout={layout} wide={device === 'desktop'} domId="layout-preview" />
      </ul>
    </section>
  </div>;
}
