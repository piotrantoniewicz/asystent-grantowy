import { beforeEach, describe, expect, it, vi } from "vitest";

// Crawler testujemy bez sieci: `safeFetch` zwraca strony z tej mapy, robots.txt
// wszystko przepuszcza, a „PDF" to zwykły tekst udający plik.
const site = new Map<string, { contentType: string; body: string; finalUrl?: string }>();

vi.mock("./fetch", () => ({
  safeFetch: vi.fn(async (url: string) => {
    const page = site.get(url);
    if (!page) return { ok: false, error: "nie znaleziono", status: 404 };
    return {
      ok: true,
      url: page.finalUrl ?? url,
      status: 200,
      contentType: page.contentType,
      body: new TextEncoder().encode(page.body),
    };
  }),
}));
vi.mock("./robots", () => ({ isAllowedByRobots: vi.fn(async () => true) }));
vi.mock("./pdf", () => ({
  extractPdfText: vi.fn(async (body: Uint8Array) => ({
    ok: true,
    text: new TextDecoder().decode(body).replace(/^%PDF-\S*\s*/, ""),
  })),
}));

const { crawlSite, isSameSite } = await import("./crawl");

const html = (body: string) => ({
  contentType: "text/html; charset=utf-8",
  body: `<html><body>${body}</body></html>`,
});

beforeEach(() => site.clear());

describe("isSameSite", () => {
  it("traktuje wariant z www i bez www jako tę samą witrynę", () => {
    const allowed = new Set(["fundacja.pl"]);
    expect(isSameSite(new URL("https://www.fundacja.pl/o-nas"), allowed)).toBe(true);
    expect(isSameSite(new URL("https://fundacja.pl/o-nas"), allowed)).toBe(true);
    expect(isSameSite(new URL("https://inna.pl/o-nas"), allowed)).toBe(false);
    expect(isSameSite(new URL("https://sub.fundacja.pl/"), allowed)).toBe(false);
  });
});

describe("crawlSite", () => {
  it("czyta adres prowadzący wprost do PDF-a", async () => {
    site.set("https://k.pl/regulamin.pdf", {
      contentType: "application/pdf",
      body: "%PDF-1.7 Wkład własny 20%.",
    });

    const result = await crawlSite("https://k.pl/regulamin.pdf", "grant", () => {});

    expect(result.pages).toEqual([
      {
        url: "https://k.pl/regulamin.pdf",
        title: "regulamin.pdf",
        contentType: "pdf",
        textContent: "Wkład własny 20%.",
      },
    ]);
  });

  it("rozpoznaje PDF podany jako octet-stream po nagłówku pliku", async () => {
    site.set("https://k.pl/pobierz?id=5", {
      contentType: "application/octet-stream",
      body: "%PDF-1.4 Termin naboru 30.11.",
    });

    const result = await crawlSite("https://k.pl/pobierz?id=5", "grant", () => {});

    expect(result.pages.map((p) => p.contentType)).toEqual(["pdf"]);
  });

  it("po przekierowaniu na www dalej odkrywa podstrony", async () => {
    site.set("https://fundacja.pl/", {
      ...html(`<p>Strona główna</p><a href="/o-nas">O nas</a>`),
      finalUrl: "https://www.fundacja.pl/",
    });
    site.set("https://www.fundacja.pl/o-nas", html("<p>Nasza misja</p>"));

    const result = await crawlSite("https://fundacja.pl/", "organization", () => {});

    expect(result.pages.map((p) => p.url)).toEqual([
      "https://www.fundacja.pl/",
      "https://www.fundacja.pl/o-nas",
    ]);
  });

  it("nie wchodzi na podstrony obcych domen", async () => {
    site.set("https://fundacja.pl/", html(`<p>Start</p><a href="https://obca.pl/o-nas">O nas</a>`));
    site.set("https://obca.pl/o-nas", html("<p>Cudza strona</p>"));

    const result = await crawlSite("https://fundacja.pl/", "organization", () => {});

    expect(result.pages.map((p) => p.url)).toEqual(["https://fundacja.pl/"]);
  });

  it("nie pobiera drugi raz PDF-a, który był adresem startowym", async () => {
    site.set("https://k.pl/regulamin.pdf", {
      contentType: "application/pdf",
      body: "%PDF-1.7 Treść regulaminu.",
    });
    const { safeFetch } = await import("./fetch");
    vi.mocked(safeFetch).mockClear();

    await crawlSite("https://k.pl/regulamin.pdf", "grant", () => {});

    expect(vi.mocked(safeFetch)).toHaveBeenCalledTimes(1);
  });
});
