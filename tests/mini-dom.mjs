// Minimaler XML-Leser für Node-Tests: nur, was parseActivityXML() braucht (Attribute,
// querySelector mit „Tag“ oder „Eltern > Kind“). Im Browser arbeitet der echte DOMParser.
class El {
  constructor(tag, attr, eltern) { this.tag = tag; this.attr = attr; this.eltern = eltern; this.kinder = []; this.textContent = ''; }
  getAttribute(n) { return n in this.attr ? this.attr[n] : null; }
  setAttribute(n, v) { this.attr[n] = String(v); }
  remove() { this.eltern.kinder = this.eltern.kinder.filter(k => k !== this); }
  get parentNode() { return this.eltern; }
  appendChild(k) { k.remove(); this.kinder.push(k); return k; }
  *alle() { for (const k of this.kinder) { yield k; yield* k.alle(); } }
  querySelectorAll(sel) {
    const [kind, vater] = sel.split('>').map(x => x.trim()).reverse();
    return [...this.alle()].filter(e => e.tag === kind && (!vater || e.eltern?.tag === vater));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const klar = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
export class DOMParser {
  parseFromString(text) {
    const wurzel = new El('#doc', {}, null); let hier = wurzel;
    for (const [, zu, tag, attrs, leer] of text.matchAll(/<(\/?)([A-Za-z]\w*)((?:\s+[\w:]+="[^"]*")*)\s*(\/?)>/g)) {
      if (zu) { hier = hier.eltern; continue; }
      const e = new El(tag, Object.fromEntries([...attrs.matchAll(/([\w:]+)="([^"]*)"/g)].map(m => [m[1], klar(m[2])])), hier);
      hier.kinder.push(e); if (!leer) hier = e;
    }
    return wurzel;
  }
}
