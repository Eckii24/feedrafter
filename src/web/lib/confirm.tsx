import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';

export type ConfirmRequest = {
  title: string;
  /** What happens and what it can cost; line breaks are kept. */
  message: string;
  /** The label of the confirming button, e.g. "Löschen". */
  confirmLabel: string;
  /** Destructive actions get a red confirming button. */
  danger?: boolean;
};
type Confirm = (request: ConfirmRequest) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/**
 * Asks before an action, in the app's own modal instead of `window.confirm`. Resolves true only on the confirming button;
 * Escape, "Abbrechen" and the backdrop resolve false. The focus returns to where it was before the dialog opened.
 */
export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error('useConfirm needs a ConfirmProvider');
  return confirm;
}

type Open = ConfirmRequest & { resolve: (value: boolean) => void; returnTo: HTMLElement | null };

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const current = useRef<Open | null>(null);
  const confirm = useCallback<Confirm>(request => new Promise<boolean>(resolve => {
    // A second request while one is open answers the first with "no".
    current.current?.resolve(false);
    const returnTo = current.current?.returnTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    current.current = { ...request, resolve, returnTo };
    setOpen(current.current);
  }), []);
  const answer = useCallback((value: boolean) => {
    const answered = current.current;
    if (!answered) return;
    current.current = null;
    setOpen(null);
    answered.returnTo?.focus({ preventScroll: true });
    answered.resolve(value);
  }, []);
  return <ConfirmContext.Provider value={confirm}>
    {children}
    {open && <ConfirmDialog key={open.title + open.message} request={open} onAnswer={answer} />}
  </ConfirmContext.Provider>;
}

function ConfirmDialog({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (value: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    cancel.current?.focus();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  const button = 'min-h-11 rounded-lg px-4 text-sm font-medium sm:min-h-9';
  // Closed before answering: while the modal is open everything outside it is inert, so the focus could not return.
  const finish = (value: boolean) => { ref.current?.close(); onAnswer(value); };
  return <dialog ref={ref} role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-message`}
    onCancel={event => { event.preventDefault(); finish(false); }}
    onClick={event => { if (event.target === ref.current) finish(false); }}
    className="m-auto w-[calc(100vw-1.5rem)] max-w-md rounded-xl bg-surface p-0 text-slate-900 shadow-xl backdrop:bg-black/50">
    <div className="space-y-3 p-4">
      <h2 id={`${id}-title`} className="text-base font-semibold">{request.title}</h2>
      <p id={`${id}-message`} className="whitespace-pre-line text-sm text-slate-700">{request.message}</p>
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <button ref={cancel} type="button" onClick={() => finish(false)} className={`${button} border border-slate-300 bg-surface text-slate-800 hover:bg-slate-50`}>Abbrechen</button>
        <button type="button" onClick={() => finish(true)}
          className={`${button} ${request.danger ? 'border border-red-300 bg-red-50 text-red-800 hover:bg-red-100' : 'border border-primary bg-primary text-white hover:bg-primary-hover'}`}>{request.confirmLabel}</button>
      </div>
    </div>
  </dialog>;
}
