import Link from "next/link";
import { signIn } from "@/lib/auth";
import Brand from "@/components/layout/Brand";

export default async function LogowaniePage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string; error?: string }>;
}) {
  const { callbackUrl, error } = await searchParams;

  return (
    <main className="flex flex-1 items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-6 rounded border border-border bg-surface p-8 shadow-sm">
        <div className="space-y-3 text-center">
          <Brand className="justify-center" />
          <h1 className="font-serif text-3xl font-normal text-foreground">
            Zaloguj się
          </h1>
          <p className="text-sm text-muted">
            Podaj swój adres e-mail. Wyślemy Ci link do zalogowania — bez
            hasła.
          </p>
        </div>

        {error === "limit" ? (
          <p className="rounded bg-danger-soft px-3 py-2 text-sm text-danger">
            Na dziś wysłaliśmy już zbyt wiele linków logujących na ten adres
            albo z tej sieci. Sprawdź skrzynkę (także folder spam) — link
            z wcześniejszego maila nadal działa. Nowy możesz zamówić jutro.
          </p>
        ) : error ? (
          <p className="rounded bg-danger-soft px-3 py-2 text-sm text-danger">
            Nie udało się wysłać linku logującego. Spróbuj ponownie.
          </p>
        ) : null}

        <form
          action={async (formData) => {
            "use server";
            const email = String(formData.get("email") ?? "")
              .trim()
              .toLowerCase();
            if (!email) return;

            // Dzienny limit maili (na adres i na IP) sprawdza callback `signIn`
            // w `src/lib/auth.ts` — tam obejmuje też wywołania z pominięciem
            // tego formularza.
            await signIn("resend", { email, redirectTo: callbackUrl || "/" });
          }}
          className="space-y-3"
        >
          <input
            type="email"
            name="email"
            required
            placeholder="twoj@email.pl"
            className="w-full rounded border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          <button
            type="submit"
            className="w-full rounded-full bg-primary px-3 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-hover"
          >
            Wyślij link logujący
          </button>
        </form>

        <p className="text-center text-xs text-muted">
          Logując się akceptujesz{" "}
          <Link href="/regulamin" className="text-primary-hover underline hover:no-underline">
            Regulamin
          </Link>{" "}
          i{" "}
          <Link
            href="/polityka-prywatnosci"
            className="text-primary-hover underline hover:no-underline"
          >
            Politykę prywatności
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
