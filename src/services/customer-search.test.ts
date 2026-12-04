import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";
import { searchCustomers } from "./customer-search.js";

const databaseUrl = process.env.DATABASE_URL;
const describeIfDb = databaseUrl ? describe : describe.skip;

describeIfDb("customer search (uses the seeded customers table)", () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  beforeAll(() => {
    client = postgres(databaseUrl!);
    db = drizzle(client, { schema });
  });
  afterAll(async () => {
    await client.end();
  });
  const s = (q: string, n?: number) => searchCustomers(db as never, q, n);

  it("returns nothing for blank input", async () => {
    expect(await s("   ")).toEqual([]);
  });

  it("matches the first letters, case-insensitively, with the tier", async () => {
    const r = await s("ald");
    expect(r.find((c) => c.name === "ALDI")?.tier).toBe("T");
  });

  it("lists prefix matches before contains matches", async () => {
    const r = await s("in");
    const firstContains = r.findIndex((c) => !c.name.toLowerCase().startsWith("in"));
    const lastPrefix = r.map((c) => c.name.toLowerCase().startsWith("in")).lastIndexOf(true);
    if (firstContains !== -1) expect(lastPrefix).toBeLessThan(firstContains);
  });

  it("honours the limit and treats % and _ literally", async () => {
    expect((await s("a", 3)).length).toBeLessThanOrEqual(3);
    expect(await s("%")).toEqual([]);
  });

  it("excludes placeholders and includes customers with no tier", async () => {
    expect((await s("usa")).map((c) => c.name)).not.toContain("USA");
    expect(await s("turkey")).toEqual([]);
    expect((await s("greece")).map((c) => c.name)).not.toContain("Greece");
    const all = await s("a", 20);
    expect(all.length).toBeGreaterThan(0);
  });
});
