// Budzi bazę Neon przed `prisma migrate deploy` w buildzie na Vercelu.
//
// Darmowa baza Neon usypia się po bezczynności, a pierwsze połączenie po
// przerwie potrafi nie zdążyć — migracja kończyła się wtedy błędem
// P1001 („Can't reach database server") i cały deploy padał, choć kod był
// w porządku (zdarzyło się 2026-12-12). Ten skrypt łączy się z bazą
// kilka razy z przerwami, aż odpowie; dopiero potem rusza migracja.
//
// Używa tego samego adresu co migracja (DIRECT_URL, połączenie bez poolera —
// patrz prisma.config.ts). Nigdy nie wypisuje adresu z hasłem, tylko nazwę hosta.

import { config } from "dotenv";
import pg from "pg";

config({ path: ".env.local", quiet: true });

const PROBY = 6;
const TIMEOUT_POLACZENIA_MS = 15_000;
const PRZERWA_MS = 5_000;

const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error("[obudz-baze] Brak DIRECT_URL i DATABASE_URL — nie ma czego budzić.");
  process.exit(1);
}

let host = "(nieznany host)";
try {
  host = new URL(url).hostname;
} catch {
  // zostaje domyślna nazwa
}

for (let proba = 1; proba <= PROBY; proba++) {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: TIMEOUT_POLACZENIA_MS,
  });
  const start = Date.now();
  try {
    await client.connect();
    await client.query("SELECT 1");
    console.log(
      `[obudz-baze] Baza ${host} odpowiada (próba ${proba}, ${Date.now() - start} ms).`,
    );
    await client.end();
    process.exit(0);
  } catch (err) {
    await client.end().catch(() => {});
    const opis = err instanceof Error ? err.message : String(err);
    console.warn(`[obudz-baze] Próba ${proba}/${PROBY} nieudana: ${opis}`);
    if (proba < PROBY) {
      await new Promise((r) => setTimeout(r, PRZERWA_MS));
    }
  }
}

console.error(
  `[obudz-baze] Baza ${host} nie odpowiedziała po ${PROBY} próbach — przerywam build.`,
);
process.exit(1);
