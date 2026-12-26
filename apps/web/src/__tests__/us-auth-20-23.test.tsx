import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TwoFactorStatus } from "@spine/shared";

const { api, auth, me, toast, FakeApiError } = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  auth: { signIn: { email: vi.fn() }, twoFactor: { verifyTotp: vi.fn(), verifyBackupCode: vi.fn() }, signOut: vi.fn() },
  me: { twoFactorEnabled: false, refresh: vi.fn(async () => {}) },
  toast: vi.fn(),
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
vi.mock("../lib/api-client", () => ({ apiClient: api, ApiError: FakeApiError, SESSION_EXPIRED_EVENT: "spine:session-expired" }));
vi.mock("../lib/auth-client", () => ({ authClient: auth }));
vi.mock("../components/toast-host", () => ({ useToast: () => toast }));
vi.mock("../lib/account-context", () => ({ useAccount: () => ({ available: true, account: { id: "u1", email: "priya@example.com", twoFactorEnabled: me.twoFactorEnabled }, setAccount: vi.fn(), refresh: me.refresh }) }));

import { ResetTwoFactorDialog } from "../app/(app)/team/users/reset-two-factor-dialog";
import { TransferPrimaryOwnerDialog } from "../app/(app)/team/users/transfer-primary-owner-dialog";
import { SignInSecurityPane } from "../app/settings/panes/sign-in-security-pane";
import { ChangeEmailDialog } from "../components/change-email-dialog";
import { SessionExpiredDialog } from "../components/session-expired-dialog";
import { CodeStep } from "../components/two-factor/code-step";
import { TwoFactorCard } from "../components/two-factor/two-factor-card";
import type { MemberRow } from "../lib/members";
import { passwordStep } from "../lib/password-step";

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const refused = (error: string, message: string, field?: string, status = 400) => new FakeApiError(message, status, { error, message, field });
const CODES = Array.from({ length: 10 }, (_, i) => `aaaa${i}-bbbbb`);
const status = (extra: Partial<TwoFactorStatus> = {}): TwoFactorStatus => ({ enabled: true, since: "2026-12-20T09:00:00Z", recoveryCodesLeft: 10, required: false, ...extra });
const member = (extra: Partial<MemberRow>): MemberRow => ({ id: "m", userId: "u", name: "Sarah Mendes", email: "s@example.com", role: "staff", isActive: true, isPrimaryOwner: false, deactivatedAt: null, createdAt: "2026-01-01", ...extra });

// Radix measures its checkboxes and radios; jsdom has nothing to measure with.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

beforeEach(() => {
  for (const fn of [...Object.values(api), auth.signIn.email, auth.twoFactor.verifyTotp, auth.twoFactor.verifyBackupCode, toast]) fn.mockReset();
  me.twoFactorEnabled = false;
});

