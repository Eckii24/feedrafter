import { describe, expect, it } from 'vitest';
import { safeLink } from '../../src/web/lib/safe-link.js';
import { parseMarkdown, type Block, type Inline, type List } from '../../src/web/features/reader/markdown-parser.js';

const parse = (text: string) => parseMarkdown(text, safeLink);
/** Plain text of inline nodes, so list and nesting assertions stay short. */
const flat = (nodes: Inline[]): string => nodes.map(node => node.type === 'text' || node.type === 'code' ? node.text : node.type === 'br' ? '\n' : flat(node.children)).join('');
type Shape = [string, Shape[]];
const shape = (list: List): Shape[] => list.items.map(item => [flat(item.content), item.children ? shape(item.children) : []]);
const listOf = (block: Block | undefined) => { if (block?.type !== 'list') throw new Error('not a list'); return block.list; };

describe('parseMarkdown blocks', () => {
  it('splits paragraphs at blank lines and keeps single line breaks (legacy plain text)', () => {
    const blocks = parse('Erste Zeile\nZweite Zeile\n\nNeuer Absatz');
    expect(blocks.map(block => block.type)).toEqual(['paragraph', 'paragraph']);
    expect(blocks[0]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'Erste Zeile' }, { type: 'br' }, { type: 'text', text: 'Zweite Zeile' }] });
  });

  it('reads headings # to ### and clamps deeper ones; a hash without space is text', () => {
    expect(parse('# A\n## B\n### C\n#### D').map(block => block.type === 'heading' ? block.level : 0)).toEqual([1, 2, 3, 3]);
    expect(parse('#hashtag')[0]?.type).toBe('paragraph');
  });

  it('nests unordered lists by 2 spaces, 4 spaces and tabs', () => {
    for (const unit of ['  ', '    ', '\t']) {
      const blocks = parse(`- Eins\n${unit}- Eins-a\n${unit}${unit}- Eins-a-i\n${unit}- Eins-b\n- Zwei`);
      expect(blocks).toHaveLength(1);
      expect(shape(listOf(blocks[0]))).toEqual([['Eins', [['Eins-a', [['Eins-a-i', []]]], ['Eins-b', []]]], ['Zwei', []]]);
    }
  });

  it('mixes * and - markers and ordered lists, including ordered inside unordered', () => {
    const list = listOf(parse('* Punkt\n  1. Schritt A\n  2. Schritt B\n* Nächster')[0]);
    expect(list.ordered).toBe(false);
    expect(shape(list)).toEqual([['Punkt', [['Schritt A', []], ['Schritt B', []]]], ['Nächster', []]]);
    expect(list.items[0]?.children?.ordered).toBe(true);
  });

  it('closes nesting when indentation shrinks and starts a new list after a paragraph', () => {
    const blocks = parse('- a\n  - b\n    - c\n- d\n\nText dazwischen\n\n1. x\n2. y');
    expect(blocks.map(block => block.type)).toEqual(['list', 'paragraph', 'list']);
    expect(shape(listOf(blocks[0]))).toEqual([['a', [['b', [['c', []]]]]], ['d', []]]);
    expect(listOf(blocks[2]).ordered).toBe(true);
  });

  it('continues a list item on an indented line and ends the list on an unindented one', () => {
    const blocks = parse('- lang\n  weiter\nSchluss');
    expect(blocks.map(block => block.type)).toEqual(['list', 'paragraph']);
    expect(shape(listOf(blocks[0]))).toEqual([['lang\nweiter', []]]);
  });

  it('starts a new top-level list when the marker kind changes', () => {
    const blocks = parse('- a\n- b\n\n1. x\n2. y\n- z');
    expect(blocks.map(block => block.type === 'list' ? (block.list.ordered ? 'ol' : 'ul') : block.type)).toEqual(['ul', 'ol', 'ul']);
  });

  it('keeps a list together across a blank line', () => {
    expect(shape(listOf(parse('- a\n\n- b')[0]))).toEqual([['a', []], ['b', []]]);
  });

  it('does not take bold at line start or a lone dash for a list', () => {
    expect(parse('**TL;DR:** kurz')[0]?.type).toBe('paragraph');
    expect(parse('-kein Listenpunkt')[0]?.type).toBe('paragraph');
  });
});

