import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../lib/api-client", async (original) => ({ ...(await original<typeof import("../lib/api-client")>()), apiClient: { get: state.get, post: state.post } }));
vi.mock("../lib/use-ai-status", async (original) => ({ ...(await original<typeof import("../lib/use-ai-status")>()), useAiStatus: () => null }));

import { ExpenseForm } from "../app/(app)/expenses/expense-form";
import { currencyOptions } from "../lib/currencies";
import { formatMoney, formatMoneyCompact, moneyAxisFormat, orgLocaleTag, setMoneyLocale } from "../lib/money";
import { OrgMoneyProvider, useOrgCurrency, useSetOrgMoney } from "../lib/org-money-context";

const CURRENCY = "/org/settings/currency";
let setting: () => Promise<unknown>;

beforeEach(() => {
  setting = () => Promise.reject(new Error("offline"));
  state.get.mockReset().mockImplementation((path: string) => (path === CURRENCY ? setting() : Promise.resolve([])));
  state.post.mockReset().mockResolvedValue({});
  setMoneyLocale("en-US");
});

function Shown() {
  const currency = useOrgCurrency();
  const setOrgMoney = useSetOrgMoney();
  return (
    <>
      <output>{currency || "unknown"}</output>
      <button onClick={() => setOrgMoney({ currency: "INR", locale: "en-IN" })}>Save</button>
    </>
  );
}
const shown = () => screen.getByRole("status").textContent;

describe("The business's currency", () => {
  it("is there from the first frame, without asking again", () => {
    render(<OrgMoneyProvider currency="INR" locale="en-IN"><Shown /></OrgMoneyProvider>);
    expect(shown()).toBe("INR");
    expect(orgLocaleTag()).toBe("en-IN");
    expect(state.get).not.toHaveBeenCalled();
  });

  it("reaches the pages already open when it's changed in Settings", () => {
    render(<OrgMoneyProvider currency="USD" locale="en-US"><Shown /></OrgMoneyProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(shown()).toBe("INR");
    expect(orgLocaleTag()).toBe("en-IN");
  });

  it("is asked for once more when the server couldn't read it, and is never guessed", async () => {
    setting = () => Promise.resolve({ value: { code: "INR", locale: "en-IN" } });
    const { unmount } = render(<OrgMoneyProvider currency="" locale="en-US"><Shown /></OrgMoneyProvider>);
    expect(shown()).toBe("unknown");
    await waitFor(() => expect(shown()).toBe("INR"));
    unmount();

    setting = () => Promise.reject(new Error("offline"));
    render(<OrgMoneyProvider currency="" locale="en-US"><Shown /></OrgMoneyProvider>);
    await act(async () => {});
    expect(shown()).toBe("unknown");
  });

  it("shows a plain number while it isn't known, never a dollar sign", () => {
    expect(formatMoney(125000n, "")).toBe("1,250.00");
    expect(formatMoneyCompact("125000", "")).toBe("1,250.00");
    expect(moneyAxisFormat("").format(40000)).toBe("40K");
    expect(moneyAxisFormat("INR").format(40000)).toBe("₹40K");
  });

  it("is always one of a picker's options", () => {
    const values = (chosen: string, org: string) => currencyOptions(chosen, org).map((o) => o.value);
    expect(values("USD", "JPY")).toEqual(expect.arrayContaining(["JPY", "USD", "INR"]));
    expect(values("INR", "INR").filter((v) => v === "INR")).toHaveLength(1);
    expect(values("", "")).not.toContain("");
  });

  it("is read in one place, so no page keeps its own copy or its own default", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const pages = files(join(__dirname, "../app/(app)")).concat(files(join(__dirname, "../components")));
    const own = pages.filter((file) => /org\/settings\/currency|useState(<[^>]*>)?\("USD"\)/.test(readFileSync(file, "utf8")));
    expect(own).toEqual([]);
  });
});

describe("New expense", () => {
  const form = (currency: string, open: boolean) => (
    <OrgMoneyProvider currency={currency} locale="en-IN">
      <ExpenseForm open={open} onOpenChange={() => {}} onSaved={() => {}} />
    </OrgMoneyProvider>
  );
  const picker = () => screen.getByRole("combobox", { name: "Currency" });

  it("starts in the business's currency when it's opened after the page has loaded, and each time after", async () => {
    const { rerender } = render(form("INR", false));
    rerender(form("INR", true));
    await waitFor(() => expect(picker().textContent).toContain("INR"));
    rerender(form("INR", false));
    rerender(form("INR", true));
    await waitFor(() => expect(picker().textContent).toContain("INR"));
  });

  it("asks for a currency when the business's couldn't be read, instead of saving in dollars", async () => {
    render(form("", true));
    await act(async () => {});
    expect(picker().textContent).not.toContain("USD");
    fireEvent.click(screen.getByRole("button", { name: "Submit expense" }));
    expect(await screen.findByText(/^Choose a currency/)).toBeTruthy();
    expect(state.post).not.toHaveBeenCalled();
  });
});
