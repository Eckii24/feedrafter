import { useMemo, type ReactNode } from 'react';
import { safeLink } from '../../lib/api';
import { parseMarkdown, type Inline, type List } from './markdown-parser';
import { CodeBlock, MermaidDiagram } from './MermaidDiagram';

// Tailwind ships no typography plugin and its reset removes bullets and indent, so the prose is styled here.
const bullets = ['list-disc', 'list-[circle]', 'list-[square]'];
// Headings sit below the section's own h3, so # becomes h4.
const headings = {
  1: ['h4', 'pt-1 text-base font-semibold text-slate-900'],
  2: ['h5', 'pt-1 text-[0.95rem] font-semibold text-slate-900'],
  3: ['h6', 'pt-1 text-sm font-semibold text-slate-800'],
} as const;

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text': return node.text;
      case 'br': return <br key={index} />;
      case 'code': return <code key={index} className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[0.85em]">{node.text}</code>;
      case 'strong': return <strong key={index} className="font-semibold">{inline(node.children)}</strong>;
      case 'em': return <em key={index}>{inline(node.children)}</em>;
      case 'link': return <a key={index} href={node.href} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline underline-offset-2 hover:text-brand-900">{inline(node.children)}</a>;
    }
  });
}

/**
 * With `collapsible`, an item that has sub-items starts collapsed: the item's own text stays visible as the
 * overview and a coloured chevron at its end shows that details can be opened (native details/summary:
 * keyboard and screen readers get the expanded state for free).
 */
function ListView({ list, depth, collapsible }: { list: List; depth: number; collapsible: boolean }) {
  const Tag = list.ordered ? 'ol' : 'ul';
  return <Tag className={`${list.ordered ? 'list-decimal' : bullets[Math.min(depth, bullets.length - 1)]} space-y-1 pl-6 marker:text-slate-500 ${depth > 0 ? 'mt-1' : ''}`}>
    {list.items.map((item, index) => <li key={index} className="pl-1">
      {item.children && collapsible
        ? <details>
          <summary className="cursor-pointer list-none rounded hover:bg-brand-50 [&::-webkit-details-marker]:hidden">
            {inline(item.content)}
            <span aria-hidden="true" className="ml-1.5 inline-flex translate-y-[-1px] items-center gap-0.5 rounded-full bg-primary py-0.5 pr-2 pl-1 align-middle text-xs font-semibold leading-none text-white shadow-sm [details[open]>summary>&]:bg-brand-100 [details[open]>summary>&]:text-primary [details[open]>summary>&]:shadow-none">
              <svg viewBox="0 0 16 16" className="size-3.5 transition-transform [details[open]>summary>span>&]:rotate-90" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
              {item.children.items.length}
            </span>
          </summary>
          <ListView list={item.children} depth={depth + 1} collapsible />
        </details>
        : <>{inline(item.content)}{item.children && <ListView list={item.children} depth={depth + 1} collapsible={collapsible} />}</>}
    </li>)}
  </Tag>;
}

/**
 * Summary text as React elements (no HTML string, no `dangerouslySetInnerHTML`); links only via `safeLink`.
 * Mermaid blocks become diagrams shown as images (see `MermaidDiagram`). `collapsible`: sub-lists start collapsed.
 */
export function Markdown({ text, collapsible = false }: { text: string; collapsible?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(text, safeLink), [text]);
  return <div className="space-y-2 break-words text-[0.95rem] leading-relaxed text-slate-900">
    {blocks.map((block, index) => {
      if (block.type === 'list') return <ListView key={index} list={block.list} depth={0} collapsible={collapsible} />;
      if (block.type === 'paragraph') return <p key={index}>{inline(block.content)}</p>;
      if (block.type === 'code') return block.lang === 'mermaid' ? <MermaidDiagram key={index} source={block.text} /> : <CodeBlock key={index} text={block.text} />;
      const [Tag, style] = headings[block.level];
      return <Tag key={index} className={style}>{inline(block.content)}</Tag>;
    })}
  </div>;
}
