import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { TAG_POLICY_BOUNDS, type TagPolicy } from '../../../shared/tag-policy';
import { HttpError, mutation, request } from '../../lib/api';
import { catalogFill, policyDirty, readPolicyDraft, shownValue, type PolicyDraft, type PolicyField } from './tag-policy-form';
import { field, input, NoteText, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
const path = '/api/v1/settings/tag-policy';

/**
 * The stored tag policy. A read that started before or during a save never replaces the saved value
 * (odd generations mean a save is in flight).
 */
export function useTagPolicy(online: boolean) {
  const [policy, setPolicy] = useState<TagPolicy | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const saves = useRef(0);
  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    request<TagPolicy>(path)
      .then(result => { if (current()) { setPolicy(result); setError(''); } })
      .catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);
  const reload = useCallback(() => setRetry(value => value + 1), []);
  const save = useCallback(async (next: TagPolicy) => {
    saves.current++;
    try {
      const stored = await request<TagPolicy>(path, mutation('PATCH', next));
      setPolicy(stored); setError('');
      return stored;
    } finally { saves.current++; }
  }, []);
  return { policy, error, reload, save };
}

export type TagPolicyState = ReturnType<typeof useTagPolicy>;

const labels: Record<PolicyField, string> = { catalogLimit: 'Obergrenze aktiver Schlagwörter', newTagsPerArticle: 'Neue Schlagwörter pro Artikel', cleanupTarget: 'Ziel der Bereinigung' };
const fieldId = (name: PolicyField) => `tag-policy-${name}`;

/** Compact form for the automatic tag policy; `activeTags` is the current number of non-archived tags. */
export function TagPolicySettings({ online, activeTags, state }: { online: boolean; activeTags: number | null; state: TagPolicyState }) {
  const { policy, error, reload, save } = state;
  const [draft, setDraft] = useState<PolicyDraft>({});
  const [note, setNote] = useState<Note | null>(null);
  const [invalid, setInvalid] = useState<PolicyField | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = useRef<HTMLButtonElement>(null);
  const focus = useFocusRestore(busy);
  const locked = !online || !navigator.onLine || busy || !policy;
  useUnsavedChanges(!!policy && policyDirty(policy, draft));
  const { catalogLimit: limit, newTagsPerArticle: perArticle } = TAG_POLICY_BOUNDS;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !policy) return;
    if (!policyDirty(policy, draft)) { setInvalid(null); setNote({ tone: 'ok', text: 'Keine Änderungen zu speichern.' }); return; }
    const read = readPolicyDraft(policy, draft);
    if (!read.ok) {
      setInvalid(read.field); setNote({ tone: 'error', text: read.message });
      document.getElementById(fieldId(read.field))?.focus();
      return;
    }
    setInvalid(null); setNote(null); setBusy(true);
    focus.start(event.currentTarget);
    try {
      await save(read.policy);
      setDraft({});
      setNote({ tone: 'ok', text: 'Regeln gespeichert. Sie gelten ab sofort; Zuordnungen, die noch mit den alten Regeln laufen, werden verworfen.' });
    } catch (e) {
      setNote({ tone: 'error', text: e instanceof HttpError && e.status === 400 ? `Der Server hat die Werte abgelehnt: ${e.message}` : message(e) });
    } finally { setBusy(false); focus.finish(submit.current); }
  }

  const numberInput = (name: PolicyField, bounds: { min: number; max?: number }) => <input id={fieldId(name)} type="number" inputMode="numeric" step={1} min={bounds.min} max={bounds.max} required
    value={policy ? shownValue(policy, draft, name) : ''} disabled={locked} aria-invalid={invalid === name} aria-describedby={`${fieldId(name)}-hint`}
    onChange={event => { setDraft(current => ({ ...current, [name]: event.target.value })); if (invalid === name) { setInvalid(null); setNote(null); } }} className={input} />;
  const hint = (name: PolicyField, text: string) => <span id={`${fieldId(name)}-hint`} className="text-xs font-normal text-slate-600">{text}{policy ? ` Gespeichert: ${policy[name]}.` : ''}</span>;

  return <section aria-labelledby="tag-policy-heading" className="space-y-3">
    <div>
      <h2 id="tag-policy-heading" className="text-lg font-semibold text-slate-900">Regeln für automatische Schlagwörter</h2>
      <p className="mt-1 text-sm text-slate-600">
        Legt fest, wie viele Schlagwörter die automatische Verschlagwortung anlegen darf. Manuell angelegte Schlagwörter sind nie begrenzt.
      </p>
      <p className="mt-1 text-sm text-slate-700" data-testid="tag-policy-count">
        {activeTags === null ? (online ? 'Aktive Schlagwörter werden geladen…' : 'Die Anzahl aktiver Schlagwörter ist nur online verfügbar.')
          : <>Aktuell {activeTags === 1 ? '1 aktives Schlagwort' : `${activeTags} aktive Schlagwörter`} (archivierte zählen nicht).{policy ? ` ${catalogFill(activeTags, policy)}` : ''}</>}
      </p>
    </div>
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="text-sm text-red-800">{error}</p>
      {online && <button type="button" onClick={reload} className={secondary}>Erneut laden</button>}</div>}
    {!policy && !error && <p className="text-sm text-slate-600">{online ? 'Regeln werden geladen…' : 'Die Regeln sind nur online verfügbar.'}</p>}
    {policy && <form noValidate className="space-y-4" onSubmit={event => void onSubmit(event)}>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className={field}>
          <SettingHelp topic="Obergrenze aktiver Schlagwörter" beside={<label htmlFor={fieldId('catalogLimit')}>{labels.catalogLimit}</label>}>
            Sind so viele Schlagwörter aktiv, legt die automatische Verschlagwortung keine neuen mehr an. Vorhandene Schlagwörter werden weiter zugeordnet, und du kannst jederzeit selbst welche anlegen. Eine niedrigere Obergrenze löscht keine Schlagwörter.
          </SettingHelp>
          {numberInput('catalogLimit', limit)}
          {hint('catalogLimit', `Erlaubt: ${limit.min} bis ${limit.max}.`)}
        </div>
        <div className={field}>
          <SettingHelp topic="Neue Schlagwörter pro Artikel" beside={<label htmlFor={fieldId('newTagsPerArticle')}>{labels.newTagsPerArticle}</label>}>
            So viele noch nicht vorhandene Schlagwörter darf die automatische Verschlagwortung pro Artikel höchstens anlegen. Bei 0 vergibt sie nur vorhandene Schlagwörter.
          </SettingHelp>
          {numberInput('newTagsPerArticle', perArticle)}
          {hint('newTagsPerArticle', `Erlaubt: ${perArticle.min} bis ${perArticle.max}.`)}
        </div>
        <div className={field}>
          <SettingHelp topic="Ziel der Bereinigung" beside={<label htmlFor={fieldId('cleanupTarget')}>{labels.cleanupTarget}</label>}>
            Erreichen die aktiven Schlagwörter die Obergrenze, schlägt der Worker ähnlich benannte Schlagwörter zum Zusammenführen vor, bis diese Zahl erreicht wäre. Es wird nichts automatisch zusammengeführt: Das passiert erst, wenn du einen Vorschlag bestätigst.
          </SettingHelp>
          {numberInput('cleanupTarget', { min: 1 })}
          {hint('cleanupTarget', 'Mindestens 1 und unter der Obergrenze.')}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button ref={submit} type="submit" disabled={locked} className={primary}>Regeln speichern</button>
        <NoteText note={note} />
      </div>
    </form>}
  </section>;
}
