import * as cheerio from "cheerio";

export type ExtractedLink = { url: string; anchorText: string };

export type ExtractedHtml = {
  title: string;
  text: string;
  links: ExtractedLink[];
};

const REMOVE_SELECTORS = [
  "nav",
  "footer",
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  // Listy rozwijane i pola formularzy — sama lista opcji (np. 16 województw)
  // to szum, nie treść. Przyciski zostają: w FAQ bywają nimi pytania.
  "select",
  "textarea",
  "header",
  "[role=navigation]",
  "[class*=cookie]",
  "[id*=cookie]",
  "[class*=menu]",
];

// Elementy, które zaczynają nową linię tekstu. Tabele są wcześniej zamieniane
// na akapity, więc ich tu nie ma.
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "ul",
]);
const BLOCK_SELECTOR = [...BLOCK_TAGS].join(", ");

// Wybierz kontener treści głównej; jeśli go nie ma albo jest pusty, użyj body.
function pickContentRoot($: cheerio.CheerioAPI) {
  for (const selector of ["main", "[role=main]", "article"]) {
    const el = $(selector).first();
    if (el.length && el.text().replace(/\s+/g, " ").trim().length >= 200) {
      return el;
    }
  }
  return $("body");
}

/**
 * Zamienia HTML na czysty tekst zachowując nagłówki, listy i tabele
 * (patrz 06-scraping.md). Usuwa nawigację, stopki, skrypty i banery cookies.
 */
export function extractHtml(html: string, baseUrl: string): ExtractedHtml {
  const $ = cheerio.load(html);
  const title = $("title").first().text().trim() || baseUrl;

  const links: ExtractedLink[] = [];
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    try {
      const resolved = new URL(href, baseUrl).toString();
      links.push({ url: resolved, anchorText: $(el).text().trim() });
    } catch {
      // ignoruj nieprawidłowe adresy
    }
  });

  REMOVE_SELECTORS.forEach((selector) => $(selector).remove());

  // Zamień tabele na akapity (jeden wiersz = jeden akapit z komórkami
  // rozdzielonymi " | "), żeby uniknąć podwójnego zliczenia treści komórek.
  $("table").each((_, table) => {
    const rowParagraphs: string[] = [];
    $(table)
      .find("tr")
      .each((_, tr) => {
        const cells = $(tr)
          .find("td, th")
          .map((_, cell) => $(cell).text().replace(/\s+/g, " ").trim())
          .get()
          .filter(Boolean);
        if (cells.length) rowParagraphs.push(cells.join(" | "));
      });
    $(table).replaceWith(
      rowParagraphs.map((row) => `<p>${row}</p>`).join(""),
    );
  });

  const lines: string[] = [];
  // Znacznik punktu listy czeka na pierwszą linię tekstu w <li> — także gdy
  // tekst siedzi głębiej, np. w <li><p>…</p></li>.
  let pendingBullet: string | null = null;

  function pushLine(tag: string, rawText: string) {
    const text = rawText.replace(/\s+/g, " ").trim();
    if (!text) return;
    if (/^h[1-6]$/.test(tag)) {
      lines.push(`${"#".repeat(Number(tag[1]))} ${text}`);
      return;
    }
    lines.push(pendingBullet !== null ? `${pendingBullet}${text}` : text);
    pendingBullet = null;
  }

  // Przechodzi drzewo i z każdego bloku bierze WŁASNY tekst — ten, który nie
  // leży w zagnieżdżonym bloku. Dawniej punkt listy z podpunktami był pomijany
  // w całości („Wkład własny 20%:" znikał, zostawały same podpunkty), a tekst
  // wpisany wprost w <div> nie trafiał nigdzie.
  function visitBlock(el: Parameters<typeof $>[0], tag: string, listDepth: number) {
    if (tag === "li") pendingBullet = `${"  ".repeat(Math.max(0, listDepth - 1))}- `;
    let buffer = "";
    $(el)
      .contents()
      .each((_, node) => {
        if (node.type === "text") {
          buffer += $(node).text();
          return;
        }
        if (node.type !== "tag") return;
        const childTag = (node as { tagName?: string }).tagName?.toLowerCase() ?? "";
        if (childTag === "br") {
          buffer += " ";
          return;
        }
        // Element liniowy (<a>, <span>, <strong>…) to część bieżącego zdania,
        // chyba że sam zawiera bloki — np. kafelek <a><h3>…</h3><p>…</p></a>.
        const isBlock = BLOCK_TAGS.has(childTag) || $(node).find(BLOCK_SELECTOR).length > 0;
        if (!isBlock) {
          buffer += $(node).text();
          return;
        }
        pushLine(tag, buffer);
        buffer = "";
        const isList = childTag === "ul" || childTag === "ol";
        visitBlock(node, childTag, isList ? listDepth + 1 : listDepth);
      });
    pushLine(tag, buffer);
    if (tag === "li") pendingBullet = null;
  }

  const contentRoot = pickContentRoot($);
  const rootEl = contentRoot.get(0);
  if (rootEl) visitBlock(rootEl, "", 0);

  const text = lines.join("\n");
  return { title, text, links };
}
