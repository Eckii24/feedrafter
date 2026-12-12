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

function ListView({ list, depth }: { list: List; depth: number }) {
  const Tag = list.ordered ? 'ol' : 'ul';
  return <Tag className={`${list.ordered ? 'list-decimal' : bullets[Math.min(depth, bullets.length - 1)]} space-y-1 pl-6 marker:text-slate-500 ${depth > 0 ? 'mt-1' : ''}`}>
    {list.items.map((item, index) => <li key={index} className="pl-1">
      {inline(item.content)}
      {item.children && <ListView list={item.children} depth={depth + 1} />}
    </li>)}
  </Tag>;
}

/**
 * Summary text as React elements (no HTML string, no `dangerouslySetInnerHTML`); links only via `safeLink`.
 * Mermaid blocks become diagrams shown as images (see `MermaidDiagram`).
 */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text, safeLink), [text]);
  return <div className="space-y-2 break-words text-[0.95rem] leading-relaxed text-slate-900">
    {blocks.map((block, index) => {
      if (block.type === 'list') return <ListView key={index} list={block.list} depth={0} />;
      if (block.type === 'paragraph') return <p key={index}>{inline(block.content)}</p>;
      if (block.type === 'code') return block.lang === 'mermaid' ? <MermaidDiagram key={index} source={block.text} /> : <CodeBlock key={index} text={block.text} />;
      const [Tag, style] = headings[block.level];
      return <Tag key={index} className={style}>{inline(block.content)}</Tag>;
    })}
  </div>;
}