describe("US-AUTH-20", () => {
  it("turns on in three steps: the password, a code from the app, then the recovery codes, which have to be saved", async () => {
    api.get.mockResolvedValue(status({ enabled: false, since: null, recoveryCodesLeft: 0 }));
    const onChanged = vi.fn();
    render(<TwoFactorCard onChanged={onChanged} />);
    expect(await screen.findByText("Off")).toBeTruthy();
    press("Turn on");
    expect(screen.getByRole("dialog", { name: "Turn on two-factor" })).toBeTruthy();

    api.post.mockRejectedValueOnce(refused("WRONG_PASSWORD", "That password isn't right.", "password"));
    type("Your password", "nope");
    press("Continue");
    expect(await screen.findByText("That password isn't right.")).toBeTruthy();

    api.post.mockResolvedValueOnce({ key: "ABCD EFGH", uri: "otpauth://totp/x", qr: "data:image/png;base64,AA==" });
    type("Your password", "right");
    press("Continue");
    expect(await screen.findByAltText("QR code to scan with your authenticator app")).toBeTruthy();
    expect(screen.getByTestId("two-factor-key").textContent).toBe("ABCD EFGH");
    expect(api.post).toHaveBeenLastCalledWith("/users/me/two-factor/setup", { password: "right" });

    api.post.mockRejectedValueOnce(refused("WRONG_CODE", "That code isn't right.", "code"));
    type("Code from the app", "111 111");
    press("Continue");
    expect(await screen.findByText("That code isn't right.")).toBeTruthy();
    expect(onChanged).not.toHaveBeenCalled();

    api.post.mockResolvedValueOnce({ recoveryCodes: CODES });
    type("Code from the app", "222222");
    press("Continue");
    expect((await screen.findByTestId("recovery-codes")).textContent).toBe(CODES.join(""));
    expect(onChanged).toHaveBeenCalledOnce();
    // Shown once: Escape doesn't lose them, and Done waits for the tick.
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(button("Done").disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "I've saved these codes somewhere safe" }));
    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).toHaveBeenCalledWith("Two-factor sign-in is on.", "Your other devices are signed out, and any connected agents are disconnected.");
  });

  it("says how many recovery codes are left, and warns at three or fewer", async () => {
    api.get.mockResolvedValue(status());
    const { unmount } = render(<TwoFactorCard onChanged={() => {}} />);
    expect((await screen.findByTestId("two-factor-on")).textContent).toContain("10 recovery codes left.");
    expect(screen.queryByText(/Make new ones/)).toBeNull();
    unmount();
    for (const [left, words] of [
      [3, "You have 3 recovery codes left."],
      [1, "You have 1 recovery code left."],
      [0, "You have no recovery codes left."],
    ] as const) {
      api.get.mockResolvedValue(status({ recoveryCodesLeft: left }));
      const card = render(<TwoFactorCard onChanged={() => {}} />);
      expect(await screen.findByText(`${words} Make new ones, so a lost phone doesn't lock you out.`)).toBeTruthy();
      card.unmount();
    }
  });

  it("asks for the password and a code to turn it off", async () => {
    me.twoFactorEnabled = true;
    api.get.mockResolvedValue(status());
    render(<TwoFactorCard onChanged={() => {}} />);
    await screen.findByTestId("two-factor-on");
    press("Turn off");
    type("Your password", "right");
    const off = () => screen.getByRole("dialog", { name: "Turn off two-factor" }).querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(off().disabled).toBe(true);
    type("Code from your authenticator app", "123456");
    api.post.mockResolvedValue({ enabled: false });
    fireEvent.click(off());
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Two-factor sign-in is off.", "You sign in with your password alone."));
    expect(api.post).toHaveBeenCalledWith("/users/me/two-factor/turn-off", { password: "right", code: "123456" });
  });
});

