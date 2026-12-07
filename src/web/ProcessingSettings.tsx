import { useState } from 'react';
import { ImportSection } from './ImportSection';
import { LimitsSection } from './LimitsSection';
import { ModelsSection } from './ModelsSection';
import { UsageSection } from './UsageSection';
import { offlineNotice } from './settings-ui';

/**
 * The "Verarbeitung" tab: how much work is started and when. One section component per concern, each loading
 * and saving on its own. To add a concern (the model roles are one), write a section with its own heading,
 * endpoint and notes, and render it here; only share state between sections when one shows what another saves,
 * as the usage table does with the limits.
 */
export function ProcessingSettings({ online }: { online: boolean }) {
  // Bumped when a limit is saved, so the usage table reloads and shows today's count against the new limit.
  const [limitsRevision, setLimitsRevision] = useState(0);
  return <div className="space-y-8">
    {!online && <p role="status" className={offlineNotice}>Offline. Limits, Modelle und Import sind nicht änderbar.</p>}
    <LimitsSection online={online} onSaved={() => setLimitsRevision(r => r + 1)} />
    <UsageSection online={online} revision={limitsRevision} />
    <ModelsSection online={online} />
    <ImportSection online={online} />
  </div>;
}
