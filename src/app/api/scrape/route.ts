import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { assertSafeUrl, normalizeUrlInput } from "@/lib/scraper/ssrf";
import { crawlSite, type ScrapeKind } from "@/lib/scraper/crawl";
import { SCRAPE_FAILED_MESSAGE } from "@/lib/scraper/messages";
import { summarizeScrape } from "@/lib/scraper/summarize";
import { AI_CONFIG_ERROR_MESSAGE, isAiConfigError } from "@/lib/ai/client";
import { buildSourceContext, buildSourceIndex } from "@/lib/ai/context";

export const maxDuration = 300;

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Musisz się zalogować." }, { status: 401 });
  }
  const userId = session.user.id;

  const body = (await request.json().catch(() => null)) as
    | { conversationId?: string; url?: string; kind?: ScrapeKind; forceRefresh?: boolean }
    | null;
  const { conversationId, url, kind, forceRefresh } = body ?? {};

  if (!conversationId || !url || (kind !== "organization" && kind !== "grant")) {
    return NextResponse.json(
      { error: "Podaj adres strony, jej rodzaj i identyfikator rozmowy." },
      { status: 400 },
    );
  }

  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { userId: true },
  });
  if (!conversation || conversation.userId !== userId) {
    return NextResponse.json({ error: "Nie znaleziono rozmowy." }, { status: 404 });
  }

  let safeUrl: URL;
  try {
    safeUrl = await assertSafeUrl(normalizeUrlInput(url));
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }

  const MAX_SOURCES_PER_CONVERSATION = 5;
  const MAX_SCRAPES_PER_HOUR = 10;
  const MAX_TOTAL_SOURCES_PER_HOUR = 30;

  // Limit dotyczy liczby RÓŻNYCH stron w rozmowie, nie liczby analiz. Ponowna
  // analiza adresu już wcześniej analizowanego w tej rozmowie (przycisk
  // „odśwież", wklejenie tego samego adresu, kopia z bazy) nie zajmuje nowego
  // miejsca w puli i jest zawsze dozwolona. Blokujemy tylko DOPISANIE nowego
  // adresu, gdy w rozmowie jest już 5 różnych.
  const existingSources = await prisma.scrapedSource.findMany({
    where: { conversationId },
    select: { kind: true, rootUrl: true },
    distinct: ["kind", "rootUrl"],
  });
  const isAlreadyInConversation = existingSources.some(
    (s) => s.kind === kind && s.rootUrl === safeUrl.toString(),
  );
  if (!isAlreadyInConversation && existingSources.length >= MAX_SOURCES_PER_CONVERSATION) {
    return NextResponse.json(
      {
        error:
          "W tej rozmowie można przeanalizować maksymalnie 5 stron. Zacznij nową rozmowę.",
      },
      { status: 400 },
    );
  }

  // Kopia z bazy nie rusza internetu, ale nie jest darmowa: czyta i zapisuje
  // w bazie wszystkie strony źródła. Ten łagodniejszy limit ogranicza więc
  // WSZYSTKIE analizy (pobrania i kopie), żeby zapętlone żądania nie rozdęły
  // bazy. Właściwy, ostrzejszy limit prawdziwych pobrań jest niżej.
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recentTotal = await prisma.scrapedSource.count({
    where: { createdAt: { gte: oneHourAgo }, conversation: { userId } },
  });
  if (recentTotal >= MAX_TOTAL_SOURCES_PER_HOUR) {
    return NextResponse.json(
      { error: "Za dużo analiz stron w krótkim czasie. Odczekaj godzinę." },
      { status: 429 },
    );
  }

  // U10: kopiuj ostatnie udane pobranie tego samego adresu zamiast crawlować
  // ponownie. Dla organizacji bez ograniczenia czasowego; strona konkursu ma być
  // w miarę świeża, więc kopiujemy tylko pobrania młodsze niż tydzień — starsze
  // trafiają do pełnego crawla. Ogłoszenia konkursowe zmieniają się rzadko, a
  // sam tydzień to zapas przed typowym terminem naboru. Sprawdzamy to PRZED
  // limitem godzinowym, bo limit chroni cudze serwery przed zalewem zapytań,
  // a kopia z bazy w ogóle nie wychodzi w internet.
  //
  // Dla konkursu kopiujemy WYŁĄCZNIE prawdziwe pobranie (`wasCrawled`). Kopia
  // dostaje własną, nową datę utworzenia — gdyby mogła być wzorem dla kolejnej
  // kopii, dane sprzed miesięcy przechodziłyby co tydzień za „świeże" i nigdy
  // nie zostałyby pobrane na nowo.
  const grantReuseCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const reusableSource = !forceRefresh
    ? await prisma.scrapedSource.findFirst({
        where: {
          kind,
          rootUrl: safeUrl.toString(),
          status: "done",
          conversation: { userId },
          ...(kind === "grant"
            ? { wasCrawled: true, createdAt: { gte: grantReuseCutoff } }
            : {}),
        },
        orderBy: { createdAt: "desc" },
        include: { pages: true },
      })
    : null;

  // Limit dotyczy tylko prawdziwych pobrań z internetu. Kopie z bazy mają
  // wasCrawled=false i nie zjadają puli; za to każde „odśwież" i każda nieudana
  // próba liczy się normalnie — to one obciążają cudze serwery.
  if (!reusableSource) {
    const recentCrawls = await prisma.scrapedSource.count({
      where: {
        createdAt: { gte: oneHourAgo },
        conversation: { userId },
        wasCrawled: true,
      },
    });
    if (recentCrawls >= MAX_SCRAPES_PER_HOUR) {
      return NextResponse.json(
        { error: "Za dużo analiz stron w krótkim czasie. Odczekaj godzinę." },
        { status: 429 },
      );
    }
  }

  const source = await prisma.scrapedSource.create({
    data: {
      conversationId,
      kind,
      rootUrl: safeUrl.toString(),
      status: "pending",
      wasCrawled: !reusableSource,
    },
  });

  const encoder = new TextEncoder();

  // Gdy przeglądarka zerwie połączenie w trakcie analizy, każda próba wysłania
  // postępu rzuca wyjątek. Ta flaga pozwala przestać wysyłać, a mimo to dokończyć
  // crawl i zapisać strony do bazy — po odświeżeniu użytkownik ma zobaczyć wynik.
  let clientGone = false;

  const responseBody = new ReadableStream<Uint8Array>({
    cancel() {
      clientGone = true;
    },
    async start(controller) {
      const send = (data: object) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(data)}\n`));
        } catch {
          // Połączenie już zerwane — dalej crawlujemy, ale nic nie wysyłamy.
          clientGone = true;
        }
      };

      try {
        if (reusableSource) {
          // `createManyAndReturn` zamiast `createMany`, bo do spisu stron
          // (`indexBlob`) potrzebne są identyfikatory świeżo utworzonych wierszy.
          const copiedPages = await prisma.scrapedPage.createManyAndReturn({
            data: reusableSource.pages.map((p) => ({
              sourceId: source.id,
              url: p.url,
              contentType: p.contentType,
              title: p.title,
              textContent: p.textContent,
            })),
            select: { id: true, url: true, title: true, textContent: true },
          });
          await prisma.scrapedSource.update({
            where: { id: source.id },
            data: {
              status: "done",
              summary: reusableSource.summary,
              contextBlob:
                reusableSource.contextBlob ??
                buildSourceContext({
                  kind,
                  summary: reusableSource.summary,
                  pages: reusableSource.pages,
                }),
              // Spisu NIE kopiujemy ze źródła wzorcowego — wskazywałby na jego
              // strony, a nie na kopie utworzone przed chwilą.
              indexBlob: buildSourceIndex({
                kind,
                summary: reusableSource.summary,
                pages: copiedPages,
              }),
            },
          });

          const reusedTitle = reusableSource.pages[0]?.title?.trim();
          const reusedName = (reusedTitle || safeUrl.hostname).slice(0, 60);
          await prisma.savedSource.upsert({
            where: { userId_kind_rootUrl: { userId, kind, rootUrl: safeUrl.toString() } },
            create: {
              userId,
              kind,
              rootUrl: safeUrl.toString(),
              name: reusedName,
              summary: reusableSource.summary,
            },
            update: { name: reusedName, summary: reusableSource.summary },
          });

          send({
            event: "done",
            sourceId: source.id,
            summary: reusableSource.summary ?? "",
            trimmed: false,
          });
          return;
        }

        const result = await crawlSite(safeUrl.toString(), kind, (event) => send(event));

        if (result.pages.length === 0) {
          await prisma.scrapedSource.update({
            where: { id: source.id },
            data: { status: "error" },
          });
          send({
            event: "error",
            error: SCRAPE_FAILED_MESSAGE,
          });
          return;
        }

        const createdPages = await prisma.scrapedPage.createManyAndReturn({
          data: result.pages.map((p) => ({
            sourceId: source.id,
            url: p.url,
            contentType: p.contentType,
            title: p.title,
            textContent: p.textContent,
          })),
          select: { id: true, url: true, title: true, textContent: true },
        });

        const summary = await summarizeScrape(kind, result.pages);

        await prisma.scrapedSource.update({
          where: { id: source.id },
          data: {
            status: "done",
            summary,
            contextBlob: buildSourceContext({ kind, summary, pages: result.pages }),
            indexBlob: buildSourceIndex({ kind, summary, pages: createdPages }),
          },
        });

        const rootTitle = result.pages[0]?.title?.trim();
        const name = (rootTitle || safeUrl.hostname).slice(0, 60);
        await prisma.savedSource.upsert({
          where: { userId_kind_rootUrl: { userId, kind, rootUrl: safeUrl.toString() } },
          create: { userId, kind, rootUrl: safeUrl.toString(), name, summary },
          update: { name, summary },
        });

        if (kind === "grant") {
          const current = await prisma.conversation.findUnique({
            where: { id: conversationId },
            select: { title: true },
          });
          if (current?.title === "Nowa rozmowa") {
            const grantTitle = rootTitle;
            if (grantTitle) {
              const orgSource = await prisma.scrapedSource.findFirst({
                where: { conversationId, kind: "organization", status: "done" },
                orderBy: { createdAt: "desc" },
                include: { pages: { orderBy: { createdAt: "asc" }, take: 1 } },
              });
              const orgName = orgSource?.pages[0]?.title?.trim();
              const title = (orgName ? `${grantTitle} — ${orgName}` : grantTitle).slice(0, 60);
              await prisma.conversation.update({
                where: { id: conversationId },
                data: { title },
              });
            }
          }
        }

        send({ event: "done", sourceId: source.id, summary, trimmed: result.trimmed });
      } catch (error) {
        console.error("Błąd scrapingu:", error);
        await prisma.scrapedSource
          .update({ where: { id: source.id }, data: { status: "error" } })
          .catch(() => {});
        send({
          event: "error",
          error: isAiConfigError(error)
            ? AI_CONFIG_ERROR_MESSAGE
            : "Wystąpił błąd podczas pobierania strony. Spróbuj ponownie.",
        });
      } finally {
        if (!clientGone) {
          try {
            controller.close();
          } catch {
            // Strumień już zamknięty — nie ma czego zamykać.
          }
        }
      }
    },
  });

  return new Response(responseBody, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
  });
}
