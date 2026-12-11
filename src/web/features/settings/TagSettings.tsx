import { signalCount, signedPreference } from '../../lib/format';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { mutation, request } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import type { TagPolicy } from '../../../shared/tag-policy';
import type { SectionProps } from './CatalogSettings';
import { changedParts, clearParts, parseOffset, type CatalogDraft } from './settings-logic';
import { archivedBadge, catalogError, CreateForm, decimal, Fact, field, input, Modal, NoteText, offsetError, primary, SectionHeader, secondary, SettingHelp, useCatalogWrites } from './settings-ui';
import type { TagRef } from '../../lib/TagPicker';
import { Votes } from '../preferences/Weighting';
import { useUnsavedChanges } from '../../lib/unsaved';

type MergeTag = Pick<TagRef, 'id' | 'label'>;
type MergeGroup = { target: MergeTag; sources: MergeTag[] };
type Tag = TagRef & { positive: number; negative: number; preference: number; signals: number; manualOffset: number; articleCount: number };
type TagPage = { items: Tag[]; nextCursor: string | null; asOf: string; halfLifeDays: number };

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/**
 * Tags: searchable, sortable and paginated compact list. A row opens its values read-only with "Artikel anzeigen"
 * and its votes; "Bearbeiten" opens a dialog for name, manual offset, archiving and merging into another tag.
 */
