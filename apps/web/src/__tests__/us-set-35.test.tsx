import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BusinessDeletionStatus, DeletionBackupState } from "@spine/shared";

const { api, FakeApiError } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  FakeApiError: class extends Error {
    constructor(
      message: string,
      public status: number,
      public body: unknown,
    ) {
      super(message);
    }
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams() }));
vi.mock("../lib/api-client", () => ({ apiClient: api, ApiError: FakeApiError }));

import { BusinessDeletedNotice } from "../app/business-deleted/business-deleted-notice";
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, searchSettings } from "../components/settings-dialog";
import { DeleteBusinessPane, backupTime } from "../app/settings/panes/delete-business-pane";
import { rememberDeletedBusiness } from "../lib/deleted-business";

const status = (backup: DeletionBackupState | null = null, extra: Partial<BusinessDeletionStatus> = {}): BusinessDeletionStatus => ({
  businessName: "Riverstone Builders",
  counts: { contacts: 214, quotes: 96, invoices: 143, jobs: 1, files: 1284, fileBytes: 2_254_857_830, people: 9, sharedQuotes: 12, connectedAgents: 1 },
  bucket: "spine-backups / riverstone",
  bucketProblem: null,
  lastBackupAt: null,
  hasPassphrase: true,
  backup,
  ...extra,
});
const ready = (extra: Partial<Extract<DeletionBackupState, { status: "ready" }>> = {}): DeletionBackupState => ({
  status: "ready",
  to: "bucket",
  name: "spine-final-20261226-161200.tar.gz.enc",
  place: "spine-backups / riverstone",
  bytes: 2_362_232_012,
  finishedAt: new Date().toISOString(),
  validUntil: new Date(Date.now() + 3_600_000).toISOString(),
  saved: true,
  missingFiles: 0,
  ...extra,
});

