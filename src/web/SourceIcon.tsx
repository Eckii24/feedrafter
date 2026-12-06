import { useState } from 'react';

/** Favicon of the source; a neutral square while unknown or when the image does not load. */
export function SourceIcon({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span aria-hidden="true" className="size-4 shrink-0 rounded-sm bg-slate-200" />;
  return <img src={src} alt="" width={16} height={16} loading="lazy" onError={() => setFailed(true)} className="size-4 shrink-0 rounded-sm" />;
}