describe('parseMarkdown inline', () => {
  const inline = (text: string) => { const block = parse(text)[0]; if (block?.type !== 'paragraph') throw new Error('not a paragraph'); return block.content; };

  it('reads bold, italic, underscore italic and code', () => {
    expect(inline('a **fett** b *kursiv* c _auch_ `x < y`')).toEqual([
      { type: 'text', text: 'a ' }, { type: 'strong', children: [{ type: 'text', text: 'fett' }] }, { type: 'text', text: ' b ' },
      { type: 'em', children: [{ type: 'text', text: 'kursiv' }] }, { type: 'text', text: ' c ' }, { type: 'em', children: [{ type: 'text', text: 'auch' }] },
      { type: 'text', text: ' ' }, { type: 'code', text: 'x < y' },
    ]);
  });

  it('nests italic in bold and leaves code content literal', () => {
    expect(inline('**a *b* c**')).toEqual([{ type: 'strong', children: [{ type: 'text', text: 'a ' }, { type: 'em', children: [{ type: 'text', text: 'b' }] }, { type: 'text', text: ' c' }] }]);
    expect(inline('`**nicht fett**`')).toEqual([{ type: 'code', text: '**nicht fett**' }]);
  });

  it('keeps unmatched markers, snake_case and spaced asterisks as text', () => {
    for (const text of ['5 * 3 * 2', 'ein_snake_case_name', 'offen **fett', 'offen *kursiv', 'a ** b', 'ein `offener code']) expect(flat(inline(text))).toBe(text);
    expect(inline('ein_snake_case_name')).toEqual([{ type: 'text', text: 'ein_snake_case_name' }]);
  });

  it('turns safe links into link nodes with their label', () => {
    expect(inline('Siehe [die **Quelle**](https://example.org/a_(b)) jetzt')).toEqual([
      { type: 'text', text: 'Siehe ' },
      { type: 'link', href: 'https://example.org/a_(b)', children: [{ type: 'text', text: 'die ' }, { type: 'strong', children: [{ type: 'text', text: 'Quelle' }] }] },
      { type: 'text', text: ' jetzt' },
    ]);
  });

  it('never creates a link for javascript:, data: or relative targets; only the label stays', () => {
    for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', '/intern', 'mailto:a@b.de']) {
      const nodes = inline(`[Klick mich](${url})`);
      expect(JSON.stringify(nodes)).not.toContain('"link"');
      expect(flat(nodes)).toBe('Klick mich');
      expect(JSON.stringify(nodes)).not.toContain(url.slice(0, 5));
    }
  });

  it('treats raw HTML as text', () => {
    expect(inline('<img src=x onerror=alert(1)>')).toEqual([{ type: 'text', text: '<img src=x onerror=alert(1)>' }]);
  });

  it('honours backslash escapes', () => {
    expect(inline('\\*kein Stern\\*')).toEqual([{ type: 'text', text: '*kein Stern*' }]);
  });
});

describe('parseMarkdown fenced code blocks', () => {
  it('reads a mermaid block between other blocks, keeping its lines and indentation verbatim', () => {
    const blocks = parse('**TL;DR:** Kurz.\n\n```mermaid\nflowchart LR\n  A["**nicht fett**"] --> B\n\n  B --> C\n```\n- Punkt');
    expect(blocks.map(block => block.type)).toEqual(['paragraph', 'code', 'list']);
    expect(blocks[1]).toEqual({ type: 'code', lang: 'mermaid', text: 'flowchart LR\n  A["**nicht fett**"] --> B\n\n  B --> C' });
  });

  it('accepts tildes, longer fences, an unnamed language and upper case; a shorter or other fence does not close', () => {
    expect(parse('~~~~ Mermaid\na\n~~~\n```\nb\n~~~~')).toEqual([{ type: 'code', lang: 'mermaid', text: 'a\n~~~\n```\nb' }]);
    expect(parse('```\nx\n```')).toEqual([{ type: 'code', lang: '', text: 'x' }]);
  });

  it('ends a list at a fence inside an item and removes the fence indentation from the block', () => {
    const blocks = parse('- Ablauf:\n  ```mermaid\n  flowchart TD\n    A --> B\n  ```\n- weiter');
    expect(blocks.map(block => block.type)).toEqual(['list', 'code', 'list']);
    expect(blocks[1]).toEqual({ type: 'code', lang: 'mermaid', text: 'flowchart TD\n  A --> B' });
  });

  it('runs an unclosed fence to the end and leaves inline backtick runs alone', () => {
    expect(parse('Text\n```mermaid\nflowchart LR')).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Text' }] }, { type: 'code', lang: 'mermaid', text: 'flowchart LR' }]);
    expect(parse('Ein ```inline``` Stück')[0]?.type).toBe('paragraph');
  });
});
