import { prisma } from "@/lib/db";
import { secretHash } from "@/lib/quota";

/** Ile linków logujących dziennie może dostać jeden adres e-mail. */
export const LOGIN_EMAILS_PER_ADDRESS_PER_DAY = 10;

/**
 * Ile linków logujących dziennie można zamówić z jednego adresu IP — na
 * dowolne adresy e-mail. Bez tego automat wysyłałby po jednym mailu na tysiące
 * różnych adresów: limit na adres by go nie zatrzymał, a wyczerpałby się
 * dzienny limit Resend (i nikt nie mógłby się zalogować) oraz ucierpiałaby
 * opinia domeny nadawcy. Zapas na biuro, w którym kilka osób loguje się
 * z jednej sieci.
 */
export const LOGIN_EMAILS_PER_IP_PER_DAY = 20;

/** Adres, na który Auth.js przekierowuje po przekroczeniu limitu. */
export const LOGIN_LIMIT_REDIRECT = "/logowanie?error=limit";

async function bump(key: string): Promise<number> {
  const quota = await prisma.freeQuota.upsert({
    where: { id: key },
    create: { id: key, used: 1 },
    update: { used: { increment: 1 } },
  });
  return quota.used;
}

/**
 * Rezerwuje wysyłkę jednego linku logującego. `false` = limit przekroczony,
 * maila nie wysyłamy.
 *
 * Woła to callback `signIn` w `src/lib/auth.ts`, czyli Auth.js tuż przed
 * wysyłką — dzięki temu limit obejmuje KAŻDĄ drogę zamówienia linku, także
 * bezpośrednie `POST /api/auth/signin/resend` z pominięciem formularza.
 *
 * Najpierw liczymy IP: zablokowane IP nie zjada puli adresu e-mail, więc
 * napastnik nie zablokuje logowania cudzemu adresowi. Liczniki rosną atomowo
 * (`upsert` z `increment`), więc równoległe żądania nie prześlizgną się ponad
 * limit.
 */
export async function reserveLoginEmail({
  email,
  ip,
  now = new Date(),
}: {
  email: string;
  ip: string;
  now?: Date;
}): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);

  const ipUsed = await bump(`login-ip:${secretHash(ip)}:${day}`);
  if (ipUsed > LOGIN_EMAILS_PER_IP_PER_DAY) return false;

  const emailUsed = await bump(`login:${secretHash(email.trim().toLowerCase())}:${day}`);
  return emailUsed <= LOGIN_EMAILS_PER_ADDRESS_PER_DAY;
}
