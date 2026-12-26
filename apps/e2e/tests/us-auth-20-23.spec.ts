import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { API_URL, Agent, transportFor, turnOnAgents } from "./agent-helpers";
import { expectNoAxeViolations } from "./axe";
import { clearInbox, extractLink, signUpNewOrg, waitForEmail } from "./helpers";
import { finishSetup, turnOnTwoFactor } from "./two-factor-helpers";

const PASSWORD = "copper-Tide-48-lantern";
const toasts = (page: Page) => page.locator('[data-testid="toast"]');

/** A new business whose Owner is signed in on this page. */
async function owner(page: Page): Promise<string> {
  const email = `us-auth-20-${randomUUID()}@example.com`;
  await signUpNewOrg(page, { name: "Priya Raman", email, password: PASSWORD });
  return email;
}

async function signOut(page: Page) {
  await page.goto("about:blank");
  await page.context().clearCookies();
}

async function givePassword(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

/** Someone who joined through an Owner's invitation, signed in in a browser of their own. */
async function joinAs(browser: Browser, ownerPage: Page, role: "staff" | "field", name: string) {
  const email = `${role}-${randomUUID()}@example.com`;
  const res = await ownerPage.request.post(`${API_URL}/org/invitations`, { headers: { "Idempotency-Key": randomUUID() }, data: { email, role } });
  const { id } = (await res.json()) as { id: string };
  const page = await (await browser.newContext({ baseURL: test.info().project.use.baseURL })).newPage();
  await page.goto(`/signup?inviteId=${id}&email=${encodeURIComponent(email)}`);
  await page.getByLabel(/^Name/).fill(name);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel(/^Confirm password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Accept" }).click();
  await page.waitForURL("**/dashboard");
  return { page, email };
}

test.describe("US-AUTH-20 and US-AUTH-21", () => {
  test("turn it on in Settings, then sign in with a code, and with a recovery code", async ({ page }) => {
    test.setTimeout(120_000);
    const email = await owner(page);
    await page.goto("/dashboard?settings=security");
    await page.getByRole("button", { name: "Turn on", exact: true }).click();
    const steps = page.getByTestId("two-factor-setup");
    await expectNoAxeViolations(page);
    await steps.getByLabel("Your password").fill("not-my-password");
    await steps.getByRole("button", { name: "Continue" }).click();
    await expect(steps).toContainText("That password isn't right.");
    await steps.getByLabel("Your password").fill(PASSWORD);
    await steps.getByRole("button", { name: "Continue" }).click();
    await expect(steps.getByAltText("QR code to scan with your authenticator app")).toBeVisible();
    await expectNoAxeViolations(page);
    const { phone, recoveryCodes } = await finishSetup(page);
    await expect(toasts(page).filter({ hasText: "Two-factor sign-in is on." })).toBeVisible();
    await expect(page.getByTestId("two-factor-on")).toContainText("10 recovery codes left.");
    // Not the toast, which may be fading in or out.
    await expectNoAxeViolations(page, ['[data-testid="toast"]']);

    // The password alone goes no further than the code.
    await signOut(page);
    await givePassword(page, email);
    await expect(page.getByRole("heading", { name: "Enter your code" })).toBeVisible();
    await expectNoAxeViolations(page);
    const code = page.getByLabel(/^6-digit code/);
    await expect(code).toBeFocused();
    const elsewhere = await page.context().newPage();
    await elsewhere.goto("/dashboard");
    await elsewhere.waitForURL(/\/login/);
    await elsewhere.close();

    // The code used to turn it on is used up, though its 30 seconds may not be over.
    await code.fill(phone.usedCode());
    await expect(page.getByRole("alert").filter({ hasText: "That code isn't right." })).toBeVisible();
    await expect(code).toHaveValue("");
    // Six digits are enough; there's nothing to press.
    await code.pressSequentially(await phone.code());
    await page.waitForURL("**/dashboard");

    await signOut(page);
    await givePassword(page, email);
    await page.getByRole("button", { name: "Use a recovery code" }).click();
    await page.getByLabel(/^Recovery code/).fill(recoveryCodes[0]!);
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.waitForURL("**/dashboard");
    await page.goto("/dashboard?settings=security");
    await expect(page.getByTestId("two-factor-on")).toContainText("9 recovery codes left.");
  });

  test("the session-expired dialog asks for the code and keeps the draft", async ({ page }) => {
    test.setTimeout(120_000);
    await owner(page);
    const { phone } = await turnOnTwoFactor(page, PASSWORD);
    await page.goto("/contacts?new=1");
    await page.getByLabel(/^Full name|^Company name/).fill("Riverstone");
    await page.context().clearCookies();
    await page.getByRole("button", { name: "Save contact" }).click();
    const dialog = page.getByTestId("session-expired-dialog");
    await dialog.getByRole("button", { name: "Log in again" }).click();
    await dialog.getByLabel(/^Password/).fill(PASSWORD);
    await dialog.getByRole("button", { name: "Log in" }).click();
    await expect(dialog).toContainText("Enter your code");
    await expectNoAxeViolations(page);
    await dialog.getByLabel(/^6-digit code/).fill(await phone.code());
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel(/^Full name|^Company name/)).toHaveValue("Riverstone");
    await page.getByRole("button", { name: "Save contact" }).click();
    await expect(page.getByText("Riverstone").first()).toBeVisible();
  });

  test("a password reset still ends at the code", async ({ page }) => {
    test.setTimeout(120_000);
    const email = await owner(page);
    const { phone } = await turnOnTwoFactor(page, PASSWORD);
    await signOut(page);
    await clearInbox();
    await page.goto("/forgot-password");
    await page.getByLabel(/^Email/).fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    const link = extractLink(await waitForEmail((e) => e.to.some((to) => to.address === email) && /password/i.test(e.subject)));
    await page.goto(link);
    await page.getByLabel(/^New password/).fill("another-Tide-49-lantern");
    await page.getByLabel(/^Confirm new password/).fill("another-Tide-49-lantern");
    await page.getByRole("button", { name: "Save password" }).click();
    await expect(page.getByTestId("code-step")).toContainText("Your new password is saved.");
    await page.getByLabel(/^6-digit code/).fill(await phone.code());
    await page.waitForURL("**/dashboard");
  });

  test("an agent's sign-in reaches the consent page only after the code", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const email = await owner(page);
    await turnOnAgents(page);
    const { phone } = await turnOnTwoFactor(page, PASSWORD);
    const agent = new Agent();
    await new Client({ name: "e2e", version: "1.0.0" }).connect(transportFor(agent)).catch(() => {});
    const tab = await (await browser.newContext()).newPage();
    await tab.goto(agent.url!.toString());
    await tab.getByLabel("Email").fill(email);
    await tab.getByLabel(/^Password/).fill(PASSWORD);
    await tab.getByRole("button", { name: "Log in" }).click();
    await expect(tab.getByRole("heading", { name: "Enter your code" })).toBeVisible();
    await tab.getByLabel(/^6-digit code/).fill(await phone.code());
    await expect(tab.getByTestId("agent-consent")).toContainText("Signed in as Priya Raman");
    await tab.context().close();
  });
});

