import NextAuth from "next-auth";
import Resend from "next-auth/providers/resend";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { LOGIN_LIMIT_REDIRECT, reserveLoginEmail } from "@/lib/login-limit";
import { clientIpFromHeaders } from "@/lib/quota";

const adminEmails = (process.env.ADMIN_EMAILS ?? "")
  .split(",")
  .map((email) => email.trim().toLowerCase())
  .filter(Boolean);

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  providers: [
    Resend({
      apiKey: process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM,
    }),
  ],
  pages: {
    signIn: "/logowanie",
    verifyRequest: "/logowanie/sprawdz-skrzynke",
  },
  session: {
    strategy: "database",
  },
  callbacks: {
    async signIn({ user, email }) {
      // Ten callback Auth.js woła dwa razy: przed wysyłką linku
      // (`verificationRequest: true`) i po kliknięciu w link. Limit dotyczy
      // tylko wysyłki — kliknięcie w już wysłany link musi zawsze działać.
      if (!email?.verificationRequest) return true;

      const allowed = await reserveLoginEmail({
        email: user.email ?? "",
        ip: clientIpFromHeaders(await headers()),
      });
      // Adres zamiast `false`: Auth.js przekierowuje wtedy na stronę logowania
      // z czytelnym komunikatem, a nie na swoją ogólną stronę błędu.
      return allowed ? true : LOGIN_LIMIT_REDIRECT;
    },
    session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
        session.user.isAdmin = adminEmails.includes(
          user.email?.toLowerCase() ?? "",
        );
      }
      return session;
    },
  },
});
