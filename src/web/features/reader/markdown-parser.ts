/**
 * Small, forgiving Markdown parser for summaries. Pure: text in, a typed tree out, so React renders elements
 * and no HTML string is ever built. Supported: paragraphs, headings (#–###), nested ordered and unordered lists
 * (by indentation), fenced code blocks (``` or ~~~, with an optional language such as `mermaid`), **bold**,
 * *italic* / _italic_, `code` and [text](url). Everything else stays plain text,
 * so legacy plain-text summaries read as before (line breaks are kept).
 */
export type Inline =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };
export type ListItem = { content: Inline[]; children: List | null };
export type List = { ordered: boolean; items: ListItem[] };
export type Block =
  | { type: 'paragraph'; content: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; content: Inline[] }
  | { type: 'list'; list: List }
  | { type: 'code'; lang: string; text: string };

/** Maps a link target to a safe href, or null when it must not become a link (e.g. `javascript:`). */
export type LinkPolicy = (url: string) => string | null;

type DraftList = { ordered: boolean; items: { text: string; children: DraftList | null }[] };
type Draft = { type: 'paragraph' | 'heading'; level: 1 | 2 | 3; text: string } | { type: 'list'; list: DraftList } | { type: 'code'; lang: string; text: string };

const itemPattern = /^([ \t]*)([-*+]|\d+\.)[ \t]+(\S.*)$/;
const headingPattern = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
/** Opening fence: 3+ backticks or tildes, then an optional language word; the info string of a backtick fence has no backtick. */
const fencePattern = /^([ \t]*)(`{3,}|~{3,})[ \t]*([\w+-]*)[^`]*$/;
/** Columns of leading whitespace; a tab counts as one 4-space level. */
const indentOf = (line: string) => [...(/^[ \t]*/.exec(line)?.[0] ?? '')].reduce((sum, char) => sum + (char === '\t' ? 4 : 1), 0);

/** Removes up to `columns` of leading whitespace (the fence's own indentation) from a line inside the block. */
function dedent(line: string, columns: number): string {
  let at = 0;
  for (let used = 0; at < line.length && used < columns && (line[at] === ' ' || line[at] === '\t'); at += 1) used += line[at] === '\t' ? 4 : 1;
  return line.slice(at);
}

export function parseMarkdown(source: string, link: LinkPolicy): Block[] {
  const drafts: Draft[] = [];
  let paragraph: string[] = [];
  // Open lists from the outermost down; `indent` is the column of the marker that started each level.
  let stack: { indent: number; list: DraftList }[] = [];
  let last: DraftList['items'][number] | null = null;
  let afterBlank = false;
  // An open fenced block: its fence, the indentation removed from its lines, and the lines so far.
  let fence: { marker: string; indent: number; lang: string; lines: string[] } | null = null;
  const flush = () => {
    if (paragraph.length) drafts.push({ type: 'paragraph', level: 1, text: paragraph.join('\n') });
    paragraph = [];
  };
  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (fence) {
      const close = line.trim();
      if (close.length >= fence.marker.length && close === close[0]!.repeat(close.length) && close[0] === fence.marker[0]) {
        drafts.push({ type: 'code', lang: fence.lang, text: fence.lines.join('\n') });
        fence = null;
      } else fence.lines.push(dedent(line, fence.indent));
      continue;
    }
    const opening = fencePattern.exec(line);
    if (opening) {
      // A fence may sit inside a list item; it ends the list either way, since the block renders on its own.
      flush(); stack = []; last = null; afterBlank = false;
      fence = { marker: opening[2]!, indent: indentOf(line), lang: opening[3]!.toLowerCase(), lines: [] };
      continue;
    }
    if (!line.trim()) { flush(); afterBlank = true; continue; }
    const wasBlank = afterBlank;
    afterBlank = false;
    const item = itemPattern.exec(line);
    if (item) {
      flush();
      const indent = indentOf(line);
      const entry = { text: item[3]!, children: null as DraftList | null };
      const ordered = /\d/.test(item[2]!);
      const top = stack.at(-1);
      if (!top) {
        const list: DraftList = { ordered, items: [entry] };
        drafts.push({ type: 'list', list });
        stack = [{ indent, list }];
      } else {
        // Leave the levels that start right of this marker; the outermost list always stays.
        while (stack.length > 1 && indent < stack.at(-1)!.indent) stack.pop();
        const base = stack.at(-1)!;
        if (indent >= base.indent + 2) {
          const parent = base.list.items.at(-1)!;
          parent.children ??= { ordered, items: [] };
          parent.children.items.push(entry);
          stack.push({ indent, list: parent.children });
        } else if (stack.length === 1 && ordered !== base.list.ordered) {
          // Another kind of marker at the top level starts a new list; deeper down it joins the list.
          const list: DraftList = { ordered, items: [entry] };
          drafts.push({ type: 'list', list });
          stack = [{ indent, list }];
        } else base.list.items.push(entry);
      }
      last = entry;
      continue;
    }
    const heading = headingPattern.exec(line);
    if (heading) {
      flush(); stack = []; last = null;
      drafts.push({ type: 'heading', level: Math.min(heading[1]!.length, 3) as 1 | 2 | 3, text: heading[2]! });
      continue;
    }
    // An indented line right after a list item continues that item; anything else ends the list.
    if (last && !wasBlank && indentOf(line) > 0) { last.text += `\n${line.trim()}`; continue; }
    stack = []; last = null;
    paragraph.push(line.trim());
  }
  flush();
  // An unclosed fence runs to the end, as in CommonMark.
  if (fence) drafts.push({ type: 'code', lang: fence.lang, text: fence.lines.join('\n') });
  const convert = (list: DraftList): List => ({ ordered: list.ordered, items: list.items.map(entry => ({ content: parseInline(entry.text, link), children: entry.children && convert(entry.children) })) });
  return drafts.map((draft): Block => draft.type === 'code' ? draft
    : draft.type === 'list' ? { type: 'list', list: convert(draft.list) }
    : draft.type === 'heading' ? { type: 'heading', level: draft.level, content: parseInline(draft.text, link) }
    : { type: 'paragraph', content: parseInline(draft.text, link) });
}