test.describe("US-AUTH-22", () => {
  test("an Owner requires it, a Staff user sets it up before anything else, and the Owner resets it", async ({ page, browser }) => {
    test.setTimeout(180_000);
    await owner(page);
    const staff = await joinAs(browser, page, "staff", "Sarah Mendes");

    // The Owner's own comes first.
    await page.goto("/dashboard?settings=sign-in-security");
    const pane = page.getByTestId("sign-in-security");
    await expect(pane.getByRole("radio", { name: "Everyone" })).toBeDisabled();
    const { phone } = await turnOnTwoFactor(page, PASSWORD);
    await page.goto("/dashboard?settings=sign-in-security");
    await pane.getByRole("radio", { name: "Everyone" }).click();
    await expect(pane.getByTestId("who-is-asked")).toContainText("1 person covered hasn't set it up yet.");
    await expectNoAxeViolations(page);
    await pane.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved").first()).toBeVisible();
    await page.goto("/dashboard?settings=security");
    await expect(page.getByTestId("two-factor-on")).toContainText("Your business requires it, so it can't be turned off.");

    // Sarah was signed in all along. Whatever she opens next, this comes first.
    await staff.page.goto("/contacts");
    await staff.page.waitForURL("**/set-up-two-factor**");
    await expect(staff.page.getByRole("heading", { name: "Set up two-factor sign-in" })).toBeVisible();
    await expectNoAxeViolations(staff.page);
    await staff.page.getByLabel("Your password").fill(PASSWORD);
    await staff.page.getByRole("button", { name: "Continue" }).click();
    await finishSetup(staff.page);
    await staff.page.waitForURL(/\/(dashboard|contacts)/);

    // She has lost her phone and her codes.
    await page.goto("/team/users");
    const row = page.getByTestId("users-table").getByRole("row").filter({ hasText: "Sarah Mendes" });
    await expect(row).toContainText("Two-factor");
    await row.getByRole("button", { name: "Actions for Sarah Mendes" }).click();
    await page.getByRole("menuitem", { name: "Reset two-factor" }).click();
    const dialog = page.getByRole("dialog", { name: "Reset Sarah Mendes’s two-factor" });
    await dialog.getByLabel("Your password").fill(PASSWORD);
    await dialog.getByLabel("Code from your authenticator app").fill(await phone.code());
    await expectNoAxeViolations(page);
    await dialog.getByRole("button", { name: "Reset two-factor" }).click();
    await expect(toasts(page).filter({ hasText: "Sarah Mendes's two-factor is off." })).toBeVisible();
    await expect(row).not.toContainText("Two-factor");

    // Signed out everywhere; her password signs her in, to set it up again.
    await staff.page.goto("/dashboard");
    await staff.page.waitForURL(/\/login/);
    await givePassword(staff.page, staff.email);
    await staff.page.waitForURL("**/set-up-two-factor**");
    await staff.page.context().close();
  });
});

