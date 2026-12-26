import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PHOTO_ALREADY_DELETED_MESSAGE, PHOTO_CAPTION_MAX, PHOTO_EDIT_NOT_YOURS_MESSAGE, PHOTO_LOCKED, PHOTO_MILESTONE_INVOICED_MESSAGE, PHOTO_NOT_YOURS, photoEditLockedMessage } from "@spine/shared";
import { createDb, type Database } from "../../db/client";
import { auditLog, jobAssignments, jobs, member, milestones, session as sessionTable, teamMemberships, teamPrivileges, teams } from "../../db/schema";
import { customerWithJob } from "../mobile/field-user.test-helper";
import { createTestApp, signUp, type TestApp } from "../../test-utils/test-app";
import { billPhoto } from "../../test-utils/bill-documents";

type Who = { cookie: string; userId: string };
type Photo = { id: string; fileId: string; caption: string | null; milestoneId: string | null; locked: boolean; lockedBy: string | null; canEdit: boolean };
type Activity = { type: string; actorName: string | null; detail: string | null };

/**
 * US-JOB-40 (D-288) — a photo's caption and milestone can be changed after
 * it's added, by whoever may delete it; a locked photo, or a move to an
 * invoiced milestone, is Owner-only. The job's activity and the photo's
 * history keep what changed. Requires local Postgres.
 */