const linkPattern = /\[([^\]\n]+)\]\(((?:[^\s()]|\([^\s()]*\))+)\)/y;
const alphanumeric = /[\p{L}\p{N}]/u;
const escapable = /[\\`*_[\]()#+\-.!>~|{}]/;
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

/** Index of the delimiter that closes an emphasis opened before `from`, or -1. */
function closing(text: string, delimiter: string, from: number): number {
  for (let at = text.indexOf(delimiter, from); at !== -1; at = text.indexOf(delimiter, at + 1)) {
    if (at === from || isSpace(text[at - 1])) continue;
    // A lone `*` never closes on half of a `**`; `_` never closes inside a word (snake_case).
    if (delimiter === '*' && (text[at - 1] === '*' || text[at + 1] === '*')) continue;
    if (delimiter[0] === '_' && alphanumeric.test(text[at + delimiter.length] ?? '')) continue;
    return at;
  }
  return -1;
}

export function parseInline(text: string, link: LinkPolicy): Inline[] {
  const out: Inline[] = [];
  let buffer = '';
  const emit = (node: Inline) => { if (buffer) out.push({ type: 'text', text: buffer }); buffer = ''; out.push(node); };
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    const next = text[i + 1];
    if (char === '\n') { emit({ type: 'br' }); i += 1; continue; }
    if (char === '\\' && next !== undefined && escapable.test(next)) { buffer += next; i += 2; continue; }
    if (char === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) { emit({ type: 'code', text: text.slice(i + 1, end) }); i = end + 1; continue; }
    }
    if (char === '[') {
      linkPattern.lastIndex = i;
      const match = linkPattern.exec(text);
      if (match) {
        // The label cannot contain `]`, so links never nest.
        const children = parseInline(match[1]!, link);
        const href = link(match[2]!);
        // An unsafe target keeps the label as plain text and drops the address.
        if (href) emit({ type: 'link', href, children }); else for (const child of children) emit(child);
        i += match[0].length;
        continue;
      }
    }
    // `_` opens only at a word start, so snake_case and file_names stay plain.
    const opens = (delimiterLength: number) => !isSpace(text[i + delimiterLength]) && (char === '*' || !alphanumeric.test(text[i - 1] ?? ''));
    if ((char === '*' || char === '_') && next === char) {
      const delimiter = char + char;
      const end = opens(2) ? closing(text, delimiter, i + 2) : -1;
      if (end !== -1) { emit({ type: 'strong', children: parseInline(text.slice(i + 2, end), link) }); i = end + 2; continue; }
      buffer += delimiter; i += 2; continue;
    }
    if ((char === '*' || char === '_') && opens(1)) {
      const end = closing(text, char, i + 1);
      if (end !== -1) { emit({ type: 'em', children: parseInline(text.slice(i + 1, end), link) }); i = end + 1; continue; }
    }
    buffer += char;
    i += 1;
  }
  if (buffer) out.push({ type: 'text', text: buffer });
  return out;
}
