import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { ActionBar } from '../../lib/ActionBar';
import { HttpError } from '../../lib/api';
import { without } from './settings-logic';

export type Note = { tone: 'ok' | 'error'; text: string };
/** Opens the reader with every article of one source, tag or category ("Artikel anzeigen"). */
export type ShowArticles = (next: { sources?: string[]; tags?: string[]; categories?: string[] }) => void;

export const field = 'wrap-anywhere flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700';
export const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-normal text-slate-900 disabled:bg-slate-100 disabled:text-slate-500';
export const primary = 'min-h-11 shrink-0 rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-white disabled:border-slate-300 disabled:bg-slate-200 disabled:text-slate-600';
export const secondary = 'min-h-11 shrink-0 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
export const badge = 'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1';
export const archivedBadge = `${badge} bg-amber-50 text-amber-900 ring-amber-200`;
export const protectedBadge = `${badge} bg-brand-50 text-brand-900 ring-brand-100`;
export const offlineNotice = 'rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200';
export const decimal = (value: number) => value.toLocaleString('de-DE', { maximumFractionDigits: 2 });

/** Inline disclosure: stays in the field's layout, including inside clipped editors on mobile. */
export function SettingHelp({ topic, beside, children }: { topic: string; beside: ReactNode; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <div className="min-w-0">
    <div className="flex items-center gap-1">
      {beside}
      <button type="button" aria-label={`Info: ${topic}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}
        onKeyDown={event => { if (open && event.key === 'Escape') { event.stopPropagation(); setOpen(false); } }}
        className="grid size-11 shrink-0 place-items-center rounded-lg text-brand-700 hover:bg-brand-100 focus-visible:ring-2 focus-visible:ring-brand-700 sm:size-8">
        <span aria-hidden="true" className={`grid size-5 place-items-center rounded-full border border-current text-xs font-semibold ${open ? 'bg-primary text-white' : ''}`}>i</span>
      </button>
    </div>
    <p id={id} hidden={!open} className="mt-1 wrap-anywhere rounded-lg bg-brand-50 px-3 py-2 text-sm font-normal text-brand-900 ring-1 ring-brand-100">{children}</p>
  </div>;
}

/** Inline result of a write: errors are alerts, confirmations are polite status messages. */
export function NoteText({ note }: { note: Note | null | undefined }): ReactNode {
  if (!note) return null;
  return note.tone === 'error' ? <p role="alert" className="text-sm text-red-800">{note.text}</p> : <p role="status" className="text-sm text-emerald-800">{note.text}</p>;
}

/** Restores focus to `destination` after a request, unless the user moved focus meanwhile. */
export function useFocusRestore(busy: boolean) {
  const tracking = useRef<{ moved: boolean; stop: () => void } | null>(null);
  const [destination, setDestination] = useState<HTMLElement | null>(null);
  useEffect(() => () => { tracking.current?.stop(); }, []);
  useEffect(() => {
    if (busy || !destination) return;
    const current = tracking.current;
    current?.stop();
    tracking.current = null;
    if (current && !current.moved && document.activeElement === document.body) destination.focus();
    setDestination(null);
  }, [busy, destination]);
  /** Call before the request with an element that contains the focus (`document.body` for "anywhere"). */
  function start(container: HTMLElement | null) {
    tracking.current?.stop();
    tracking.current = null;
    if (!container?.contains(document.activeElement)) return;
    const current = { moved: false, stop: () => document.removeEventListener('focusin', onFocus) };
    function onFocus() { current.moved = true; }
    tracking.current = current;
    document.addEventListener('focusin', onFocus);
  }
  return { start, finish: setDestination };
}

/** Error text for catalog writes; the server's own message stays visible for everything but name problems. */
export function catalogError(e: unknown): string {
  if (e instanceof HttpError && e.status === 409) return 'Dieser Name existiert bereits.';
  if (e instanceof HttpError && e.status === 400) return 'Der Name ist ungültig.';
  return e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
}

/** Error text for a manual offset write; `subject` names the entry kind for a 404 ("Schlagwort nicht gefunden"). */
export function offsetError(e: unknown, subject: string): string {
  if (e instanceof HttpError && e.status === 400) return 'Ungültige Eingabe';
  if (e instanceof HttpError && e.status === 404) return `${subject} nicht gefunden`;
  return e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';
}

type WriteOptions = {
  /** Entry whose editor shows a failure; without it a failure goes to the section status. */
  id?: string;
  describe?: (e: unknown) => string;
  /** Element that contains the focus before the request; passing `focus` enables restoring it afterwards. */
  container?: HTMLElement | null;
  focus?: (ok: boolean) => HTMLElement | null;
};

/**
 * Serialised catalog writes: one request at a time, confirmation or failure message, then `reload`
 * (which must not throw). Offline or while another write runs, `write` does nothing and returns false.
 */
export function useCatalogWrites(online: boolean, reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Note | null>(null);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const focus = useFocusRestore(busy);
  const locked = !online || !navigator.onLine || busy;
  async function write(send: () => Promise<string>, options: WriteOptions = {}): Promise<boolean> {
    if (locked) return false;
    if (options.focus) focus.start(options.container ?? document.body);
    setBusy(true); setStatus(null);
    const { id } = options;
    if (id) setNotes(current => without(current, id));
    let ok = false;
    try { setStatus({ tone: 'ok', text: await send() }); ok = true; await reload(); }
    catch (e) {
      const note: Note = { tone: 'error', text: (options.describe ?? catalogError)(e) };
      if (id) setNotes(current => ({ ...current, [id]: note })); else setStatus(note);
    } finally {
      setBusy(false);
      if (options.focus) focus.finish(options.focus(ok));
    }
    return ok;
  }
  return { busy, locked, status, notes, write };
}

/**
 * Save/discard for the open editor, pinned to the viewport bottom while it has unsaved changes.
 * Saving submits the editor's form (`formId`), so the editor stays the single source of truth.
 */
export function SaveBar({ name, formId, canSave, onDiscard }: { name: string; formId: string; canSave: boolean; onDiscard: () => void }) {
  return <ActionBar label="Ungespeicherte Änderungen">
    <p className="wrap-anywhere mr-auto min-w-0 text-sm font-medium text-amber-900">{name}: ungespeicherte Änderungen</p>
    <button type="button" onClick={onDiscard} className={secondary}>Verwerfen</button>
    <button type="submit" form={formId} disabled={!canSave} className={primary}>Speichern</button>
  </ActionBar>;
}

/**
 * Modal dialog on the native `<dialog>` (focus trap, Escape and backdrop come from the browser). Mounted only while open;
 * closing by Escape, the close button or a click on the backdrop calls `onClose`.
 */
export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const dialog = ref.current;
    // A field focused on mount (autoFocus) keeps the focus; otherwise start in the first enabled field, not on the close button.
    const focused = dialog?.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    (focused ?? dialog?.querySelector<HTMLElement>('input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)'))?.focus();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} aria-labelledby={headingId} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === ref.current) onClose(); }}
    className={`m-auto max-h-[90dvh] w-[calc(100vw-1.5rem)] overflow-auto rounded-xl bg-surface p-0 text-slate-900 shadow-xl backdrop:bg-black/50 ${wide ? 'max-w-3xl' : 'max-w-lg'}`}>
    <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
      <h2 id={headingId} className="text-base font-semibold">{title}</h2>
      <button type="button" aria-label="Schließen" onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 sm:size-9">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="size-5"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </button>
    </div>
    <div className="p-4">{children}</div>
  </dialog>;
}

/** The "+" button that opens a create dialog; one look for every list. */
export function AddButton({ label, disabled, onClick, buttonRef }: { label: string; disabled?: boolean; onClick: () => void; buttonRef?: (node: HTMLButtonElement | null) => void }) {
  return <button ref={buttonRef} type="button" disabled={disabled} onClick={onClick} aria-label={`${label} hinzufügen`} title={`${label} hinzufügen`}
    className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-primary bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-hover disabled:border-slate-300 disabled:bg-slate-200 disabled:text-slate-600">
    <span aria-hidden="true" className="text-lg leading-none">+</span>{label}
  </button>;
}

/** Heading row of a settings section: title (with optional help), a short description and the section's add action. */
export function SectionHeader({ id, title, help, description, action, headingRef }: { id: string; title: string; help?: ReactNode; description?: ReactNode; action?: ReactNode; headingRef?: Ref<HTMLHeadingElement> }) {
  const heading = <h2 ref={headingRef} id={id} tabIndex={-1} className="text-lg font-semibold text-slate-900 focus:outline-none">{title}</h2>;
  return <div className="space-y-1">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {help ? <SettingHelp topic={title} beside={heading}>{help}</SettingHelp> : heading}
      {action}
    </div>
    {description && <p className="text-sm text-slate-600">{description}</p>}
  </div>;
}

/** "+" button plus a dialog with one name field; `create` resolves true when the entry was saved (the dialog closes). */
export function CreateForm({ label, button, trigger, disabled, error, create }: { label: string; button: string; trigger: string; disabled: boolean; error?: string; create: (label: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = () => { setOpen(false); setValue(''); requestAnimationFrame(() => triggerRef.current?.focus()); };
  return <>
    <AddButton label={trigger} disabled={disabled} onClick={() => setOpen(true)} buttonRef={node => { triggerRef.current = node; }} />
    {open && <Modal title={button} onClose={close}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); void create(value).then(ok => { if (ok) close(); }); }}>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <label className={field}>{label}<input autoFocus required maxLength={200} value={value} onChange={e => setValue(e.target.value)} className={input} /></label>
        {/* Primary first in tab order, shown on the right. */}
        <div className="flex flex-row-reverse flex-wrap justify-start gap-2">
          <button disabled={disabled} className={primary}>{button}</button>
          <button type="button" onClick={close} className={secondary}>Abbrechen</button>
        </div>
      </form>
    </Modal>}
  </>;
}

/** One read-only value of an opened entry, inside a `<dl>`. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-slate-500">{label}</dt><dd className="wrap-anywhere text-slate-900">{children}</dd></div>;
}

/** Sort choice of a settings list; names ascend, counts and weights descend. */
export function SortSelect({ id, value, options, onChange, disabled }: { id: string; value: string; options: Record<string, string>; onChange(value: string): void; disabled?: boolean }) {
  return <div className="flex items-center gap-2">
    <label htmlFor={id} className="text-sm font-medium text-slate-700">Sortierung</label>
    <select id={id} value={value} disabled={disabled} onChange={event => onChange(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-surface px-3 text-sm text-slate-900 sm:min-h-9">
      {Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </div>;
}