describe("US-AUTH-21", () => {
  const show = () => {
    const onSignedIn = vi.fn();
    const onStartOver = vi.fn();
    render(<CodeStep heading={(title) => <h1>{title}</h1>} onSignedIn={onSignedIn} onStartOver={onStartOver} startOverLabel="Log in as someone else" />);
    return { onSignedIn, onStartOver };
  };

  it("tells a sign-in that needs a code from one that's finished or refused", async () => {
    auth.signIn.email.mockResolvedValueOnce({ data: { twoFactorRedirect: true }, error: null });
    expect(await passwordStep("a@b.c", "x")).toEqual({ status: "code" });
    auth.signIn.email.mockResolvedValueOnce({ data: { redirect: true, url: "https://spine/oauth/consent" }, error: null });
    expect(await passwordStep("a@b.c", "x")).toEqual({ status: "in", url: "https://spine/oauth/consent" });
    auth.signIn.email.mockResolvedValueOnce({ data: null, error: { status: 401 } });
    expect(await passwordStep("a@b.c", "x")).toEqual({ status: "refused", message: "That email and password don't match. Check both, or reset your password." });
  });

  it("checks six digits as soon as they're there, however they're pasted", async () => {
    const { onSignedIn } = show();
    auth.twoFactor.verifyTotp.mockResolvedValue({ data: {}, error: null });
    type(/^6-digit code/, "12345");
    expect(auth.twoFactor.verifyTotp).not.toHaveBeenCalled();
    await act(async () => type(/^6-digit code/, "123 456"));
    expect(auth.twoFactor.verifyTotp).toHaveBeenCalledExactlyOnceWith({ code: "123456" });
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it("clears a wrong code to type the next, and goes back to the password after too many or too long", async () => {
    const { onStartOver } = show();
    auth.twoFactor.verifyTotp.mockResolvedValueOnce({ data: null, error: { status: 401, code: "INVALID_CODE" } });
    await act(async () => type(/^6-digit code/, "111111"));
    expect(screen.getByRole("alert").textContent).toContain("That code isn't right. Use the newest one in your app, and check that your phone sets its time automatically.");
    expect(screen.getByLabelText<HTMLInputElement>(/^6-digit code/).value).toBe("");

    auth.twoFactor.verifyTotp.mockResolvedValueOnce({ data: null, error: { status: 429, code: "ACCOUNT_TEMPORARILY_LOCKED" } });
    await act(async () => type(/^6-digit code/, "111112"));
    expect(screen.getByRole("alert").textContent).toBe("Too many wrong codes. Wait 15 minutes and try again.");

    auth.twoFactor.verifyTotp.mockResolvedValueOnce({ data: null, error: { status: 400, code: "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" } });
    await act(async () => type(/^6-digit code/, "111113"));
    expect(onStartOver).toHaveBeenLastCalledWith("Too many wrong codes. Log in again to get another try.");
  });

  it("takes a recovery code when asked to, without checking it half typed", async () => {
    const { onSignedIn } = show();
    press("Use a recovery code");
    expect(screen.getByRole("heading", { name: "Use a recovery code" })).toBeTruthy();
    type(/^Recovery code/, "k7mwq-3xnpt");
    expect(auth.twoFactor.verifyBackupCode).not.toHaveBeenCalled();
    auth.twoFactor.verifyBackupCode.mockResolvedValue({ data: {}, error: null });
    await act(async () => press("Log in"));
    expect(auth.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: "k7mwq-3xnpt" });
    expect(onSignedIn).toHaveBeenCalledOnce();
  });

  it("asks for the code in the session-expired dialog before letting the page go on", async () => {
    render(<SessionExpiredDialog email="priya@example.com" />);
    act(() => void window.dispatchEvent(new CustomEvent("spine:session-expired", { detail: { mutation: true } })));
    press("Log in again");
    auth.signIn.email.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    type(/^Password/, "right");
    await act(async () => press("Log in"));
    expect(screen.getByTestId("session-expired-dialog").textContent).toContain("Enter your code");
    auth.twoFactor.verifyTotp.mockResolvedValue({ data: {}, error: null });
    await act(async () => type(/^6-digit code/, "123456"));
    expect(screen.queryByTestId("session-expired-dialog")).toBeNull();
  });
});

describe("US-AUTH-22", () => {
  const answer = (own: boolean, requiredFor = "nobody") =>
    api.get.mockImplementation(async (path: string) =>
      path === "/org/sign-in-security"
        ? { requiredFor }
        : path === "/users/me/two-factor"
          ? status({ enabled: own })
          : [member({ id: "1", role: "owner", twoFactorEnabled: own }), member({ id: "2" }), member({ id: "3", role: "field" }), member({ id: "4", isActive: false })],
    );

  it("says how many people will be asked before it's saved", async () => {
    answer(true);
    render(<SignInSecurityPane onOpenPane={() => {}} />);
    expect((await screen.findByRole("radio", { name: "Nobody" })).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Owners" }));
    expect(screen.getByTestId("who-is-asked").textContent).toContain("Everyone covered has it on.");
    fireEvent.click(screen.getByRole("radio", { name: "Owners and Staff" }));
    expect(screen.getByTestId("who-is-asked").textContent).toContain("1 person covered hasn't set it up yet.");
    fireEvent.click(screen.getByRole("radio", { name: "Everyone" }));
    expect(screen.getByTestId("who-is-asked").textContent).toContain("2 people covered haven't set it up yet.");
    api.put.mockResolvedValue({ requiredFor: "everyone" });
    await act(async () => press("Save"));
    expect(api.put).toHaveBeenCalledWith("/org/sign-in-security", { requiredFor: "everyone" });
    expect(button("Save").disabled).toBe(true);
  });

  it("sends an Owner without it to their own first", async () => {
    answer(false);
    const onOpenPane = vi.fn();
    render(<SignInSecurityPane onOpenPane={onOpenPane} />);
    expect((await screen.findByRole<HTMLButtonElement>("radio", { name: "Everyone" })).disabled).toBe(true);
    press("Open Password & security");
    expect(onOpenPane).toHaveBeenCalledWith("security");
  });

  it("can't be turned off by someone it's required for, only moved", async () => {
    api.get.mockResolvedValue(status({ required: true }));
    render(<TwoFactorCard onChanged={() => {}} />);
    expect((await screen.findByTestId("two-factor-on")).textContent).toContain("Your business requires it, so it can't be turned off.");
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    expect(button("Move to a new phone")).toBeTruthy();
  });

  it("resets someone else's with the Owner's own password and code", async () => {
    me.twoFactorEnabled = true;
    const onReset = vi.fn();
    const sarah = member({ id: "m2", twoFactorEnabled: true });
    render(<ResetTwoFactorDialog member={sarah} onOpenChange={() => {}} onReset={onReset} />);
    expect(screen.getByTestId("reset-what-happens").textContent).toContain("Sarah is signed out on every device, web and phone.");
    type("Your password", "mine");
    expect(button("Reset two-factor").disabled).toBe(true);
    type("Code from your authenticator app", "123456");
    api.post.mockResolvedValue({});
    await act(async () => press("Reset two-factor"));
    expect(api.post).toHaveBeenCalledWith("/org/members/m2/reset-two-factor", { password: "mine", code: "123456" });
    expect(onReset).toHaveBeenCalledWith(sarah);
  });
});

describe("US-AUTH-23", () => {
  it("asks for no code while two-factor is off, unless the API says it's needed", async () => {
    render(<ChangeEmailDialog open onOpenChange={() => {}} onChanged={() => {}} />);
    expect(screen.queryByLabelText("Code from your authenticator app")).toBeNull();
    type("New email", "new@example.com");
    type("Current password", "right");
    // Turned on in another tab.
    api.put.mockRejectedValue(refused("CODE_NEEDED", "Enter the code from your authenticator app.", "code"));
    await act(async () => press("Change email"));
    expect(api.put).toHaveBeenCalledWith("/users/me/email", { newEmail: "new@example.com", currentPassword: "right" });
    expect(screen.getByLabelText("Code from your authenticator app").getAttribute("aria-invalid")).toBe("true");
  });

  it("asks for the password and a code to transfer ownership only while it's on", async () => {
    const owners = [member({ id: "o2", role: "owner", name: "Dev Rao" })];
    const { unmount } = render(<TransferPrimaryOwnerDialog open onOpenChange={() => {}} owners={owners} onTransfer={async () => {}} />);
    expect(screen.queryByLabelText("Your password")).toBeNull();
    unmount();
    me.twoFactorEnabled = true;
    render(<TransferPrimaryOwnerDialog open onOpenChange={() => {}} owners={owners} onTransfer={async () => {}} />);
    expect(screen.getByLabelText("Your password")).toBeTruthy();
    expect(screen.getByLabelText("Code from your authenticator app")).toBeTruthy();
  });
});
