import { describe, expect, it } from "vitest";
import { extractHtml } from "./html";

describe("extractHtml", () => {
  it("strips nav/footer/script and keeps headings, lists and tables", () => {
    const html = `
      <html><head><title>Strona testowa</title></head>
      <body>
        <nav>Menu strony</nav>
        <h1>Nagłówek główny</h1>
        <p>Akapit z treścią.</p>
        <ul><li>Punkt pierwszy</li><li>Punkt drugi</li></ul>
        <table><tr><td>Kwota</td><td>1000 zł</td></tr></table>
        <footer>Stopka strony</footer>
        <script>alert('x')</script>
      </body></html>
    `;
    const result = extractHtml(html, "https://example.com/");

    expect(result.title).toBe("Strona testowa");
    expect(result.text).toContain("# Nagłówek główny");
    expect(result.text).toContain("Akapit z treścią.");
    expect(result.text).toContain("- Punkt pierwszy");
    expect(result.text).toContain("Kwota | 1000 zł");
    expect(result.text).not.toContain("Menu strony");
    expect(result.text).not.toContain("Stopka strony");
    expect(result.text).not.toContain("alert");
    // treść tabeli nie powinna się powtórzyć
    expect(result.text.match(/Kwota/g)?.length).toBe(1);
  });

  it("resolves relative links against the base URL", () => {
    const html = `<a href="/regulamin.pdf">Regulamin</a>`;
    const result = extractHtml(html, "https://example.com/konkurs/");
    expect(result.links).toEqual([
      { url: "https://example.com/regulamin.pdf", anchorText: "Regulamin" },
    ]);
  });

  it("reads content only from <main> when it has enough text, ignoring sidebar junk", () => {
    const html = `
      <html><head><title>Strona testowa</title></head>
      <body>
        <aside><p>Losowy widget z paska bocznego.</p></aside>
        <main>
          <h1>Nagłówek główny</h1>
          <p>${"Treść konkursu opisana szeroko i szczegółowo. ".repeat(6)}</p>
        </main>
      </body></html>
    `;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text).toContain("Treść konkursu");
    expect(result.text).not.toContain("Losowy widget");
  });

  it("keeps the text of a list item that has nested sub-items", () => {
    const html = `
      <ul>
        <li>Wkład własny 20%, w tym:
          <ul><li>wkład finansowy</li><li>wkład osobowy</li></ul>
        </li>
        <li>Okres realizacji do 12 miesięcy</li>
      </ul>
    `;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text.split("\n")).toEqual([
      "- Wkład własny 20%, w tym:",
      "  - wkład finansowy",
      "  - wkład osobowy",
      "- Okres realizacji do 12 miesięcy",
    ]);
  });

  it("keeps the list marker when item text sits inside a paragraph", () => {
    const html = `<ol><li><p>Kto może składać wniosek</p></li></ol>`;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text).toBe("- Kto może składać wniosek");
  });

  it("reads text written directly inside <div> blocks", () => {
    const html = `
      <div class="info">
        <div>Termin naboru: 30.11.2026</div>
        <div>Kwota dotacji: <strong>do 50 000 zł</strong></div>
      </div>
    `;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text).toContain("Termin naboru: 30.11.2026");
    expect(result.text).toContain("Kwota dotacji: do 50 000 zł");
  });

  it("splits text around nested blocks without duplicating it", () => {
    const html = `
      <div>Wstęp do sekcji
        <p>Akapit w środku</p>
        Zakończenie sekcji
        <a href="/x"><h3>Kafelek</h3><p>Opis kafelka</p></a>
      </div>
    `;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text.split("\n")).toEqual([
      "Wstęp do sekcji",
      "Akapit w środku",
      "Zakończenie sekcji",
      "### Kafelek",
      "Opis kafelka",
    ]);
  });

  it("skips dropdown option lists", () => {
    const html = `
      <p>Wybierz województwo</p>
      <select><option>dolnośląskie</option><option>lubuskie</option></select>
    `;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text).toBe("Wybierz województwo");
  });

  it("falls back to <body> when <main> is empty or missing content", () => {
    const html = `
      <html><head><title>Strona testowa</title></head>
      <body>
        <main></main>
        <p>Treść w body, bo main jest puste.</p>
      </body></html>
    `;
    const result = extractHtml(html, "https://example.com/");
    expect(result.text).toContain("Treść w body, bo main jest puste.");
  });
});
