import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { devLoginPasscodeOk, safeEqual } from "./dev-login.js";
import {
  ROLE_REFRESH_MS,
  refreshSessionRoles,
  rolesAreStale,
} from "./session-refresh.js";

describe("test-login passcode", () => {
  it("is open only when no passcode is configured", () => {
    expect(devLoginPasscodeOk(undefined, undefined)).toBe(true);
    expect(devLoginPasscodeOk("", "")).toBe(true);
  });
  it("requires the exact passcode once one is configured", () => {
    expect(devLoginPasscodeOk("s3cret", "s3cret")).toBe(true);
    expect(devLoginPasscodeOk("s3cre", "s3cret")).toBe(false);
    expect(devLoginPasscodeOk("", "s3cret")).toBe(false);
    expect(devLoginPasscodeOk(undefined, "s3cret")).toBe(false);
    expect(devLoginPasscodeOk(123, "s3cret")).toBe(false);
  });
  it("compares secrets of different lengths without throwing", () => {
    expect(safeEqual("a", "a much longer value")).toBe(false);
    expect(safeEqual("same", "same")).toBe(true);
  });
});

describe("role refresh timing", () => {
  it("treats a missing or old check as stale", () => {
    const now = 1_000_000_000;
    expect(rolesAreStale(undefined, now)).toBe(true);
    expect(rolesAreStale(now - ROLE_REFRESH_MS - 1, now)).toBe(true);
    expect(rolesAreStale(now - 1000, now)).toBe(false);
  });
});

const databaseUrl = process.env.DATABASE_URL;
(databaseUrl ? describe : describe.skip)("refreshSessionRoles (rolls back)", () => {
  class Rollback extends Error {}
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  beforeAll(() => {
    client = postgres(databaseUrl!);
    db = drizzle(client, { schema });
  });
  afterAll(async () => {
    await client.end();
  });

  it("keeps roles for an active person and drops them all once deactivated", async () => {
    try {
      await db.transaction(async (tx) => {
        const t = Math.random().toString(36).slice(2, 9);
        const [u] = await tx
          .insert(schema.users)
          .values({
            entraObjectId: `r-${t}`,
            upn: `${t}@r.example`,
            displayName: "R",
            email: `${t}@r.example`,
            active: true,
          })
          .returning();
        await tx
          .insert(schema.roleHolders)
          .values({
            roleKey: "account_manager",
            userId: u!.id,
            effectiveFrom: "2020-01-01",
          });
        const t2 = tx as unknown as Parameters<typeof refreshSessionRoles>[0];

        expect((await refreshSessionRoles(t2, u!.id)).accessRoles).toContain(
          "account_manager",
        );
        await tx
          .update(schema.users)
          .set({ active: false })
          .where(eq(schema.users.id, u!.id));
        expect(await refreshSessionRoles(t2, u!.id)).toEqual({
          accessRoles: [],
          approvalAuthorityRoles: [],
        });
        expect(
          await refreshSessionRoles(t2, "00000000-0000-0000-0000-000000000000"),
        ).toEqual({ accessRoles: [], approvalAuthorityRoles: [] });
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
});
import { eq } from "drizzle-orm";
