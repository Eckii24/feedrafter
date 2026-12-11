import { useEffect, useId } from 'react';

/**
 * Forms with edits that are not saved yet, by component. Settings forms register here; leaving the settings
 * (back to the reader, browser Back, reload or closing the tab) asks first while any is registered.
 */
const unsaved = new Set<string>();

function onBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  // Older browsers need a return value to show their own prompt.
  event.returnValue = '';
}

function sync() {
  if (unsaved.size) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
}

/** Registers `dirty` for this component while it is mounted. */
export function useUnsavedChanges(dirty: boolean) {
  const id = useId();
  useEffect(() => {
    if (!dirty) return;
    unsaved.add(id); sync();
    return () => { unsaved.delete(id); sync(); };
  }, [dirty, id]);
}

export function hasUnsavedChanges(): boolean { return unsaved.size > 0; }

export const discardRequest = {
  title: 'Ungespeicherte Änderungen verwerfen?',
  message: 'In den Einstellungen sind Änderungen noch nicht gespeichert. Beim Verlassen gehen sie verloren.',
  confirmLabel: 'Verwerfen',
  danger: true,
} as const;
