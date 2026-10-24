import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";

export async function requireAdminSession() {
  const session = await auth();
  if (!session?.user?.isAdmin) return null;
  return session;
}

/**
 * Strażnik stron `/admin/**`: nie-admin (także niezalogowany) dostaje 404.
 *
 * Wołany w KAŻDEJ stronie panelu, nie tylko w `admin/layout.tsx`. Next.js nie
 * renderuje layoutu ponownie przy przechodzeniu między stronami (tzw. częściowe
 * renderowanie), więc sam layout nie gwarantuje, że sesja zostanie sprawdzona,
 * zanim strona odpyta bazę — patrz „Layouts and auth checks" w przewodniku
 * `node_modules/next/dist/docs/01-app/02-guides/authentication.md`.
 */
export async function requireAdminPage() {
  const session = await requireAdminSession();
  if (!session) notFound();
  return session;
}