describe("US-JOB-40 · edit a job photo's details (requires local Postgres)", () => {
  let testApp: TestApp;
  let db: Database;
  let orgId: string;
  let jobId: string;
  let otherJobId: string;
  const owner: Who = { cookie: "", userId: "" };
  const field: Who = { cookie: "", userId: "" };
  const staff: Who = { cookie: "", userId: "" };
  const staffOthers: Who = { cookie: "", userId: "" };

  const call = (who: Who, method: string, path: string, body?: unknown) =>
    fetch(`${testApp.baseUrl}${path}`, { method, headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), cookie: who.cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async <T>(res: Response) => {
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return (await res.json()) as T;
  };
  const refusal = async (res: Response) => {
    const body = (await res.json()) as { error?: string; message: string };
    return { status: res.status, error: body.error, message: body.message };
  };
  const addPhoto = async (who: Who, onJob: string, extra: { caption?: string; milestoneId?: string } = {}) => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(billPhoto())], { type: "image/png" }), "site.png");
    const file = await json<{ id: string }>(await fetch(`${testApp.baseUrl}/files`, { method: "POST", headers: { cookie: who.cookie, "Idempotency-Key": randomUUID() }, body: form }));
    const photo = await json<{ id: string }>(await call(who, "POST", `/jobs/${onJob}/photos`, { fileId: file.id, ...extra }));
    return { id: photo.id, fileId: file.id };
  };
  const list = async (who: Who, onJob = jobId) => json<Photo[]>(await call(who, "GET", `/jobs/${onJob}/photos`));
  const edit = (who: Who, photoId: string, body: unknown, onJob = jobId) => call(who, "PUT", `/jobs/${onJob}/photos/${photoId}`, body);
  const activity = async () => json<Activity[]>(await call(owner, "GET", `/jobs/${jobId}/activity`));
  const newMilestone = async (name: string, status: "pending" | "invoiced" = "pending", onJob = jobId) => (await db.insert(milestones).values({ jobId: onJob, orgId, name, status, amount: 100 }).returning())[0]!.id;

  async function join(who: Who, role: "staff" | "field", capabilities: string[] = []) {
    await db.delete(member).where(eq(member.userId, who.userId));
    const [row] = await db.insert(member).values({ id: randomUUID(), organizationId: orgId, userId: who.userId, role, createdAt: new Date() }).returning();
    await db.update(sessionTable).set({ activeOrganizationId: orgId }).where(eq(sessionTable.userId, who.userId));
    if (capabilities.length) {
      const [team] = await db.insert(teams).values({ orgId, name: `Photos ${randomUUID()}` }).returning();
      await db.insert(teamPrivileges).values(capabilities.map((capability) => ({ teamId: team!.id, capability, granted: true })));
      await db.insert(teamMemberships).values({ teamId: team!.id, memberId: row!.id });
    }
  }

  beforeAll(async () => {
    testApp = await createTestApp();
    db = createDb(process.env.DATABASE_URL ?? "postgres://spine:spine@localhost:5432/spine");
    for (const [who, name] of [[owner, "Priya Raman"], [field, "Marcus Webb"], [staff, "Kavya Iyer"], [staffOthers, "Ravi Kumar"]] as const) {
      Object.assign(who, await signUp(testApp.baseUrl, { email: `us-job-40-${randomUUID()}@example.com`, password: "testpassword123", name }));
    }
    orgId = (await db.select().from(member).where(eq(member.userId, owner.userId)))[0]!.organizationId;
    await join(field, "field");
    await join(staff, "staff", ["jobs.open", "job_photos.edit_own"]);
    await join(staffOthers, "staff", ["jobs.open", "job_photos.edit_own", "job_photos.edit_others"]);
    ({ jobId } = await customerWithJob(db, orgId));
    ({ jobId: otherJobId } = await customerWithJob(db, orgId));
    await db.insert(jobAssignments).values({ jobId, userId: field.userId, orgId });
  }, 120_000);

  afterAll(async () => {
    await testApp?.close();
  });

  it("the person who added a photo changes its caption and milestone, and a field left out stays", async () => {
    const steel = await newMilestone("Steel frame");
    const mine = await addPhoto(field, jobId, { caption: "North" });
    expect((await list(field)).find((p) => p.id === mine.id)).toMatchObject({ canEdit: true, milestoneId: null });

    expect(await json(await edit(field, mine.id, { caption: "  North wall  ", milestoneId: steel }))).toEqual({ id: mine.id, caption: "North wall", milestoneId: steel });
    expect((await list(field)).find((p) => p.id === mine.id)).toMatchObject({ caption: "North wall", milestoneId: steel });
    expect((await activity()).find((a) => a.type === "photo_updated")).toMatchObject({ actorName: "Marcus Webb", detail: "North wall · Steel frame" });
    const [kept] = await db.select().from(auditLog).where(and(eq(auditLog.entityType, "job_photo"), eq(auditLog.entityId, mine.id), eq(auditLog.action, "updated")));
    expect(kept!.changes).toEqual([{ field: "caption", from: "North", to: "North wall" }, { field: "milestone", from: null, to: "Steel frame" }]);

    // Only the caption, then only the milestone; an empty caption is none.
    expect(await json(await edit(field, mine.id, { caption: "" }))).toMatchObject({ caption: null, milestoneId: steel });
    expect(await json(await edit(field, mine.id, { milestoneId: null }))).toMatchObject({ caption: null, milestoneId: null });
  });

  it("saving the same details records nothing", async () => {
    const mine = await addPhoto(field, jobId, { caption: "Gate" });
    const before = (await activity()).filter((a) => a.type === "photo_updated").length;
    expect((await edit(field, mine.id, { caption: "Gate", milestoneId: null })).status).toBe(200);
    expect((await activity()).filter((a) => a.type === "photo_updated")).toHaveLength(before);
  });

  it("someone else's photo: Field and Staff without the grant are refused; Owners and Staff granted it can edit it", async () => {
    const ownersPhoto = await addPhoto(owner, jobId, { caption: "Before" });
    for (const [who, may] of [[field, false], [staff, false], [staffOthers, true], [owner, true]] as const) {
      expect((await list(who)).find((p) => p.id === ownersPhoto.id)?.canEdit).toBe(may);
      const res = await edit(who, ownersPhoto.id, { caption: `By ${who.userId}` });
      if (may) expect(res.status).toBe(200);
      else expect(await refusal(res)).toEqual({ status: 403, error: PHOTO_NOT_YOURS, message: PHOTO_EDIT_NOT_YOURS_MESSAGE });
    }
    // On a job they aren't assigned to, there's nothing there.
    const elsewhere = await addPhoto(owner, otherJobId);
    expect((await edit(field, elsewhere.id, { caption: "x" }, otherJobId)).status).toBe(404);
  });

  it("only an Owner moves a photo to an invoiced milestone, or edits one that's there", async () => {
    const billed = await newMilestone("Foundations", "invoiced");
    const mine = await addPhoto(field, jobId, { caption: "Footing" });
    expect(await refusal(await edit(field, mine.id, { milestoneId: billed }))).toEqual({ status: 409, error: PHOTO_LOCKED, message: PHOTO_MILESTONE_INVOICED_MESSAGE });
    expect(await refusal(await edit(staffOthers, mine.id, { milestoneId: billed }))).toMatchObject({ status: 409, error: PHOTO_LOCKED });
    expect((await edit(owner, mine.id, { milestoneId: billed })).status).toBe(200);

    expect((await list(field)).find((p) => p.id === mine.id)).toMatchObject({ locked: true, canEdit: false });
    expect(await refusal(await edit(field, mine.id, { caption: "Changed" }))).toEqual({ status: 409, error: PHOTO_LOCKED, message: photoEditLockedMessage("milestone_invoiced") });
    expect(await refusal(await edit(field, mine.id, { milestoneId: null }))).toMatchObject({ status: 409, error: PHOTO_LOCKED });
    expect((await edit(owner, mine.id, { caption: "Footing, east" })).status).toBe(200);
  });

  it("a Completed job's photos can be edited only by an Owner", async () => {
    const mine = await addPhoto(field, jobId);
    await db.update(jobs).set({ status: "completed" }).where(eq(jobs.id, jobId));
    expect(await refusal(await edit(field, mine.id, { caption: "Late" }))).toEqual({ status: 409, error: PHOTO_LOCKED, message: photoEditLockedMessage("job_completed") });
    expect((await edit(owner, mine.id, { caption: "Late" })).status).toBe(200);
    await db.update(jobs).set({ status: "active" }).where(eq(jobs.id, jobId));
  });

  it("refuses another job's milestone, a caption that's too long, unknown fields and a deleted photo", async () => {
    const elsewhere = await newMilestone("Not this job", "pending", otherJobId);
    const mine = await addPhoto(field, jobId);
    expect(await refusal(await edit(field, mine.id, { milestoneId: elsewhere }))).toMatchObject({ status: 400, message: "Choose one of this job's milestones." });
    expect((await edit(field, mine.id, { caption: "x".repeat(PHOTO_CAPTION_MAX + 1) })).status).toBe(400);
    expect((await edit(field, mine.id, { fileId: randomUUID() })).status).toBe(400);
    expect((await call(field, "DELETE", `/jobs/${jobId}/photos/${mine.id}`, {})).status).toBe(200);
    expect(await refusal(await edit(field, mine.id, { caption: "x" }))).toMatchObject({ status: 404, message: PHOTO_ALREADY_DELETED_MESSAGE });
  });
});
