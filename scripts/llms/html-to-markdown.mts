// Copy of ShipApp's apps/brand/lib/llms/html-to-markdown.ts (endurance71/shipapp), the converter
// behind llms.txt on shipapp.pl. Keep the two the same.
import {
  HTMLElement,
  NodeType,
  parse,
  type Node as HtmlNode,
} from "node-html-parser";

/**
 * A rendered page as clean Markdown for AI agents (llms.txt, page.md):
 * only the page's <main>, without scripts, styles, forms, pictures,
 * decorative mockups and anything hidden from screen readers.
 *
 * A block the page shows only for the eye (a phone or browser mockup with
 * made-up content, a film stage) carries `data-nosnippet`, as for Google;
 * `data-llms="skip"` keeps out a block Google may still quote.
 */

export type MarkdownPage = {
  title: string;
  description: string;
  markdown: string;
};

/** Elements whose content never belongs in the text. */
const DROP = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "video",
  "audio",
  "picture",
  "img",
  "iframe",
  "object",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "dialog",
  "nav",
  "[hidden]",
  '[aria-hidden="true"]',
  // Google's own "not for snippets" mark: the pages already put it on
  // their mockups and stages.
  "[data-nosnippet]",
  '[data-llms="skip"]',
].join(",");

const INLINE = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "label",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

type Ctx = { base: URL; pageUrl: string };

export function htmlToMarkdown(html: string, pageUrl: string): MarkdownPage {
  const doc = parse(html, {
    comment: false,
    blockTextElements: { script: false, style: false, noscript: false },
  });
  const title = clean(doc.querySelector("title")?.text ?? "");
  const description = clean(
    doc.querySelector('meta[name="description"]')?.getAttribute("content") ??
      "",
  );
  const main = doc.querySelector("main") ?? doc.querySelector("body") ?? doc;
  for (const el of main.querySelectorAll(DROP)) el.remove();

  const ctx: Ctx = { base: new URL(pageUrl), pageUrl };
  const markdown = blocks(main.childNodes, ctx)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, description, markdown };
}

/** Collapses whitespace the way a browser does for normal text. */
function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isInline(node: HtmlNode): boolean {
  if (node.nodeType === NodeType.TEXT_NODE) return true;
  if (node.nodeType !== NodeType.ELEMENT_NODE) return false;
  return INLINE.has((node as HTMLElement).rawTagName?.toLowerCase() ?? "");
}

/** Block-level Markdown for a list of nodes: runs of inline nodes become
 * paragraphs, block elements their own blocks. */
function blocks(nodes: HtmlNode[], ctx: Ctx): string[] {
  const out: string[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    const text = inline(run, ctx).trim();
    if (text) out.push(text);
    run = [];
  };
  for (const node of nodes) {
    if (isInline(node)) {
      // A span holding block content (a card laid out with spans) is a block.
      if (
        node.nodeType === NodeType.ELEMENT_NODE &&
        (node as HTMLElement).childNodes.some(
          (c) => c.nodeType === NodeType.ELEMENT_NODE && !isInline(c),
        )
      ) {
        flush();
        out.push(...blocks((node as HTMLElement).childNodes, ctx));
        continue;
      }
      run.push(node);
      continue;
    }
    flush();
    if (node.nodeType === NodeType.ELEMENT_NODE) {
      const md = block(node as HTMLElement, ctx);
      if (md) out.push(...md);
    }
  }
  flush();
  return out;
}

function block(el: HTMLElement, ctx: Ctx): string[] {
  const tag = el.rawTagName.toLowerCase();
  switch (tag) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const text = inline(el.childNodes, ctx).replace(/\n/g, " ").trim();
      return text ? [`${"#".repeat(Number(tag[1]))} ${text}`] : [];
    }
    case "p": {
      const text = inline(el.childNodes, ctx).trim();
      return text ? [text] : [];
    }
    case "ul":
    case "ol":
      return list(el, ctx, 0);
    case "table":
      return table(el, ctx);
    case "blockquote": {
      const inner = blocks(el.childNodes, ctx).join("\n\n");
      return inner
        ? [
            inner
              .split("\n")
              .map((l) => (l ? `> ${l}` : ">"))
              .join("\n"),
          ]
        : [];
    }
    case "pre": {
      const code = el.text.replace(/\n+$/, "");
      return code ? ["```\n" + code + "\n```"] : [];
    }
    case "hr":
      return ["---"];
    case "dl":
      return definitionList(el, ctx);
    case "details": {
      const summary = el.querySelector("summary");
      const head = summary ? inline(summary.childNodes, ctx).trim() : "";
      summary?.remove();
      const body = blocks(el.childNodes, ctx);
      return head ? [`**${head}**`, ...body] : body;
    }
    default:
      return blocks(el.childNodes, ctx);
  }
}