async function open(current: BusinessDeletionStatus) {
  api.get.mockResolvedValue(current);
  const onOpenPane = vi.fn();
  render(<DeleteBusinessPane onOpenPane={onOpenPane} />);
  await screen.findByRole("heading", { name: "Know what goes" });
  return { onOpenPane };
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete business" });
const replace = vi.fn();

describe("US-SET-35", () => {
  beforeEach(() => {
    for (const fn of [...Object.values(api), replace]) fn.mockReset();
    window.sessionStorage.clear();
    vi.stubGlobal("location", { ...window.location, replace });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("says what goes, that books may have to be kept, and leads to Data export", async () => {
    const { onOpenPane } = await open(status());
    const list = screen.getByRole("list").textContent;
    expect(list).toContain("214 contacts, 96 quotes, 143 invoices, 1 job, your books and their history");
    expect(list).toContain("1,284 photos, receipts and PDFs (2.1 GB)");
    expect(list).toContain("9 people are signed out");
    expect(list).toContain("12 quotes shared with customers and 1 connected agent");
    fireEvent.click(screen.getByRole("button", { name: "export your records" }));
    expect(onOpenPane).toHaveBeenCalledWith("data-export");
  });

  it("tells an Owner who isn't the Primary Owner who can delete it", async () => {
    api.get.mockRejectedValue(new FakeApiError("You don't have access.", 403, { error: "PRIMARY_OWNER_ONLY", message: "Only the Primary Owner, Priya Raman, can delete the business." }));
    render(<DeleteBusinessPane onOpenPane={() => {}} />);
    expect(await screen.findByText("Only the Primary Owner, Priya Raman, can delete the business.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps Delete off, saying why, until there's a backup, the exact name and the password", async () => {
    await open(status(ready()));
    expect(button().disabled).toBe(true);
    expect(screen.getByText("Type the business's name as it's written above to turn this on.")).toBeTruthy();
    type("Type Riverstone Builders", "riverstone builders");
    expect(button().disabled).toBe(true);
    type("Type Riverstone Builders", "Riverstone Builders");
    expect(screen.getByText("Enter your password to turn this on.")).toBeTruthy();
    type("Your password", "a password");
    expect(button().disabled).toBe(false);
    expect(screen.getByText("This deletes everything at once.")).toBeTruthy();
  });

  it("deletes with no second question and goes to the last page", async () => {
    const done = { businessName: "Riverstone Builders", deletedAt: new Date().toISOString(), backup: { name: "spine-final-20261226-161200.tar.gz.enc", place: "spine-backups / riverstone" } };
    api.delete.mockResolvedValue(done);
    await open(status(ready()));
    type("Type Riverstone Builders", "Riverstone Builders");
    type("Your password", "a password");
    fireEvent.click(button());
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/business-deleted"));
    expect(api.delete).toHaveBeenCalledWith("/org", { name: "Riverstone Builders", password: "a password" });
    render(<BusinessDeletedNotice />);
    expect(await screen.findByRole("heading", { name: "Riverstone Builders has been deleted" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "How to restore it" }).getAttribute("href")).toBe("/help/self-hosting/backups/#restore");
    expect(screen.getByRole("link", { name: "Start a new business" }).getAttribute("href")).toBe("/signup");
  });

  it("shows a wrong password beside its field and stays", async () => {
    api.delete.mockRejectedValue(new FakeApiError("x", 400, { error: "WRONG_PASSWORD", message: "That password isn't right.", field: "password" }));
    await open(status(ready()));
    type("Type Riverstone Builders", "Riverstone Builders");
    type("Your password", "wrong");
    fireEvent.click(button());
    expect(await screen.findByText("That password isn't right.")).toBeTruthy();
    expect(screen.getByLabelText("Your password").getAttribute("aria-invalid")).toBe("true");
    expect(replace).not.toHaveBeenCalled();
  });

  it("offers to go without a backup only after one has failed", async () => {
    api.delete.mockResolvedValue({ businessName: "Riverstone Builders", deletedAt: "", backup: null });
    await open(status({ status: "failed", to: "bucket", reason: "Your backup storage couldn't be reached." }));
    expect(screen.getByTestId("backup-failed").textContent).toContain("Your backup storage couldn't be reached. Nothing has been deleted.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download backup instead" })).toBeTruthy();
    type("Type Riverstone Builders", "Riverstone Builders");
    type("Your password", "a password");
    expect(screen.getByText("Back up first to turn this on.")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Delete without a backup/ }));
    fireEvent.click(button());
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/org", { name: "Riverstone Builders", password: "a password", withoutBackup: true }));
  });

  it("isn't offered before a backup has been tried", async () => {
    await open(status());
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText("Back up first to turn this on.")).toBeTruthy();
  });

  it("follows a running backup, and says so when a restart lost it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.post.mockResolvedValue(status({ status: "running", to: "bucket", stage: "files", percent: 40, doneBytes: 1_395_864_371, totalBytes: 2_254_857_830 }));
    await open(status());
    fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
    expect((await screen.findByTestId("backup-running")).textContent).toContain("Copying files · 1.3 GB of 2.1 GB");
    expect(screen.getByRole("progressbar", { name: "Backup progress" })).toBeTruthy();
    expect(api.post).toHaveBeenCalledWith("/org/deletion/backup", { to: "bucket" });
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByText(/Spine restarted before the backup finished/)).toBeTruthy();
  });

  it("without a passphrase on the server, a download asks for one, typed twice, and the password", async () => {
    api.post.mockResolvedValue(status(ready({ to: "download", place: null, saved: false }), { bucket: null, hasPassphrase: false }));
    await open(status(null, { bucket: null, hasPassphrase: false }));
    fireEvent.click(screen.getByRole("button", { name: "Download a backup" }));
    const form = screen.getByTestId("backup-passphrase");
    const field = (label: string) => [...form.querySelectorAll("input")].find((i) => (i.labels?.[0]?.textContent ?? "").startsWith(label))!;
    fireEvent.change(field("Passphrase for this backup"), { target: { value: "short" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Use at least 12 characters.")).toBeTruthy();
    fireEvent.change(field("Passphrase for this backup"), { target: { value: "three blue kettles" } });
    fireEvent.change(field("Type the passphrase again"), { target: { value: "three blue kettle" } });
    fireEvent.submit(form);
    expect(await screen.findByText("The two passphrases don't match.")).toBeTruthy();
    fireEvent.change(field("Type the passphrase again"), { target: { value: "three blue kettles" } });
    fireEvent.change(field("Your password"), { target: { value: "a password" } });
    fireEvent.submit(form);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/org/deletion/backup", { to: "download", passphrase: "three blue kettles", password: "a password" }));
    // Made, but not yet downloaded: still off.
    expect((await screen.findByTestId("backup-to-download")).querySelector("a")?.getAttribute("href")).toMatch(/\/org\/deletion\/backup\/download$/);
    expect(screen.getByText("Download the backup to turn this on.")).toBeTruthy();
  });

  it("the last page still makes sense opened on its own", async () => {
    render(<BusinessDeletedNotice />);
    expect(screen.getByRole("heading", { name: "The business has been deleted" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "How to restore it" })).toBeNull();
    rememberDeletedBusiness({ businessName: "Riverstone Builders", deletedAt: "", backup: { name: "spine-final-1.tar.gz.enc", place: null } });
    render(<BusinessDeletedNotice />);
    expect(await screen.findByText(/which you downloaded/)).toBeTruthy();
  });

  it("is in its own Danger zone, last in the list", () => {
    expect(SETTINGS_GROUPS.at(-1)).toMatchObject({ key: "danger", label: "Danger zone" });
    expect(SETTINGS_SECTIONS.filter((s) => s.group === "danger").map((s) => s.key)).toEqual(["delete-business"]);
    expect(searchSettings(SETTINGS_SECTIONS, "danger").map((r) => r.section.label)).toEqual(["Delete business"]);
  });

  it("dates a backup by today or its day", () => {
    const at = new Date(2026, 11, 26, 16, 12);
    expect(backupTime(at.toISOString(), at).replace(/\s/g, " ")).toBe("today, 4:12 PM");
    expect(backupTime(at.toISOString(), new Date(2026, 11, 28)).replace(/\s/g, " ")).toBe("on Dec 26, 2026, 4:12 PM");
  });
});
