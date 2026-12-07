import { useState } from 'react';
import { LimitsSection } from './LimitsSection';
import { ModelsSection } from './ModelsSection';
import { UsageSection } from './UsageSection';
import { offlineNotice } from './settings-ui';

/**
 * The "KI & Limits" tab: which models run and how much work they may do (the import schedule lives under "Quellen & Import"). One section component per concern, each loading
 * and saving on its own. To add a concern (the model roles are one), write a section with its own heading,
 * endpoint and notes, and render it here; only share state between sections when one shows what another saves,
 * as the usage table does with the limits.
 */
export function ProcessingSettings({ online }: { online: boolean }) {
  // Bumped when a limit is saved, so the usage table reloads and shows today's count against the new limit.
  const [limitsRevision, setLimitsRevision] = useState(0);
  return <div className="space-y-8">
    {!online && <p role="status" className={offlineNotice}>Offline. Modelle und Limits sind nicht änderbar.</p>}
    <ModelsSection online={online} />
    <LimitsSection online={online} onSaved={() => setLimitsRevision(r => r + 1)} />
    <UsageSection online={online} revision={limitsRevision} />
  </div>;
}
