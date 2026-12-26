import { readFileSync } from "node:fs";
import { test, expect } from "./fixtures";
import { expectNoAxeViolations } from "./axe";
import { api } from "./quote-seed";
import { SITE_PHOTO, completeMilestone, invoiceMilestone, jobWithMilestones, uploadPhoto } from "./job-seed";

type Activity = { type: string; detail: string | null };

test.describe("US-JOB-40", () => {
  test("choosing photos asks for their milestone and captions before anything uploads", async ({ page, seededOrg: _ }) => {
    const { job } = await jobWithMilestones(page);
    await page.goto(`/jobs/${job.id}?tab=photos`);
    const photos = page.getByTestId("job-photos");
    const buffer = readFileSync(SITE_PHOTO);
    const files = ["gate-north.jpg", "wrong.jpg", "gate-south.jpg"].map((name) => ({ name, mimeType: "image/jpeg", buffer }));

    // Cancel uploads nothing.
    await photos.getByTestId("photo-input").setInputFiles(files);
    const dialog = page.getByTestId("photo-add-dialog");
    await expect(dialog.getByRole("heading", { name: "Add 3 photos" })).toBeVisible();
    await expectNoAxeViolations(page);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(photos.getByTestId("photo-tile")).toHaveCount(0);

    await photos.getByTestId("photo-input").setInputFiles(files);
    await dialog.getByRole("button", { name: "Leave out wrong.jpg" }).click();
    await expect(dialog.getByTestId("photo-add-row")).toHaveCount(2);
    await dialog.getByRole("combobox", { name: "Milestone" }).click();
    await expect(page.getByRole("option")).toHaveText(["Site photos (no milestone)", "Site preparation", "Steel structure", "Roofing & handover"]);
    await page.getByRole("option", { name: "Steel structure" }).click();
    await dialog.getByRole("textbox", { name: "Caption for gate-north.jpg" }).fill("North gate");
    await dialog.getByRole("button", { name: "Add 2 photos" }).click();

    await expect(photos.getByTestId("photo-tile")).toHaveCount(2);
    await expect(photos.getByTestId("photo-group")).toHaveCount(1);
    await expect(photos.getByTestId("photo-group")).toContainText("Steel structure");
    const saved = await api<{ caption: string | null }[]>(page, "GET", `/jobs/${job.id}/photos`);
    expect(saved.map((p) => p.caption).sort()).toEqual(["North gate", null]);
  });

  test("a saved photo's caption and milestone are edited from its menu and from the viewer", async ({ page, seededOrg: _ }) => {
    const { job } = await jobWithMilestones(page);
    await api(page, "POST", `/jobs/${job.id}/photos`, { fileId: await uploadPhoto(page), caption: "Gate" });
    for (const caption of ["Fence", "Footing"]) await api(page, "POST", `/jobs/${job.id}/photos`, { fileId: await uploadPhoto(page), caption });
    await page.goto(`/jobs/${job.id}?tab=photos`);
    const photos = page.getByTestId("job-photos");
    await expect(photos.getByTestId("photo-group")).toContainText("Site photos · 3");

    await photos.getByRole("button", { name: "Actions for Gate" }).click();
    await page.getByRole("menuitem", { name: "Edit details" }).click();
    const dialog = page.getByTestId("photo-edit-dialog");
    await expect(dialog.getByRole("textbox", { name: "Caption" })).toHaveValue("Gate");
    await expectNoAxeViolations(page);
    await dialog.getByRole("textbox", { name: "Caption" }).fill("North gate");
    await dialog.getByRole("combobox", { name: "Milestone" }).click();
    await page.getByRole("option", { name: "Site preparation" }).click();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByTestId("toast").getByText("Photo details saved").first()).toBeVisible();
    await expect(photos.getByTestId("photo-group").filter({ hasText: "Site preparation · 1" })).toBeVisible();

    // The viewer stays on the photo, and shows the new caption.
    await photos.getByRole("button", { name: "Open North gate full size" }).click();
    const viewer = page.getByTestId("photo-viewer");
    await viewer.getByTestId("photo-viewer-edit").click();
    await dialog.getByRole("textbox", { name: "Caption" }).fill("North gate, hung");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(viewer).toContainText("North gate, hung");

    await page.keyboard.press("Escape");

    // Moved to another milestone from the viewer: it follows the photo there. The arrow keys type in the caption.
    await photos.getByRole("button", { name: "Open Fence full size" }).click();
    const where = (await viewer.getByRole("heading").innerText()).trim();
    await viewer.getByTestId("photo-viewer-edit").click();
    await dialog.getByRole("textbox", { name: "Caption" }).press("ArrowLeft");
    await dialog.getByRole("textbox", { name: "Caption" }).press("ArrowRight");
    await expect(page.getByTestId("photo-viewer").getByText(where)).toHaveCount(1);
    await dialog.getByRole("combobox", { name: "Milestone" }).click();
    await page.getByRole("option", { name: "Site preparation" }).click();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(viewer).toContainText(/Site preparation · \d of 2/);
    await expect(viewer).toContainText("Fence");

    const activity = await api<Activity[]>(page, "GET", `/jobs/${job.id}/activity`);
    expect(activity.filter((a) => a.type === "photo_updated").map((a) => a.detail)).toEqual(expect.arrayContaining(["North gate · Site preparation", "North gate, hung"]));
    await page.goto(`/jobs/${job.id}?tab=activity`);
    await expect(page.getByText("North gate · Site preparation").first()).toBeVisible();
  });

  test("says what an invoiced milestone means before a photo is added to it", async ({ page, seededOrg: _ }) => {
    const { job, milestones } = await jobWithMilestones(page);
    await completeMilestone(page, job.id, milestones[0]!.id);
    await invoiceMilestone(page, job.id, milestones[0]!.id);
    await page.goto(`/jobs/${job.id}?tab=photos`);
    await page.getByTestId("job-photos").getByTestId("photo-input").setInputFiles([{ name: "late.jpg", mimeType: "image/jpeg", buffer: readFileSync(SITE_PHOTO) }]);
    const dialog = page.getByTestId("photo-add-dialog");
    await expect(dialog.getByRole("heading", { name: "Add photo" })).toBeVisible();
    await dialog.getByRole("combobox", { name: "Milestone" }).click();
    await page.getByRole("option", { name: "Site preparation · invoiced" }).click();
    await expect(dialog).toContainText("This milestone is invoiced. Once added, only an Owner can edit or delete these photos.");
  });
});
