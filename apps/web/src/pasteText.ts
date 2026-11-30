// Turns what was copied from Word, Docs, Gmail or a web page into plain text that keeps its paragraph gaps.
// Those apps usually draw the gap with spacing styles, which are lost when only the plain text is pasted.

const SKIP = new Set(["HEAD", "STYLE", "SCRIPT", "TITLE", "META", "TEMPLATE", "NOSCRIPT"]);
const BLOCK = new Set(["DIV", "SECTION", "ARTICLE", "HEADER", "FOOTER", "TR", "LI", "UL", "OL", "TABLE", "PRE"]);
const SPACED = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE"]);

const isZero = (v: string) => /^0(\.0+)?(px|pt|in|cm|mm|em|rem|%)?$/.test(v.trim());

// A paragraph that was given no space after it (an Outlook line, an address line) must stay close to the next one.
function hasNoGap(el: HTMLElement, outlookTight: boolean): boolean {
  const own = el.style.marginBottom;
  if (own) return isZero(own);
  return outlookTight && /\bMso(Normal|PlainText)\b/.test(el.className);
}

export function htmlToPastedText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  // Outlook says in its style sheet that its normal paragraphs have no space around them; Word gives them some.
  const sheet = [...doc.querySelectorAll("style")].map((s) => s.textContent ?? "").join("\n");
  const rule = /p\.MsoNormal[^{]*\{([^}]*)\}/.exec(sheet)?.[1] ?? "";
  const bottom = /margin-bottom\s*:\s*([^;]+)/.exec(rule)?.[1];
  const all = /(?:^|;)\s*margin\s*:\s*([^;]+)/.exec(rule)?.[1];
  const outlookTight = bottom ? isZero(bottom) : !!all && isZero(all.trim().split(/\s+/)[0]!);

  let out = "";
  let breaks = 0; // line breaks owed before the next piece of text
  const need = (n: number) => { breaks = Math.max(breaks, n); };
  const write = (s: string) => {
    if (out) out += "\n".repeat(breaks);
    breaks = 0;
    out += s;
  };

  const walk = (node: Node, keepSpace: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      let s = node.textContent ?? "";
      if (!keepSpace) {
        s = s.replace(/[ \t\r\n]+/g, " ");
        if (!out || breaks || /[\n\t ]$/.test(out)) s = s.replace(/^ /, "");
      }
      if (s) write(s);
      return;
    }
    if (!(node instanceof HTMLElement) || SKIP.has(node.tagName)) return;
    const tag = node.tagName;
    if (tag === "BR") {
      // Each <br> is one line break on top of what is already owed.
      if (out) breaks += 1;
      return;
    }
    const ws = node.style.whiteSpace;
    const keep = tag === "PRE" || (ws ? ws.startsWith("pre") : keepSpace);
    const spaced = SPACED.has(tag) && !node.closest("li, td, th") && !hasNoGap(node, outlookTight);
    // The first paragraph inside a bullet or table cell stays on the same line as its bullet.
    const opensItem = SPACED.has(tag) && !node.previousElementSibling && !!node.parentElement?.matches("li, td, th");
    const block = !opensItem && (SPACED.has(tag) || BLOCK.has(tag));
    if (block) need(spaced ? 2 : 1);
    if (tag === "LI") {
      const list = node.parentElement;
      write(list?.tagName === "OL" ? `${[...list.children].indexOf(node) + 1}. ` : "• ");
    }
    if ((tag === "TD" || tag === "TH") && node.previousElementSibling) write("\t");
    node.childNodes.forEach((c) => walk(c, keep));
    if (block) need(spaced ? 2 : 1);
  };
  walk(doc.body, false);
  return out.replace(/ /g, " ").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
}

// The text to paste: from the rich copy when there is one, otherwise exactly the plain text.
export function pastedText(data: DataTransfer): string {
  const plain = data.getData("text/plain");
  const html = data.getData("text/html");
  return (html && htmlToPastedText(html)) || plain;
}
