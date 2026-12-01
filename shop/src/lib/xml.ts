/**
 * A small, strict XML parser for supplier feeds. Safe by construction: a DOCTYPE (and with it
 * every DTD, external entity and entity expansion: XXE, "billion laughs") is refused; only the
 * five predefined entities and numeric character references are understood. Limits on depth,
 * element count and size stop hostile documents.
 */
/** Names that would reach Object.prototype if they were ever used as plain keys. */
const UNSAFE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

export interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: XNode[];
  text: string;
}

export class XmlError extends Error {}

const NAME = /^[A-Za-z_][\w:.-]*/;
const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(s: string, at: number): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]+);?/g, (whole, ent: string) => {
    if (!whole.endsWith(';')) throw new XmlError(`Bare "&" near character ${at}`);
    if (ent[0] === '#') {
      const code = ent[1] === 'x' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!code || code > 0x10ffff) throw new XmlError(`Invalid character reference near ${at}`);
      return String.fromCodePoint(code);
    }
    const v = PREDEFINED[ent];
    if (v === undefined) throw new XmlError(`Unknown entity &${ent}; (entities other than the XML ones are not accepted)`);
    return v;
  });
}

export function parseXml(input: string, opts: { maxDepth?: number; maxElements?: number } = {}): XNode {
  const maxDepth = opts.maxDepth ?? 64;
  const maxElements = opts.maxElements ?? 2_000_000;
  const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const root: XNode = { name: '#document', attrs: Object.create(null), children: [], text: '' };
  const stack: XNode[] = [root];
  let i = 0;
  let count = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const textEnd = lt < 0 ? src.length : lt;
    if (textEnd > i) {
      const t = src.slice(i, textEnd);
      if (stack.length > 1) stack[stack.length - 1].text += decode(t, i);
      else if (t.trim()) throw new XmlError('Text outside the root element');
    }
    if (lt < 0) break;
    i = lt;
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i);
      if (end < 0) throw new XmlError('Unclosed processing instruction');
      i = end + 2;
    } else if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i);
      if (end < 0) throw new XmlError('Unclosed comment');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i);
      if (end < 0) throw new XmlError('Unclosed CDATA');
      if (stack.length < 2) throw new XmlError('CDATA outside the root element');
      stack[stack.length - 1].text += src.slice(i + 9, end);
      i = end + 3;
    } else if (src.startsWith('<!', i)) {
      throw new XmlError('DOCTYPE and DTD declarations are not accepted');
    } else if (src[i + 1] === '/') {
      const m = NAME.exec(src.slice(i + 2, i + 2 + 300));
      const end = src.indexOf('>', i);
      if (!m || end < 0) throw new XmlError(`Malformed closing tag near ${i}`);
      const open = stack.pop();
      if (!open || open.name !== m[0] || stack.length === 0) throw new XmlError(`Closing tag </${m[0]}> does not match <${open?.name ?? ''}>`);
      i = end + 1;
    } else {
      const m = NAME.exec(src.slice(i + 1, i + 1 + 300));
      if (!m) throw new XmlError(`Malformed tag near ${i}`);
      if (stack.length === 1 && root.children.length) throw new XmlError('More than one root element');
      // Attribute names come from the file: kept on an object without a prototype.
      const node: XNode = { name: m[0], attrs: Object.create(null), children: [], text: '' };
      let j = i + 1 + m[0].length;
      for (;;) {
        while (/\s/.test(src[j] ?? '')) j++;
        if (src[j] === '>' || (src[j] === '/' && src[j + 1] === '>')) break;
        const a = NAME.exec(src.slice(j, j + 300));
        if (!a) throw new XmlError(`Malformed attribute in <${node.name}>`);
        j += a[0].length;
        while (/\s/.test(src[j] ?? '')) j++;
        if (src[j] !== '=') throw new XmlError(`Attribute ${a[0]} without a value`);
        j++;
        while (/\s/.test(src[j] ?? '')) j++;
        const q = src[j];
        if (q !== '"' && q !== "'") throw new XmlError(`Attribute ${a[0]} value not quoted`);
        const close = src.indexOf(q, j + 1);
        if (close < 0) throw new XmlError('Unclosed attribute value');
        if (!UNSAFE_NAMES.has(a[0])) node.attrs[a[0]] = decode(src.slice(j + 1, close), j);
        j = close + 1;
      }
      if (++count > maxElements) throw new XmlError('Too many elements');
      stack[stack.length - 1].children.push(node);
      if (src[j] === '/') {
        i = j + 2;
      } else {
        if (stack.length > maxDepth) throw new XmlError('Nested too deeply');
        stack.push(node);
        i = j + 1;
      }
    }
  }
  if (stack.length !== 1) throw new XmlError(`Unclosed element <${stack[stack.length - 1].name}>`);
  if (!root.children.length) throw new XmlError('No root element');
  return root.children[0];
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);

/** The elements at `path` ("products/product", from the root; the root's own name optional). */
export function select(root: XNode, path: string): XNode[] {
  const parts = path.split('/').map((s) => s.trim()).filter(Boolean);
  if (parts.length && local(parts[0]) === local(root.name)) parts.shift();
  let level = [root];
  for (const p of parts) level = level.flatMap((n) => n.children.filter((c) => local(c.name) === local(p)));
  return level;
}

/** Candidate item paths: elements that repeat under one parent and have children, most common first. */
export function itemPaths(root: XNode): { path: string; count: number }[] {
  const found = new Map<string, number>();
  const walk = (n: XNode, path: string, depth: number) => {
    if (depth > 6) return;
    const byName = new Map<string, XNode[]>();
    for (const c of n.children) byName.set(local(c.name), [...(byName.get(local(c.name)) ?? []), c]);
    for (const [name, list] of byName) {
      const p = path ? `${path}/${name}` : name;
      if (list.length > 1 && list.some((c) => c.children.length)) found.set(p, (found.get(p) ?? 0) + list.length);
      for (const c of list.slice(0, 3)) walk(c, p, depth + 1);
    }
  };
  walk(root, '', 0);
  return [...found.entries()].map(([path, count]) => ({ path, count })).sort((a, b) => b.count - a.count);
}

/**
 * One item as a flat record: "name", "price", "images/image" (repeats joined with " | "),
 * attributes as "@id" or "price@currency".
 */
export function flatten(item: XNode): Record<string, string> {
  const out: Record<string, string[]> = {};
  const put = (k: string, v: string) => {
    const t = v.trim();
    if (t) (out[k] ??= []).push(t);
  };
  for (const [k, v] of Object.entries(item.attrs)) put(`@${local(k)}`, v);
  const walk = (n: XNode, prefix: string, depth: number) => {
    for (const c of n.children) {
      const key = prefix ? `${prefix}/${local(c.name)}` : local(c.name);
      for (const [k, v] of Object.entries(c.attrs)) put(`${key}@${local(k)}`, v);
      if (c.children.length && depth < 4) walk(c, key, depth + 1);
      else put(key, c.text);
    }
  };
  walk(item, '', 0);
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join(' | ')]));
}
