// A minimal XML reader for XSPF playlists (phase-3 §3.1), on the standard library. It reads
// elements and their text and nothing else: a DOCTYPE or ENTITY declaration refuses the file, so
// no entity is ever expanded and no DTD is ever fetched (no XXE, no "billion laughs"). Only the
// five predefined entities and character references are understood. Runs in the parser utility.

export interface XmlElement {
  /** Local name: a namespace prefix is dropped. */
  name: string;
  children: XmlElement[];
  /** The element's own text, CDATA included; not its children's. */
  text: string;
}

/** Nesting deeper than this is refused. */
const MAX_DEPTH = 256;
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/uy;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Text with its references replaced; null when one is unknown or invalid. */
function unescape(s: string): string | null {
  let bad = /&(?![^;&\s]{1,10};)/u.test(s); // a bare `&`
  const out = s.replace(/&([^;&\s]{1,10});/gu, (_, ref: string) => {
    const named = NAMED[ref];
    if (named !== undefined) return named;
    const code = /^#x([0-9a-f]{1,6})$/iu.exec(ref)?.[1] ?? /^#(\d{1,7})$/u.exec(ref)?.[1];
    const n = code === undefined ? NaN : Number.parseInt(code, ref.startsWith('#x') ? 16 : 10);
    if (Number.isInteger(n) && n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff))
      return String.fromCodePoint(n);
    bad = true;
    return '';
  });
  return bad ? null : out;
}

/** The document's root element, or null when the text is not well-formed or declares a DTD. */
export function parseXml(src: string): XmlElement | null {
  if (/<!DOCTYPE|<!ENTITY/iu.test(src)) return null;
  const top: XmlElement = { name: '', children: [], text: '' };
  const stack: XmlElement[] = [top];
  let i = 0;
  while (i < src.length) {
    const here = stack.at(-1) ?? top;
    const lt = src.indexOf('<', i);
    const end = lt < 0 ? src.length : lt;
    if (end > i) {
      const text = unescape(src.slice(i, end));
      if (text === null) return null;
      here.text += text;
    }
    if (lt < 0) break;
    const skip = (open: string, close: string): number | null => {
      if (!src.startsWith(open, lt)) return null;
      const e = src.indexOf(close, lt + open.length);
      return e < 0 ? -1 : e + close.length;
    };
    const cdata = skip('<![CDATA[', ']]>');
    if (cdata !== null) {
      if (cdata < 0) return null;
      here.text += src.slice(lt + 9, cdata - 3);
      i = cdata;
      continue;
    }
    const other = skip('<!--', '-->') ?? skip('<?', '?>');
    if (other !== null) {
      if (other < 0) return null;
      i = other;
      continue;
    }
    TAG.lastIndex = lt;
    const m = TAG.exec(src);
    if (!m) return null;
    const [whole, closing, qname = '', , selfClosing] = m;
    const name = qname.slice(qname.indexOf(':') + 1);
    i = lt + whole.length;
    if (closing) {
      if (selfClosing || stack.length < 2 || here.name !== name) return null;
      stack.pop();
      continue;
    }
    const el: XmlElement = { name, children: [], text: '' };
    here.children.push(el);
    if (!selfClosing) {
      if (stack.length > MAX_DEPTH) return null;
      stack.push(el);
    }
  }
  const [root, ...extra] = top.children;
  return stack.length === 1 && root && extra.length === 0 && top.text.trim() === '' ? root : null;
}

/** The first child element named `name`. */
export const child = (el: XmlElement, name: string): XmlElement | undefined =>
  el.children.find((c) => c.name === name);