function inline(nodes: HtmlNode[], ctx: Ctx): string {
  let out = "";
  let prevWasElement = false;
  for (const node of nodes) {
    let piece = "";
    if (node.nodeType === NodeType.TEXT_NODE) {
      piece = node.text.replace(/\s+/g, " ");
    } else if (node.nodeType === NodeType.ELEMENT_NODE) {
      piece = inlineElement(node as HTMLElement, ctx);
    }
    if (!piece) continue;
    // Two words in sibling elements with no space between them in the
    // markup (a headline split into spans, a label next to its value) read
    // as one word; a browser lays them apart, so does this.
    if (
      out &&
      (node.nodeType === NodeType.ELEMENT_NODE || prevWasElement) &&
      /[\p{L}\p{N}.,:;!?)]$/u.test(out.replace(/[*_~`]+$/, "")) &&
      /^[\p{L}\p{N}(]/u.test(piece.replace(/^[*_~`[]+/, ""))
    ) {
      out += " ";
    }
    prevWasElement = node.nodeType === NodeType.ELEMENT_NODE;
    out += piece;
  }
  return out.replace(/ *\n */g, "\n").replace(/ {2,}/g, " ");
}

function inlineElement(el: HTMLElement, ctx: Ctx): string {
  const tag = el.rawTagName.toLowerCase();
  if (!INLINE.has(tag)) {
    // A block inside inline content (rare): keep its text on its own line.
    const inner = blocks(el.childNodes, ctx).join("\n");
    return inner ? `\n${inner}\n` : "";
  }
  const inner = inline(el.childNodes, ctx);
  switch (tag) {
    case "br":
      return "\n";
    case "strong":
    case "b":
      return wrap(inner, "**");
    case "em":
    case "i":
      return wrap(inner, "*");
    case "code":
    case "kbd":
    case "samp":
      return inner.trim() ? `\`${inner.trim()}\`` : "";
    case "del":
    case "s":
      return wrap(inner, "~~");
    case "a":
      return link(el, inner, ctx);
    default:
      return inner;
  }
}

/** Emphasis markers sit on the words, never on the spaces around them. */
function wrap(text: string, mark: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!m || !m[2]) return text;
  return `${m[1]}${mark}${m[2]}${mark}${m[3]}`;
}

function link(el: HTMLElement, text: string, ctx: Ctx): string {
  const label = text.trim();
  const href = el.getAttribute("href")?.trim();
  if (!label) return "";
  if (!href || href.startsWith("javascript:")) return text;
  // An anchor on the same page (#kontakt, #oferta) says nothing to an agent
  // reading this text.
  if (href.startsWith("#")) return text;
  let url: string;
  try {
    url = new URL(href, ctx.base).toString();
  } catch {
    return text;
  }
  if (url.split("#")[0] === ctx.pageUrl.split("#")[0]) return text;
  const lead = /^\s/.test(text) ? " " : "";
  const trail = /\s$/.test(text) ? " " : "";
  return `${lead}[${label.replace(/[[\]]/g, "\\$&")}](${url})${trail}`;
}

function list(el: HTMLElement, ctx: Ctx, depth: number): string[] {
  const ordered = el.rawTagName.toLowerCase() === "ol";
  const lines: string[] = [];
  let n = Number(el.getAttribute("start") ?? 1);
  for (const li of el.childNodes) {
    if (li.nodeType !== NodeType.ELEMENT_NODE) continue;
    const item = li as HTMLElement;
    if (item.rawTagName.toLowerCase() !== "li") continue;
    const nested = item.childNodes.filter(
      (c) =>
        c.nodeType === NodeType.ELEMENT_NODE &&
        ["ul", "ol"].includes((c as HTMLElement).rawTagName.toLowerCase()),
    ) as HTMLElement[];
    for (const sub of nested) sub.remove();
    // A card in a list keeps its parts on one line: a heading inside an
    // item is its bold lead, a quote its plain text.
    const text = blocks(item.childNodes, ctx)
      .map((b) =>
        b
          .replace(/^#{1,6} (.*)$/, "**$1**")
          .replace(/^> ?/gm, "")
          .replace(/\n/g, " "),
      )
      .join(" ");
    const marker = ordered ? `${n++}.` : "-";
    const pad = "  ".repeat(depth);
    if (text.trim()) lines.push(`${pad}${marker} ${text.trim()}`);
    for (const sub of nested) lines.push(...list(sub, ctx, depth + 1));
  }
  return lines.length ? [lines.join("\n")] : [];
}

function definitionList(el: HTMLElement, ctx: Ctx): string[] {
  const out: string[] = [];
  for (const child of el.querySelectorAll("dt, dd")) {
    const text = blocks(child.childNodes, ctx).join(" ").trim();
    if (!text) continue;
    out.push(child.rawTagName.toLowerCase() === "dt" ? `**${text}**` : text);
  }
  return out;
}

function table(el: HTMLElement, ctx: Ctx): string[] {
  const rows = el
    .querySelectorAll("tr")
    .map((tr) =>
      tr
        .querySelectorAll("th, td")
        .map((cell) =>
          blocks(cell.childNodes, ctx)
            .join(" ")
            .replace(/\n/g, " ")
            .replace(/\|/g, "\\|")
            .trim(),
        ),
    )
    .filter((cells) => cells.length);
  if (!rows.length) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
  const [head, ...body] = rows;
  const lines = [
    `| ${pad(head).join(" | ")} |`,
    `| ${Array(width).fill("---").join(" | ")} |`,
    ...body.map((r) => `| ${pad(r).join(" | ")} |`),
  ];
  return [lines.join("\n")];
}
