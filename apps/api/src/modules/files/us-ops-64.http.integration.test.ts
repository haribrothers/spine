import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../../db/client";
import { member, session as sessionTable } from "../../db/schema";
import { billPhoto, textBillPdf } from "../../test-utils/bill-documents";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { NO_PREVIEW_MESSAGE } from "./pdf-preview";

type Who = { cookie: string; userId: string };

/**
 * US-OPS-64 (D-289) — a PDF's first page as a picture, served to whoever may
 * read the file and nobody else. Requires local Postgres; files on a temp
 * folder.
 */
describe("US-OPS-64 · PDF previews (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  let filesDir: string;
  const savedEnv = { STORAGE_DRIVER: process.env.STORAGE_DRIVER, FILES_DIR: process.env.FILES_DIR };
  let owner: Who;
  let field: Who;
  let outsider: Who;

  const get = (route: string, who?: Who, headers: Record<string, string> = {}) => fetch(`${testApp.baseUrl}${route}`, { headers: { ...(who ? { cookie: who.cookie } : {}), ...headers } });
  async function upload(who: Who, bytes: Buffer, type: string, name: string): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type }), name);
    const res = await fetch(`${testApp.baseUrl}/files`, { method: "POST", headers: { cookie: who.cookie, "Idempotency-Key": randomUUID() }, body: form });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }
  const person = (name: string) => signUp(testApp.baseUrl, { email: `us-ops-64-${randomUUID()}@example.com`, password: "testpassword123", name });

  beforeAll(async () => {
    filesDir = await mkdtemp(path.join(tmpdir(), "us-ops-64-"));
    process.env.STORAGE_DRIVER = "local";
    process.env.FILES_DIR = filesDir;
    testApp = await createTestApp();
    db = createDb(process.env.DATABASE_URL ?? "postgres://spine:spine@localhost:5432/spine");
    owner = await person("Owner");
    field = await person("Field");
    outsider = await person("Outsider");
    const orgId = (await db.select().from(member).where(eq(member.userId, owner.userId)))[0]!.organizationId;
    await db.delete(member).where(eq(member.userId, field.userId));
    await db.insert(member).values({ id: randomUUID(), organizationId: orgId, userId: field.userId, role: "field", createdAt: new Date() });
    await db.update(sessionTable).set({ activeOrganizationId: orgId }).where(eq(sessionTable.userId, field.userId));
  }, 120_000);

  afterAll(async () => {
    await testApp?.close();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (filesDir) await rm(filesDir, { recursive: true, force: true });
  });

  it("draws the first page as a JPEG on white paper, in the page's shape", async () => {
    const id = await upload(owner, textBillPdf(["Fuel docket", "Total 48.50"]), "application/pdf", "docket.pdf");
    const res = await get(`/files/${id}/preview`, owner);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    const image = await loadImage(Buffer.from(await res.arrayBuffer()));
    expect(image.height).toBeLessThanOrEqual(1001);
    expect(image.width / image.height).toBeCloseTo(595 / 842, 2);

    const { createCanvas } = await import("@napi-rs/canvas");
    const ctx = createCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    expect([data[0], data[1], data[2]]).toEqual([255, 255, 255]);
    // And the words are drawn on it.
    expect(data.some((v, i) => i % 4 === 0 && v < 90)).toBe(true);

    // The browser's copy is still good.
    expect((await get(`/files/${id}/preview`, owner, { "if-none-match": res.headers.get("etag")! })).status).toBe(304);
  });

  it("is refused to everyone who can't read the file, the same way as the file", async () => {
    const id = await upload(owner, textBillPdf(["Private"]), "application/pdf", "private.pdf");
    // Drawn once already, so a kept copy can't leak either.
    expect((await get(`/files/${id}/preview`, owner)).status).toBe(200);
    for (const who of [field, outsider, undefined]) {
      const file = await get(`/files/${id}`, who);
      const preview = await get(`/files/${id}/preview`, who);
      expect(preview.status).toBe(file.status);
      expect(preview.status).toBeGreaterThanOrEqual(400);
      // Nor does a matching ETag say it exists.
      expect((await get(`/files/${id}/preview`, who, { "if-none-match": `"${id}-preview"` })).status).toBe(file.status);
    }
  });

  it("says there's no preview for a damaged PDF and for a photo, and the file itself still opens", async () => {
    const damaged = await upload(owner, Buffer.from("%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "latin1"), "application/pdf", "damaged.pdf");
    const photo = await upload(owner, billPhoto(), "image/png", "bill.png");
    for (const id of [damaged, photo]) {
      const res = await get(`/files/${id}/preview`, owner);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { message: string }).message).toBe(NO_PREVIEW_MESSAGE);
      expect((await get(`/files/${id}`, owner)).status).toBe(200);
    }
  });
});
