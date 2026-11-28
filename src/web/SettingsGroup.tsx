import { useState, type ReactNode } from 'react';

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const [initiallyOpen] = useState(() => !window.matchMedia('(max-width: 700px)').matches);
  return <details className="settings-group" open={initiallyOpen}><summary>{title}</summary>{children}</details>;
}
