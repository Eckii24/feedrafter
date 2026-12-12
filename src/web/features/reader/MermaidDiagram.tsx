import { useEffect, useState } from 'react';

type Mermaid = typeof import('mermaid')['default'];

/** Mermaid is large, so it loads only when a summary actually contains a diagram. */
let library: Promise<Mermaid> | null = null;
const load = () => (library ??= import('mermaid').then(module => module.default));
/** Renders one diagram at a time: `initialize` (theme) is global state of the library. */
let queue: Promise<unknown> = Promise.resolve();
let counter = 0;

const isDark = () => document.documentElement.classList.contains('dark');

/** Follows the `dark` class the theme switch sets on the html element. */
function useDarkTheme(): boolean {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDark()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/**
 * Turns Mermaid's SVG into an image URL. As an `<img>` the SVG runs no script, follows no link and cannot style
 * the page, whatever the model wrote; width and height come from the viewBox so the image keeps its natural size.
 */
function imageUrl(svg: string): { url: string; width: number } {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  const [, , width = 0, height = 0] = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  if (width > 0 && height > 0) { root.setAttribute('width', String(width)); root.setAttribute('height', String(height)); }
  root.removeAttribute('style');
  const blob = new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' });
  return { url: URL.createObjectURL(blob), width };
}

async function render(source: string, dark: boolean): Promise<string> {
  const mermaid = await load();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: dark ? 'dark' : 'neutral',
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
    // SVG text instead of HTML in foreignObject, so the image renders the same everywhere.
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  });
  counter += 1;
  const { svg } = await mermaid.render(`summary-diagram-${counter}`, source);
  return svg;
}

/** A ```mermaid block of a summary as a diagram; while loading, or when the code is invalid, its source shows instead. */
export function MermaidDiagram({ source }: { source: string }) {
  const dark = useDarkTheme();
  const [image, setImage] = useState<{ url: string; width: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    // The previous image stays until the new one is ready (e.g. after a theme change).
    const job = queue.then(() => render(source, dark)).then(svg => {
      const next = imageUrl(svg);
      if (current) setImage(next); else URL.revokeObjectURL(next.url);
    }, () => { if (current) { setImage(null); setFailed(true); } });
    queue = job;
    return () => { current = false; };
  }, [source, dark]);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);
  if (!image) return <figure className="space-y-1">
    <CodeBlock text={source} />
    {failed && <figcaption className="text-xs text-slate-600">Das Diagramm konnte nicht dargestellt werden; hier steht sein Quelltext.</figcaption>}
  </figure>;
  return <figure className="space-y-1">
    <div className="overflow-x-auto rounded-lg bg-surface p-2 ring-1 ring-slate-200">
      <img src={image.url} alt="Diagramm zur Zusammenfassung" style={{ width: image.width || undefined }} className="mx-auto h-auto max-w-full" />
    </div>
    <details className="text-xs text-slate-600">
      <summary className="cursor-pointer">Diagramm als Text</summary>
      <CodeBlock text={source} />
    </details>
  </figure>;
}

export function CodeBlock({ text }: { text: string }) {
  return <pre className="overflow-x-auto rounded-lg bg-slate-200/70 p-3 font-mono text-[0.85em] leading-snug text-slate-900"><code>{text}</code></pre>;
}
