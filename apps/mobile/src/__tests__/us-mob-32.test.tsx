import { Alert, Linking, Share, Text } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Clipboard from "expo-clipboard";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ThemeProvider } from "@spine/ui-native";
import "../test-utils/router-mock";
import { ApiError, TwoFactorSetupRequiredError } from "../lib/api/errors";
import { apiRequest } from "../lib/api/request";
import { codeSignIn, passwordSignIn } from "../lib/session/sign-in";
import { SessionProvider, useSession } from "../lib/session/session-provider";
import { SyncProvider } from "../lib/outbox/sync-provider";
import { outbox } from "../lib/outbox/outbox";
import { syncEngine } from "../lib/outbox/sync-engine";
import { classify } from "../lib/outbox/send";
import { ChoosePasswordScreen } from "../features/auth/choose-password-screen";
import { SetUpTwoFactorScreen } from "../features/auth/set-up-two-factor-screen";
import { SignInScreen } from "../features/auth/sign-in-screen";
import { queuePhotos } from "../test-utils/outbox";
import { jsonResponse, MARCUS, renderWithSession } from "../test-utils/session";

const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockStore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockStore.delete(key)),
}));
jest.mock("expo-network", () => ({
  getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => true) }));

const API = "https://spine.example/api";
const STEP = "2fa-abc.signature%3D";
const CODES = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
const SETUP = { key: "JBSW Y3DP EHPK 3PXP", uri: "otpauth://totp/Spine:marcus?secret=JBSWY3DPEHPK3PXP", qr: "data:," };

/** The server, by path; each answers the next response in its list, then keeps giving the last. */
let answers: Record<string, Response[]>;
const fetchMock = jest.fn(async (url: string, _init?: RequestInit) => {
  const path = Object.keys(answers).find((end) => url.endsWith(end));
  if (!path) throw new Error(`Unexpected request: ${url}`);
  return answers[path]!.length > 1 ? answers[path]!.shift()! : answers[path]![0]!;
});
const callsTo = (end: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(end));
const headersOf = (end: string) => callsTo(end).at(-1)![1]!.headers as Record<string, string>;

beforeEach(() => {
  mockStore.clear();
  jest.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  answers = {
    "/health": [jsonResponse(200, { status: "ok", service: "spine", appUrl: "https://spine.example" })],
    "/sign-in/email": [jsonResponse(200, { twoFactorRedirect: true }, { "x-spine-two-factor-step": STEP })],
    "/two-factor/verify-totp": [jsonResponse(200, {}, { "set-auth-token": "session-token" })],
    "/two-factor/verify-backup-code": [jsonResponse(200, {}, { "set-auth-token": "session-token" })],
    "/org/members/me": [jsonResponse(200, MARCUS.member)],
  };
});

/** Sign in, or who's in, as the app decides it. */
function Where() {
  const { state } = useSession();
  if (state.status === "loading") return null;
  if (state.status === "signedOut") return <SignInScreen />;
  return state.session.member.mustSetUpTwoFactor ? <SetUpTwoFactorScreen /> : <Text>{`In as ${state.session.member.name}`}</Text>;
}

function renderApp() {
  return render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 393, height: 852 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <ThemeProvider storage={{ getPreference: async () => null, setPreference: async () => {} }}>
        <SessionProvider>
          <SyncProvider>
            <Where />
          </SyncProvider>
        </SessionProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}

async function typePassword() {
  fireEvent.changeText(await screen.findByTestId("sign-in-server"), "spine.example");
  fireEvent.changeText(screen.getByTestId("sign-in-email"), "marcus.webb@riverstone.example");
  fireEvent.changeText(screen.getByTestId("sign-in-password"), "harbor-Velvet-73-quill");
  fireEvent.press(screen.getByTestId("sign-in-submit"));
}