export function TagSettings({ online, revision, openId, onOpen, onShowArticles, policy, onActiveTags }: SectionProps & { revision: number; policy: TagPolicy | null; onActiveTags: (count: number) => void }) {
  const confirm = useConfirm();
  const [draftQuery, setDraftQuery] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('name');
  const [direction, setDirection] = useState('asc');
  const [showArchived, setShowArchived] = useState(false);
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<TagPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [options, setOptions] = useState<TagRef[]>([]);
  const [suggestions, setSuggestions] = useState<MergeGroup[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, CatalogDraft>>({});
  useUnsavedChanges(!!page && page.items.some(tag => changedParts(tag, drafts[tag.id] ?? {}).length > 0));
  const [editId, setEditId] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const optionsSequence = useRef(0);
  const suggestionsSequence = useRef(0);
  const lastRevision = useRef(revision);

  const loadSuggestions = useCallback(async () => {
    const current = ++suggestionsSequence.current;
    try {
      const result = await request<{ items: MergeGroup[] }>('/api/v1/tags/merge-suggestions');
      if (current === suggestionsSequence.current) setSuggestions(result.items);
    } catch { if (current === suggestionsSequence.current) setSuggestions(null); }
  }, []);

  const loadOptions = useCallback(async () => {
    const current = ++optionsSequence.current;
    try {
      const result = await request<{ items: TagRef[] }>('/api/v1/tags');
      if (current === optionsSequence.current) { setOptions(result.items); onActiveTags(result.items.filter(tag => !tag.archivedAt).length); }
    } catch { /* The merge target list stays as it was; the list itself reports load problems. */ }
  }, [onActiveTags]);
  useEffect(() => {
    if (online) void loadOptions();
    return () => { optionsSequence.current++; suggestionsSequence.current++; };
  }, [online, loadOptions]);
  useEffect(() => {
    if (!online) return;
    let active = true;
    setLoading(true); setLoadError('');
    const params = new URLSearchParams({ query, sort, direction, limit: '50', includeArchived: String(showArchived) });
    if (cursors.length) params.set('cursor', cursors[cursors.length - 1]!);
    request<TagPage>(`/api/v1/preferences/tags?${params}`).then(result => { if (active) setPage(result); })
      .catch(e => { if (active) { setPage(null); setLoadError(message(e)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [online, query, sort, direction, showArchived, cursors, refresh]);
  // Changed preference settings change every preference and invalidate cursors: start again from the first page.
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    setCursors([]); setRefresh(r => r + 1);
  }, [revision]);

  /** Reloads the current page and the merge targets after a write. */
  const reload = useCallback(async () => { setRefresh(r => r + 1); await Promise.all([loadOptions(), loadSuggestions()]); }, [loadOptions, loadSuggestions]);
  const { locked, status, notes, write } = useCatalogWrites(online, reload);
  const busyOrLoading = locked || loading;

  const path = (id: string) => `/api/v1/tags/${encodeURIComponent(id)}`;
  const nameField = (id: string) => `tag-panel-${id}-label`;
  const focusName = (id: string) => () => document.getElementById(nameField(id));
  const editButton = (id: string) => `tag-edit-${id}`;
  const close = (id: string) => {
    setEditId(null); setDrafts(current => clearParts(current, id, ['label', 'offset']));
    requestAnimationFrame(() => document.getElementById(editButton(id))?.focus());
  };
  const create = (label: string) => write(async () => { await request('/api/v1/tags', mutation('POST', { label })); return 'Schlagwort angelegt.'; }, { id: 'create' });

  function save(tag: Tag, event: FormEvent) {
    event.preventDefault();
    const draft = drafts[tag.id] ?? {};
    const parts = changedParts(tag, draft);
    if (!parts.length) return;
    void write(async () => {
      const saved: string[] = []; const failed: string[] = [];
      for (const part of parts) {
        try {
          if (part === 'label') {
            const result = await request<TagRef>(path(tag.id), mutation('PATCH', { label: draft.label }));
            setPage(current => current && { ...current, items: current.items.map(item => item.id === tag.id ? { ...item, label: result.label } : item) });
            saved.push('Name');
          } else {
            const value = parseOffset(draft.offset ?? '');
            if (value === null) throw new Error('Manueller Ausgleich ist keine Zahl');
            await request(`${path(tag.id)}/preference`, mutation('PATCH', { manualOffset: value }));
            setPage(current => current && { ...current, items: current.items.map(item => item.id === tag.id ? { ...item, manualOffset: value } : item) });
            saved.push('Ausgleich');
          }
          setDrafts(current => clearParts(current, tag.id, [part]));
        } catch (e) { failed.push(`${part === 'label' ? 'Name' : 'Ausgleich'}: ${part === 'label' ? catalogError(e) : offsetError(e, 'Schlagwort')}`); }
      }
      if (saved.length) await reload();
      if (failed.length) throw new Error(`${tag.label}: nicht gespeichert – ${failed.join('; ')}. Deine Eingabe bleibt erhalten.`);
      setEditId(null);
      return `${tag.label}: gespeichert (${saved.join(', ')}).`;
    }, { id: tag.id, describe: message, focus: ok => document.getElementById(ok ? editButton(tag.id) : nameField(tag.id)) });
  }
  // With archived tags hidden the row leaves the list: close its editor and keep the focus on the heading.
  const archive = (tag: Tag) => write(async () => {
    await request(path(tag.id), mutation('PATCH', { archived: true }));
    setEditId(null);
    if (!showArchived) onOpen(null);
    return `Schlagwort „${tag.label}“ archiviert.`;
  }, { id: `${tag.id}:actions`, focus: ok => ok && !showArchived ? heading.current : focusName(tag.id)() });
  const merge = async (sourceTags: MergeTag[], target: MergeTag, container: HTMLElement | null, button: HTMLElement | null, noteId?: string) => {
    const names = sourceTags.map(tag => `„${tag.label}“`).join(', ');
    const deletion = sourceTags.length === 1 ? `${names} wird gelöscht.` : 'Die Quell-Schlagwörter werden gelöscht.';
    if (locked || !await confirm({ title: 'Schlagwörter zusammenführen?', message: `${names} in „${target.label}“ zusammenführen? ${deletion}`, confirmLabel: 'Zusammenführen', danger: true })) return;
    void write(async () => {
      await request('/api/v1/tags/merge', mutation('POST', { targetId: target.id, sourceIds: sourceTags.map(tag => tag.id) }));
      onOpen(null); setEditId(null); setDrafts(current => sourceTags.reduce((drafts, tag) => clearParts(drafts, tag.id, ['label', 'offset']), current));
      return `${sourceTags.length === 1 ? 'Schlagwort' : 'Schlagwörter'} ${names} in „${target.label}“ zusammengeführt.`;
    }, { id: noteId, describe: e => `Zusammenführen fehlgeschlagen: ${message(e)}`, container, focus: ok => ok ? heading.current : button });
  };

  const toggleArchived = (checked: boolean) => {
    setCursors([]); setShowArchived(checked);
    if (!checked && page?.items.find(item => item.id === openId)?.archivedAt) onOpen(null);
  };
  const firstPage = () => { setCursors([]); setRefresh(r => r + 1); };

  return <section aria-labelledby="tags-heading" className="space-y-3">
    <SectionHeader id="tags-heading" headingRef={heading} title="Schlagwörter" description="Öffne ein Schlagwort für Präferenz, Stimmen und seine Artikel; „Bearbeiten“ ändert Name und Ausgleich, archiviert oder führt zusammen."
      help="Die Präferenz (−1 bis +1) vergleicht deine Stimmen und Lesesignale zu diesem Ziel mit deinem Durchschnittsartikel; 0 heißt durchschnittlich oder noch keine Signale. Der manuelle Ausgleich zählt wie so viele eigene 👍. Bewertungen erhalten sie nur, wenn „Schlagwort-Präferenzen einbeziehen“ aktiv ist. Archivierte Schlagwörter werden nicht mehr vergeben und können nicht zusammengeführt werden. Sie sind in der Liste ausgeblendet, bis du sie einblendest."
      action={<CreateForm label="Neues Schlagwort" trigger="Schlagwort" button="Schlagwort anlegen" disabled={locked} error={notes.create?.text} create={create} />} />
    <details className="rounded-xl border border-slate-200 bg-surface px-3" onToggle={event => {
      if (event.currentTarget.open && online) void loadSuggestions();
    }}>
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-brand-800">Bereinigungsvorschläge</summary>
      <div className="space-y-3 pb-3 text-sm text-slate-700">
        <p>{policy ? `Ab ${policy.catalogLimit} aktiven Schlagwörtern schlägt der Worker ähnlich benannte Tags vor, mit Ziel ${policy.cleanupTarget}.` : 'Ab der eingestellten Obergrenze aktiver Schlagwörter schlägt der Worker ähnlich benannte Tags vor, mit dem eingestellten Ziel.'} Erst nach deiner Bestätigung werden Zuordnungen und Stimmen übertragen und die Quell-Tags gelöscht. Die Werte stellst du unter „Regeln für automatische Schlagwörter“ ein.</p>
        <p>{policy ? (policy.newTagsPerArticle === 0 ? 'Automatisch werden keine neuen Tags angelegt.' : `Automatisch höchstens ${policy.newTagsPerArticle} neue Tags pro Artikel und keine weiteren ab ${policy.catalogLimit}.`) : 'Automatisch werden nur so viele neue Tags pro Artikel angelegt, wie die Regeln erlauben.'} Manuelles Anlegen bleibt möglich.</p>
        {suggestions?.length ? <ul className="divide-y divide-slate-200">
          {suggestions.map(({ target, sources }) => <li key={target.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <p className="min-w-0 wrap-anywhere"><strong>{target.label}</strong> behalten; {sources.map(tag => `„${tag.label}“`).join(', ')} zusammenführen.</p>
            <button type="button" className={secondary} disabled={locked} onClick={event => void merge(sources, target, event.currentTarget.closest('details'), event.currentTarget)}>
              In {target.label} zusammenführen
            </button>
          </li>)}
        </ul> : <p>{!online ? 'Vorschläge nur online verfügbar.' : suggestions ? 'Keine passenden Vorschläge vorhanden.' : 'Vorschläge werden geladen oder sind gerade nicht verfügbar.'}</p>}
      </div>
    </details>
    <NoteText note={status} />
    {loadError && <p role="alert" className="text-sm text-red-800">{loadError} <button type="button" disabled={!online || locked} onClick={firstPage} className="font-medium underline">Von der ersten Seite neu laden</button></p>}
    <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
      <form onSubmit={e => { e.preventDefault(); setCursors([]); setQuery(draftQuery); }} className="flex min-w-0 gap-2">
        <label className={`${field} min-w-0 flex-1`}>Schlagwörter suchen<input maxLength={200} value={draftQuery} onChange={e => setDraftQuery(e.target.value)} className={input} /></label>
        <button disabled={!online || locked} className={`${secondary} self-end`}>Suchen</button>
      </form>
      <div className="grid grid-cols-2 gap-3 sm:w-72">
        <label className={field}>Sortierung<select value={sort} disabled={!online || locked} onChange={e => { setCursors([]); setSort(e.target.value); }} className={input}><option value="name">Name</option><option value="articles">Artikel</option><option value="votes">Stimmen</option><option value="preference">Präferenz</option><option value="signals">Signale</option><option value="positive">Positive Stimmen</option><option value="negative">Negative Stimmen</option></select></label>
        <label className={field}>Richtung<select value={direction} disabled={!online || locked} onChange={e => { setCursors([]); setDirection(e.target.value); }} className={input}><option value="asc">Aufsteigend</option><option value="desc">Absteigend</option></select></label>
      </div>
    </div>
    <label className="flex min-h-11 w-fit items-center gap-2 text-sm text-slate-800">
      <input type="checkbox" className="size-5 shrink-0" checked={showArchived} disabled={!online || locked} onChange={event => toggleArchived(event.target.checked)} />Archivierte Schlagwörter anzeigen
    </label>
    {loading && online && <p role="status" className="text-sm text-slate-600">Schlagwörter werden geladen…</p>}
    {page && <>
      {!page.items.length && <p className="text-sm text-slate-500">Keine Schlagwörter gefunden.</p>}
      {page.items.length > 0 && <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm">{page.items.map(tag => {
        const isOpen = openId === tag.id;
        const panelId = `tag-panel-${tag.id}`;
        const draft = drafts[tag.id] ?? {};
        const dirty = changedParts(tag, draft).length > 0;
        const targets = editId === tag.id ? options.filter(option => !option.archivedAt && option.id !== tag.id).sort((a, b) => a.label.localeCompare(b.label, 'de')) : [];
        return <li key={tag.id}>
          <button type="button" aria-expanded={isOpen} aria-controls={panelId} onClick={() => onOpen(isOpen ? null : tag.id)}
            className="grid min-h-11 w-full gap-1 px-4 py-3 text-left hover:bg-slate-50 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] sm:items-center sm:gap-4">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 wrap-anywhere font-semibold text-slate-900">{tag.label}</span>
              {tag.archivedAt && <span className={archivedBadge}>Archiviert</span>}
            </span>
            <span className="text-sm text-slate-600">{tag.articleCount} Artikel · Präferenz {signedPreference(tag.preference)}</span>
          </button>
          {isOpen && <div id={panelId} role="group" aria-label={tag.label} className="space-y-4 border-t border-slate-200 bg-slate-50 px-4 py-4">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              <Fact label="Artikel">{tag.articleCount}</Fact>
              <Fact label="Präferenz">{signedPreference(tag.preference)} · {signalCount(tag.signals)} · Stimmen +{tag.positive} / −{tag.negative}</Fact>
              <Fact label="Manueller Ausgleich">{decimal(tag.manualOffset)}</Fact>
            </dl>
            {tag.archivedAt && <p className="text-sm text-slate-700">Archiviert: wird nicht mehr vergeben und kann nicht zusammengeführt werden.</p>}
            <NoteText note={notes[`${tag.id}:actions`]} />
            <div className="flex flex-wrap gap-2">
              <button id={editButton(tag.id)} type="button" disabled={locked} onClick={() => setEditId(tag.id)} className={primary}>Bearbeiten</button>
              <button type="button" onClick={() => onShowArticles({ tags: [tag.id] })} className={secondary}>Artikel anzeigen</button>
            </div>
            <div className="border-t border-slate-200 pt-4"><Votes kind="tags" id={tag.id} name={tag.label} votes={tag.positive + tag.negative} online={online} disabled={locked} onChanged={reload} /></div>
            {editId === tag.id && <Modal title={`Schlagwort bearbeiten: ${tag.label}`} onClose={() => close(tag.id)}>
              <div className="space-y-5">
                <form id={`tag-form-${tag.id}`} className="space-y-4" onSubmit={event => save(tag, event)}>
                  <label className={field}>Name
                    <input id={nameField(tag.id)} required maxLength={200} value={draft.label ?? tag.label} disabled={locked}
                      onChange={event => setDrafts(current => ({ ...current, [tag.id]: { ...current[tag.id], label: event.target.value } }))} className={input} /></label>
                  <div className="flex min-w-0 flex-col gap-1"><label htmlFor={`${panelId}-offset`} className="text-sm font-medium text-slate-700">Manueller Ausgleich</label>
                    <input id={`${panelId}-offset`} type="number" step="any" inputMode="decimal" aria-describedby={`${panelId}-offset-hint`} required value={draft.offset ?? String(tag.manualOffset)} disabled={locked}
                      onChange={event => setDrafts(current => ({ ...current, [tag.id]: { ...current[tag.id], offset: event.target.value } }))} className={input} />
                    <span id={`${panelId}-offset-hint`} className="text-xs text-slate-600">Wird zu den abklingenden Stimmen addiert.</span></div>
                  {notes[tag.id]?.tone === 'error' && <NoteText note={notes[tag.id]} />}
                  <div className="flex flex-row-reverse flex-wrap justify-start gap-2">
                    <button type="submit" disabled={locked || !dirty} className={primary}>Speichern</button>
                    <button type="button" onClick={() => close(tag.id)} className={secondary}>Abbrechen</button>
                  </div>
                </form>
                {notes[`${tag.id}:actions`]?.tone === 'error' && <NoteText note={notes[`${tag.id}:actions`]} />}
                {!tag.archivedAt && <div className="space-y-4 border-t border-slate-200 pt-4">
                  <MergeControl key={tag.id} panelId={panelId} tag={tag} targets={targets} disabled={locked} onMerge={(target, container, button) => void merge([tag], target, container, button, `${tag.id}:actions`)} />
                  <div className="flex flex-wrap items-center gap-3 text-sm text-slate-700">
                    <button type="button" disabled={locked} onClick={() => void archive(tag)} className={`${secondary} text-red-800`}>Archivieren</button>
                    <span>Archivierte Schlagwörter werden nicht mehr vergeben.</span>
                  </div>
                </div>}
              </div>
            </Modal>}
          </div>}
        </li>;
      })}</ul>}
    </>}
    <nav className="flex items-center justify-between gap-2 text-sm text-slate-700" aria-label="Seiten der Schlagwörter">
      <button type="button" disabled={!online || busyOrLoading || !cursors.length} onClick={() => setCursors(c => c.slice(0, -1))} className={secondary}>← Zurück</button>
      <span>Seite {cursors.length + 1}</span>
      <button type="button" disabled={!online || busyOrLoading || !page?.nextCursor} onClick={() => { if (page?.nextCursor) setCursors(c => [...c, page.nextCursor!]); }} className={secondary}>Weiter →</button>
    </nav>
  </section>;
}

/** Merges one tag into an active target after confirmation; the source tag is deleted. */
function MergeControl({ panelId, tag, targets, disabled, onMerge }: { panelId: string; tag: Tag; targets: TagRef[]; disabled: boolean; onMerge: (target: TagRef, container: HTMLElement | null, button: HTMLElement | null) => void }) {
  const [targetId, setTargetId] = useState('');
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const target = targets.find(option => option.id === targetId);
  return <fieldset ref={fieldset} disabled={disabled} aria-labelledby={`${panelId}-merge-heading`} className="min-w-0 space-y-2">
    <SettingHelp topic="Schlagwörter zusammenführen" beside={<span id={`${panelId}-merge-heading`} className="text-sm font-medium text-slate-700">In anderes Schlagwort zusammenführen</span>}>
      Artikel, Stimmen und Quellen-Standards von „{tag.label}“ gehen auf das Ziel über. Die manuellen Ausgleiche werden addiert.
    </SettingHelp>
    <p className="text-sm text-slate-600">„{tag.label}“ wird beim Zusammenführen gelöscht.</p>
    <div className="flex flex-wrap items-end gap-2">
      <label htmlFor={`${panelId}-merge-target`} className="sr-only">Ziel-Schlagwort</label>
      <select id={`${panelId}-merge-target`} value={target ? targetId : ''} onChange={event => setTargetId(event.target.value)} className={`${input} max-w-md flex-1`}>
        <option value="">Ziel-Schlagwort wählen…</option>
        {targets.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
      <button ref={button} type="button" disabled={!target} onClick={() => { if (target) onMerge(target, fieldset.current, button.current); }} className={secondary}>Zusammenführen</button>
    </div>
  </fieldset>;
}