test.describe("US-AUTH-23", () => {
  test("a new password and deleting the business need a code while it's on", async ({ page }) => {
    test.setTimeout(120_000);
    const email = await owner(page);
    await page.goto("/dashboard?settings=delete-business");
    await expect(page.getByTestId("delete-business").getByLabel("Your password")).toBeVisible();
    await expect(page.getByTestId("delete-business").getByLabel("Code from your authenticator app")).toHaveCount(0);

    const { phone } = await turnOnTwoFactor(page, PASSWORD);
    const pane = page.getByTestId("account-security");
    await pane.getByLabel("Current password").fill(PASSWORD);
    await pane.getByLabel("New password", { exact: true }).fill("another-Tide-49-lantern");
    await pane.getByLabel("Confirm new password").fill("another-Tide-49-lantern");
    await expect(pane.getByRole("button", { name: "Change password" })).toBeDisabled();
    await pane.getByLabel("Code from your authenticator app").fill("000000");
    await pane.getByRole("button", { name: "Change password" }).click();
    await expect(pane).toContainText("That code isn't right.");
    await pane.getByLabel("Code from your authenticator app").fill(await phone.code());
    await pane.getByRole("button", { name: "Change password" }).click();
    await expect(toasts(page).filter({ hasText: "Password changed." })).toBeVisible();

    await page.goto("/dashboard?settings=delete-business");
    await expect(page.getByTestId("delete-business").getByLabel("Code from your authenticator app")).toBeVisible();
    await signOut(page);
    await givePassword(page, email, "another-Tide-49-lantern");
    await expect(page.getByRole("heading", { name: "Enter your code" })).toBeVisible();
  });
});