describe("US-MOB-32 · sign in with a code", () => {
  it("asks for the code after the right password, and signs in as soon as six digits are in", async () => {
    renderApp();
    await typePassword();
    expect(await screen.findByRole("header", { name: "Enter your code" })).toBeTruthy();
    // The phone's password manager offers it.
    expect(screen.getByTestId("code-field").props.autoComplete).toBe("one-time-code");
    fireEvent.changeText(screen.getByTestId("code-field"), "123 456");
    expect(await screen.findByText("In as Marcus Webb")).toBeTruthy();
    expect(callsTo("/two-factor/verify-totp")).toHaveLength(1);
    expect(JSON.parse(callsTo("/two-factor/verify-totp")[0]![1]!.body as string)).toEqual({ code: "123456" });
    expect(headersOf("/two-factor/verify-totp")["X-Spine-Two-Factor-Step"]).toBe(STEP);
    expect(callsTo("/two-factor/verify-totp")[0]![1]!.credentials).toBe("omit");
  });

  it("keeps the waiting sign-in out of the phone's storage, and the session only in the secure store", async () => {
    renderApp();
    await typePassword();
    await screen.findByTestId("code-field");
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId("code-field"), "123456");
    await screen.findByText("In as Marcus Webb");
    expect([...mockStore.values()].join()).not.toContain(STEP);
    expect(JSON.parse(mockStore.get("spine.session")!)).toMatchObject({ token: "session-token" });
    expect(JSON.parse(mockStore.get("spine.session")!)).not.toHaveProperty("step");
  });

  it("says a code is wrong and takes another; too many go back to the password", async () => {
    answers["/two-factor/verify-totp"] = [jsonResponse(401, { code: "INVALID_CODE" }), jsonResponse(400, { code: "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" })];
    renderApp();
    await typePassword();
    fireEvent.changeText(await screen.findByTestId("code-field"), "111111");
    expect(await screen.findByText(/That code isn't right/)).toBeTruthy();
    expect(screen.getByTestId("code-field").props.value).toBe("");
    fireEvent.changeText(screen.getByTestId("code-field"), "222222");
    expect(await screen.findByText(/Too many wrong codes/)).toBeTruthy();
    expect(screen.getByTestId("sign-in-submit")).toBeTruthy();
    expect(screen.getByTestId("sign-in-password").props.value).toBe("");
  });

  it("takes a recovery code, which waits for Sign in", async () => {
    renderApp();
    await typePassword();
    await screen.findByTestId("code-field");
    fireEvent.press(screen.getByTestId("code-swap"));
    expect(screen.getByRole("header", { name: "Use a recovery code" })).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("code-field"), "abcd1-efgh1");
    expect(callsTo("/two-factor/verify-backup-code")).toHaveLength(0);
    fireEvent.press(screen.getByTestId("code-submit"));
    expect(await screen.findByText("In as Marcus Webb")).toBeTruthy();
    expect(callsTo("/two-factor/verify-totp")).toHaveLength(0);
  });

  it("goes back to the password", async () => {
    renderApp();
    await typePassword();
    await screen.findByTestId("code-field");
    fireEvent.press(screen.getByTestId("code-start-over"));
    expect(screen.getByTestId("sign-in-password")).toBeTruthy();
  });

  it("tells the server it can ask for a code, on sign-in and on every request", async () => {
    await passwordSignIn(API, "marcus@example.com", "pw");
    expect(headersOf("/sign-in/email")["X-Spine-Two-Factor"]).toBe("1");
    await apiRequest(API, "GET", "/org/members/me", { token: "t" });
    expect(headersOf("/org/members/me")["X-Spine-Two-Factor"]).toBe("1");
  });

  it("says when the code couldn't be checked", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Network request failed"));
    await expect(codeSignIn(API, STEP, "123456", false)).rejects.toMatchObject({ startOver: false, message: expect.stringContaining("couldn't be checked") });
  });
});

