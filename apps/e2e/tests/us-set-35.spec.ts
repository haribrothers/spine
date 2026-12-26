import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expectNoAxeViolations } from "./axe";
import { DEMO_FIELD_USER, expect, logIn, test } from "./fixtures";
import { signUpNewOrg } from "./helpers";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4110";
const APP_URL = process.env.APP_URL ?? "http://localhost:3110";
const cors = { "Access-Control-Allow-Origin": APP_URL, "Access-Control-Allow-Credentials": "true", "Access-Control-Allow-Headers": "content-type,idempotency-key", "Access-Control-Allow-Methods": "GET,POST,DELETE" };
/** The parts of the API's answers this spec reads and makes up. */
type DeletionBackupState = { status: "running" | "failed" | "ready" } & Record<string, unknown>;
type BusinessDeletionStatus = { businessName: string } & Record<string, unknown>;
const NAME = "spine-final-20261226-161200.tar.gz.enc";

/**
 * The page's own flow. The API is real for what it shows and who may open it;
 * making the backup and deleting are answered here, because the database is
 * shared with every other spec. The real thing (every table, file, job and
 * snapshot, and a restore) is us-set-35.http.integration.test.ts.
 */
async function standIn(page: Page) {
  let backup: DeletionBackupState | null = null;
  const deleted: unknown[] = [];
  let next: DeletionBackupState = { status: "failed", to: "bucket", reason: "Your backup storage couldn't be reached." };
  const real = async () => (await (await page.request.get(`${API_URL}/org/deletion`)).json()) as BusinessDeletionStatus;
  const answer = async () => ({ ...(await real()), bucket: "spine-backups / riverstone", bucketProblem: null, hasPassphrase: true, backup });
  await page.route(`${API_URL}/org/deletion`, async (route) => {
    const json = await answer();
    // Running shows once, then it's finished.
    if (backup?.status === "running") backup = next;
    await route.fulfill({ headers: cors, json });
  });
  await page.route(`${API_URL}/org/deletion/backup`, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    backup = { status: "running", to: "bucket", stage: "upload", percent: 60, doneBytes: 1_300_000_000, totalBytes: 2_200_000_000 };
    await route.fulfill({ status: 202, headers: cors, json: await answer() });
  });
  await page.route(`${API_URL}/org`, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON() as { password: string };
    if (body.password === "wrong") return route.fulfill({ status: 400, headers: cors, json: { statusCode: 400, error: "WRONG_PASSWORD", message: "That password isn't right.", field: "password" } });
    deleted.push(body);
    await route.fulfill({ headers: cors, json: { businessName: (await real()).businessName, deletedAt: new Date().toISOString(), backup: { name: NAME, place: "spine-backups / riverstone" } } });
  });
  return {
    deleted,
    finishWith: (state: DeletionBackupState) => {
      next = state;
    },
  };
}

test.describe("US-SET-35", () => {
  test("the Primary Owner backs up, confirms and deletes; the last page says where the backup is", async ({ page }) => {
    await signUpNewOrg(page, { name: "Priya Raman", email: `e2e-set-35-${randomUUID()}@example.com`, password: "e2e-test-password-1" });
    const { deleted, finishWith } = await standIn(page);
    await page.goto("/dashboard?settings=data-export");
    const dialog = page.getByRole("dialog");
    // Last in the list, in its own group.
    await expect(dialog.getByTestId("settings-sections")).toContainText(/Danger zone\s*Delete business$/);
    await dialog.getByTestId("settings-sections").getByRole("button", { name: "Delete business" }).click();
    const pane = dialog.getByTestId("delete-business");
    await expect(pane.getByText(/^Permanently delete .+ and everything in this Spine\. This can't be undone\.$/)).toBeVisible();
    await expect(pane.getByText(/1 person is signed out/)).toBeVisible();
    const remove = pane.getByRole("button", { name: "Delete business" });
    await expect(remove).toBeDisabled();

    // A failed backup, and only then the way to go without one.
    await expect(pane.getByRole("checkbox")).toHaveCount(0);
    await pane.getByRole("button", { name: "Back up now" }).click();
    await expect(pane.getByTestId("backup-running")).toContainText("Uploading · 1.2 GB of 2 GB");
    await expect(pane.getByTestId("backup-failed")).toContainText("Your backup storage couldn't be reached. Nothing has been deleted.");
    await expect(pane.getByRole("checkbox", { name: /Delete without a backup/ })).toBeVisible();
    await expectNoAxeViolations(page);

    const at = Date.now();
    finishWith({ status: "ready", to: "bucket", name: NAME, place: "spine-backups / riverstone", bytes: 2_300_000_000, finishedAt: new Date(at).toISOString(), validUntil: new Date(at + 3_600_000).toISOString(), saved: true, missingFiles: 0 });
    await pane.getByRole("button", { name: "Try again" }).click();
    await expect(pane.getByTestId("backup-ready")).toContainText(NAME);
    await expect(pane.getByRole("checkbox")).toHaveCount(0);
    await expectNoAxeViolations(page);

    const businessName = ((await (await page.request.get(`${API_URL}/org/deletion`)).json()) as BusinessDeletionStatus).businessName;
    await pane.getByLabel(`Type ${businessName}`).fill(businessName);
    await pane.getByLabel("Your password").fill("wrong");
    await remove.click();
    await expect(pane.getByText("That password isn't right.")).toBeVisible();
    // Typing here isn't an unsaved change to the settings.
    await expect(dialog.getByTestId("settings-unsaved-dot")).toHaveCount(0);

    await pane.getByLabel("Your password").fill("right");
    await remove.click();
    await page.waitForURL("**/business-deleted");
    expect(deleted).toEqual([{ name: businessName, password: "right" }]);
    await expect(page.getByRole("heading", { name: `${businessName} has been deleted` })).toBeVisible();
    await expect(page.getByText(`is ${NAME} in spine-backups / riverstone.`)).toBeVisible();
    await expect(page.getByRole("link", { name: "Start a new business" })).toHaveAttribute("href", "/signup");
    await expectNoAxeViolations(page);
    await page.getByRole("link", { name: "How to restore it" }).click();
    await expect(page.getByRole("heading", { name: "Restore", exact: true })).toBeVisible();
  });

  test("the Field crew is refused by the API", async ({ page: _page, seededOrg: _, browser }) => {
    const context = await browser.newContext();
    const field = await context.newPage();
    await logIn(field, DEMO_FIELD_USER);
    expect((await field.request.get(`${API_URL}/org/deletion`)).status()).toBe(403);
    expect((await field.request.delete(`${API_URL}/org`, { headers: { "Idempotency-Key": randomUUID() }, data: { name: "x", password: "x" } })).status()).toBe(403);
    await context.close();
  });
});
