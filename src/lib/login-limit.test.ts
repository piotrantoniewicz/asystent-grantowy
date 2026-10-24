import { beforeEach, describe, expect, it, vi } from "vitest";

// Liczniki w pamięci zamiast tabeli `FreeQuota` — test nie dotyka bazy.
const counters = new Map<string, number>();

vi.mock("@/lib/db", () => ({
  prisma: {
    freeQuota: {
      upsert: async ({ where }: { where: { id: string } }) => {
        const used = (counters.get(where.id) ?? 0) + 1;
        counters.set(where.id, used);
        return { id: where.id, used };
      },
    },
  },
}));

const {
  LOGIN_EMAILS_PER_ADDRESS_PER_DAY,
  LOGIN_EMAILS_PER_IP_PER_DAY,
  reserveLoginEmail,
} = await import("./login-limit");

const now = new Date("2026-10-24T10:00:00Z");

describe("reserveLoginEmail", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", "sekret-testowy");
    counters.clear();
  });

  it("przepuszcza do limitu na adres e-mail, potem blokuje", async () => {
    for (let i = 0; i < LOGIN_EMAILS_PER_ADDRESS_PER_DAY; i += 1) {
      // Każde zamówienie z innego IP — sprawdzamy sam limit na adres.
      expect(await reserveLoginEmail({ email: "a@b.pl", ip: `10.0.0.${i}`, now })).toBe(true);
    }
    expect(await reserveLoginEmail({ email: "a@b.pl", ip: "10.0.1.1", now })).toBe(false);
  });

  it("traktuje wielkość liter i spacje w adresie jak ten sam adres", async () => {
    for (let i = 0; i < LOGIN_EMAILS_PER_ADDRESS_PER_DAY; i += 1) {
      await reserveLoginEmail({ email: "a@b.pl", ip: `10.0.0.${i}`, now });
    }
    expect(await reserveLoginEmail({ email: " A@B.pl ", ip: "10.0.1.1", now })).toBe(false);
  });

  it("blokuje jedno IP zamawiające linki na wiele różnych adresów", async () => {
    for (let i = 0; i < LOGIN_EMAILS_PER_IP_PER_DAY; i += 1) {
      expect(await reserveLoginEmail({ email: `osoba${i}@b.pl`, ip: "1.2.3.4", now })).toBe(true);
    }
    expect(await reserveLoginEmail({ email: "nowa@b.pl", ip: "1.2.3.4", now })).toBe(false);
  });

  it("zablokowane IP nie zjada puli cudzego adresu e-mail", async () => {
    for (let i = 0; i < LOGIN_EMAILS_PER_IP_PER_DAY; i += 1) {
      await reserveLoginEmail({ email: `osoba${i}@b.pl`, ip: "1.2.3.4", now });
    }
    for (let i = 0; i < 50; i += 1) {
      await reserveLoginEmail({ email: "ofiara@b.pl", ip: "1.2.3.4", now });
    }
    expect(await reserveLoginEmail({ email: "ofiara@b.pl", ip: "5.6.7.8", now })).toBe(true);
  });

  it("następnego dnia liczy od nowa", async () => {
    for (let i = 0; i <= LOGIN_EMAILS_PER_ADDRESS_PER_DAY; i += 1) {
      await reserveLoginEmail({ email: "a@b.pl", ip: `10.0.0.${i}`, now });
    }
    const tomorrow = new Date("2026-10-25T10:00:00Z");
    expect(await reserveLoginEmail({ email: "a@b.pl", ip: "10.0.0.1", now: tomorrow })).toBe(true);
  });

  it("nie zapisuje w kluczach surowego adresu ani IP", async () => {
    await reserveLoginEmail({ email: "a@b.pl", ip: "1.2.3.4", now });
    for (const key of counters.keys()) {
      expect(key).not.toContain("a@b.pl");
      expect(key).not.toContain("1.2.3.4");
    }
  });
});