describe("US-MOB-32 · set up two-factor when it's required", () => {
  const REQUIRED = { ...MARCUS, member: { ...MARCUS.member, mustSetUpTwoFactor: true } };
  const signedIn = { state: { status: "signedIn" as const, session: REQUIRED }, lastSession: REQUIRED };
  const request = jest.fn(async (_method: string, path: string, _options?: { body?: unknown }): Promise<unknown> => (path.endsWith("/setup") ? SETUP : { recoveryCodes: CODES }));
  const spy = request as never;

  async function toKey() {
    fireEvent.changeText(screen.getByTestId("two-factor-password"), "harbor-Velvet-73-quill");
    fireEvent.press(screen.getByTestId("two-factor-continue"));
    await screen.findByTestId("two-factor-key");
  }

  it("maps the server's TWO_FACTOR_SETUP_REQUIRED to its own error, which keeps what's waiting", async () => {
    answers["/jobs"] = [jsonResponse(403, { error: "TWO_FACTOR_SETUP_REQUIRED", message: "Turn on two-factor sign-in to keep going." })];
    const error = await apiRequest(API, "GET", "/jobs", { token: "t" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TwoFactorSetupRequiredError);
    expect(classify(error)).toBe("paused");
  });

  it("walks through it: the password, the key in the app on this phone, the first code, then the recovery codes", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" });
    const twoFactorSetUp = jest.fn(async () => {});
    renderWithSession(<SetUpTwoFactorScreen />, { ...signedIn, request: spy, twoFactorSetUp });
    expect(screen.getByText(/Riverstone Builders asks you to sign in with a code/)).toBeTruthy();
    await toKey();
    expect(request).toHaveBeenLastCalledWith("POST", "/users/me/two-factor/setup", expect.objectContaining({ body: { password: "harbor-Velvet-73-quill" } }));

    fireEvent.press(screen.getByTestId("two-factor-open-app"));
    expect(open).toHaveBeenCalledWith(SETUP.uri);
    fireEvent.press(screen.getByTestId("two-factor-copy-key"));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith("JBSWY3DPEHPK3PXP");
    expect(await screen.findByText("Key copied.")).toBeTruthy();

    fireEvent.changeText(screen.getByTestId("two-factor-code"), "123456");
    expect(await screen.findByText(CODES[9]!)).toBeTruthy();
    expect(request).toHaveBeenLastCalledWith("POST", "/users/me/two-factor/confirm", expect.objectContaining({ body: { code: "123456" } }));
    fireEvent.press(screen.getByTestId("two-factor-share-codes"));
    expect(share.mock.calls[0]![0]).toMatchObject({ message: expect.stringContaining(CODES[0]!) });

    // It opens only once they say the codes are saved.
    fireEvent.press(screen.getByTestId("two-factor-done"));
    expect(twoFactorSetUp).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("two-factor-saved"));
    fireEvent.press(screen.getByTestId("two-factor-done"));
    expect(twoFactorSetUp).toHaveBeenCalled();
  });

  it("says when no authenticator app opens", async () => {
    jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("No Activity found"));
    renderWithSession(<SetUpTwoFactorScreen />, { ...signedIn, request: spy });
    await toKey();
    fireEvent.press(screen.getByTestId("two-factor-open-app"));
    expect(await screen.findByText(/No authenticator app opened/)).toBeTruthy();
  });

  it("puts a refusal under its field, and starts again when the key has expired", async () => {
    renderWithSession(<SetUpTwoFactorScreen />, { ...signedIn, request: spy });
    request.mockRejectedValueOnce(new ApiError("That password isn't right.", 400, "WRONG_PASSWORD", { field: "password" }));
    fireEvent.changeText(screen.getByTestId("two-factor-password"), "nope");
    fireEvent.press(screen.getByTestId("two-factor-continue"));
    expect(await screen.findByText("That password isn't right.")).toBeTruthy();
    await toKey();
    request.mockRejectedValueOnce(new ApiError("This key has expired. Start again to get a new one.", 409, "SETUP_ENDED", {}));
    fireEvent.changeText(screen.getByTestId("two-factor-code"), "123456");
    expect(await screen.findByText(/This key has expired/)).toBeTruthy();
    expect(screen.getByTestId("two-factor-password")).toBeTruthy();
  });

  it("opens the app when it's on already", async () => {
    const twoFactorSetUp = jest.fn(async () => {});
    renderWithSession(<SetUpTwoFactorScreen />, { ...signedIn, request: spy, twoFactorSetUp });
    request.mockRejectedValueOnce(new ApiError("Enter the code from your authenticator app.", 400, "CODE_NEEDED", { field: "code" }));
    fireEvent.changeText(screen.getByTestId("two-factor-password"), "harbor-Velvet-73-quill");
    fireEvent.press(screen.getByTestId("two-factor-continue"));
    await waitFor(() => expect(twoFactorSetUp).toHaveBeenCalled());
  });

  it("keeps the photos waiting until it's done, then sends them", async () => {
    mockStore.set("spine.session", JSON.stringify(REQUIRED));
    answers["/org/members/me"] = [jsonResponse(200, REQUIRED.member)];
    answers["/two-factor/setup"] = [jsonResponse(200, SETUP)];
    answers["/two-factor/confirm"] = [jsonResponse(200, { recoveryCodes: CODES })];
    await outbox.claim(`${REQUIRED.server}|${REQUIRED.member.email}`);
    await queuePhotos();
    const run = jest.spyOn(syncEngine, "setTransport");
    renderApp();
    expect(await screen.findByText("2 items waiting to send stay on this phone until you're done.")).toBeTruthy();
    expect(run.mock.calls.every(([transport]) => transport === null)).toBe(true);
    expect(outbox.snapshot()).toHaveLength(1);
    await toKey();
    fireEvent.changeText(screen.getByTestId("two-factor-code"), "123456");
    await screen.findByText(CODES[0]!);
    fireEvent.press(screen.getByTestId("two-factor-saved"));
    fireEvent.press(screen.getByTestId("two-factor-done"));
    expect(await screen.findByText("In as Marcus Webb")).toBeTruthy();
    await waitFor(() => expect(run).toHaveBeenLastCalledWith(expect.any(Function)));
    expect(JSON.parse(mockStore.get("spine.session")!).member.mustSetUpTwoFactor).toBe(false);
  });

  it.each([
    ["here", () => <SetUpTwoFactorScreen />, "two-factor-sign-out"],
    ["while choosing a password", () => <ChoosePasswordScreen />, "choose-password-sign-out"],
  ])("warns before signing out %s deletes what's waiting", async (_where, page, button) => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const signOut = jest.fn(async () => {});
    await queuePhotos();
    renderWithSession(page(), { ...signedIn, signOut });
    await act(async () => {});
    fireEvent.press(screen.getByTestId(button));
    expect(signOut).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2]!;
    expect(buttons.map(({ text }) => text)).toEqual(["Cancel", "Sign out"]);
    buttons[1]!.onPress!();
    expect(signOut).toHaveBeenCalled();
  });
});
