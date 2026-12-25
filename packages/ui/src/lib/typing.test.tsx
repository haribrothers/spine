import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Calendar, type CalendarEvent } from "../components/calendar";
import { Combobox } from "../components/combobox";
import { Input } from "../components/input";
import { MoneyInput } from "../components/money-input";
import { NumberInput } from "../components/number-input";

/** Typed key by key: filling a field in one go hides every fault these tests are for. */
const field = () => screen.getByLabelText<HTMLInputElement>("field");

function Money({ start = 0n, currency = "INR", max }: { start?: bigint; currency?: string; max?: bigint }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <MoneyInput aria-label="field" value={value} currency={currency} onValueChange={(v) => setValue(max !== undefined && v > max ? max : v)} />
      <output>{String(value)}</output>
      <button onClick={() => setValue(99900n)}>prefill</button>
    </>
  );
}

function Quantity({ start = 1, clampTo, ...props }: { start?: number; clampTo?: number; decimals?: number; emptyValue?: number; min?: number; max?: number }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <NumberInput aria-label="field" value={value} onValueChange={(v) => setValue(clampTo === undefined ? v : Math.max(clampTo, v))} {...props} />
      <output>{String(value)}</output>
    </>
  );
}

const stored = () => screen.getByRole("status").textContent;

async function retype(keys: string) {
  const user = userEvent.setup();
  await user.click(field());
  field().select();
  await user.keyboard(keys);
  const typed = field().value;
  await user.tab();
  return { typed, left: field().value, stored: stored() };
}

describe("MoneyInput, typed key by key", () => {
  it.each([
    ["1250", "INR", "1250", "1250.00", "125000"],
    ["12.50", "INR", "12.50", "12.50", "1250"],
    ["1,250.5", "INR", "1,250.5", "1250.50", "125050"],
    ["12,50", "EUR", "12,50", "12.50", "1250"],
    [".5", "INR", ".5", "0.50", "50"],
    ["1250", "JPY", "1250", "1250", "1250"],
    ["1250.00", "JPY", "1250.00", "1250", "1250"],
    ["1.255", "KWD", "1.255", "1.255", "1255"],
  ])("%s in %s", async (keys, currency, typed, left, amount) => {
    render(<Money currency={currency} start={5000n} />);
    expect(await retype(keys)).toEqual({ typed, left, stored: amount });
  });

  it("takes an amount typed straight into a zero, wherever it's clicked", async () => {
    render(<Money />);
    const user = userEvent.setup();
    expect(field().value).toBe("0.00");
    await user.click(field());
    await user.keyboard("75");
    expect([field().value, stored()]).toEqual(["75", "7500"]);
  });

  it("can be cleared", async () => {
    render(<Money start={50000n} />);
    expect(await retype("{Backspace}")).toEqual({ typed: "", left: "0.00", stored: "0" });
  });

  it("refuses letters, a minus sign and a third decimal, and leaves the cursor in place", async () => {
    render(<Money start={125000n} />);
    const user = userEvent.setup();
    await user.click(field());
    field().setSelectionRange(2, 2);
    await user.keyboard("x-");
    expect([field().value, field().selectionStart]).toEqual(["1250.00", 2]);
    await user.keyboard("9");
    expect([field().value, field().selectionStart, stored()]).toEqual(["12950.00", 3, "1295000"]);
    field().setSelectionRange(8, 8);
    await user.keyboard("1");
    expect([field().value, stored()]).toEqual(["12950.00", "1295000"]);
  });

  it("takes a pasted amount with its symbol and commas, and ignores a negative one", async () => {
    render(<Money />);
    const user = userEvent.setup();
    await user.click(field());
    await user.paste("₹1,250.00");
    expect([field().value, stored()]).toEqual(["1,250.00", "125000"]);
    field().select();
    await user.paste("-500");
    expect([field().value, stored()]).toEqual(["1,250.00", "125000"]);
  });

  it("shows a capped or prefilled amount at once", async () => {
    render(<Money max={50000n} />);
    const user = userEvent.setup();
    await user.click(field());
    await user.keyboard("999");
    expect([field().value, stored()]).toEqual(["500.00", "50000"]);
    await user.click(screen.getByRole("button", { name: "prefill" }));
    expect(field().value).toBe("999.00");
  });
});

describe("NumberInput, typed key by key", () => {
  it.each(["1.05", "2.05", "10.005", "0.5", "2.25"])("%s", async (keys) => {
    render(<Quantity />);
    expect(await retype(keys)).toEqual({ typed: keys, left: keys, stored: keys });
  });

  it("can be emptied and typed again", async () => {
    render(<Quantity decimals={0} min={1} emptyValue={1} clampTo={1} start={4} />);
    expect(await retype("{Backspace}6")).toEqual({ typed: "6", left: "6", stored: "6" });
    expect(await retype("{Backspace}")).toEqual({ typed: "", left: "1", stored: "1" });
  });

  it("takes whole numbers only when asked", async () => {
    render(<Quantity decimals={0} />);
    expect(await retype("1.5")).toEqual({ typed: "1.", left: "1", stored: "1" });
  });

  it("steps by one with the arrow keys, within its range", async () => {
    render(<Quantity start={1.5} max={3} />);
    expect((await retype("{ArrowUp}")).stored).toBe("2.5");
    expect((await retype("{ArrowUp}{ArrowUp}")).stored).toBe("3");
    expect((await retype("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}")).stored).toBe("0");
  });
});

describe("Input", () => {
  function Prefix({ transform }: { transform: (s: string) => string }) {
    const [value, setValue] = useState("INV-1");
    return <Input aria-label="field" value={value} transform={transform} onChange={(e) => setValue(e.target.value)} />;
  }

  it("keeps the cursor in place while it rewrites the text", async () => {
    render(<Prefix transform={(s) => s.toUpperCase()} />);
    const user = userEvent.setup();
    await user.click(field());
    field().setSelectionRange(0, 0);
    await user.keyboard("ab");
    expect([field().value, field().selectionStart]).toEqual(["ABINV-1", 2]);
  });

  it("keeps the cursor in place when it drops a character", async () => {
    render(<Prefix transform={(s) => s.replace(/[^A-Z0-9-]/g, "")} />);
    const user = userEvent.setup();
    await user.click(field());
    field().setSelectionRange(1, 1);
    await user.keyboard("x9");
    expect([field().value, field().selectionStart]).toEqual(["I9NV-1", 2]);
  });

  it("leaves a native number field when the page is scrolled over it", async () => {
    render(<Input aria-label="field" type="number" defaultValue={1} />);
    field().focus();
    fireEvent.wheel(field(), { deltaY: 100 });
    expect(document.activeElement).not.toBe(field());
  });
});

describe("Combobox", () => {
  // jsdom doesn't scroll; the list keeps its highlighted option in view.
  beforeAll(() => {
    Element.prototype.scrollIntoView ??= () => {};
  });

  it("lets the keyboard pick the second of two options with the same name", async () => {
    const onValueChange = vi.fn();
    render(<Combobox aria-label="field" value="" onValueChange={onValueChange} options={[{ value: "a", label: "Ravi Kumar" }, { value: "b", label: "Ravi Kumar" }, { value: "c", label: "Zed" }]} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox"));
    await user.keyboard("ravi");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onValueChange).toHaveBeenCalledWith("b");
  });
});

describe("Meeting editor", () => {
  const open = (onEventCreate: (e: CalendarEvent) => void) =>
    render(
      <Calendar
        events={[]}
        view="month"
        onViewChange={() => {}}
        date={new Date(2026, 11, 28)}
        onDateChange={() => {}}
        createRequest={{ start: new Date(2026, 11, 28, 10), end: new Date(2026, 11, 28, 11) }}
        onEventCreate={onEventCreate}
      />,
    );

  it("keeps the start as typed on the way to a whole year", () => {
    const created = vi.fn();
    open(created);
    const start = screen.getByLabelText<HTMLInputElement>(/start/i);
    for (const year of ["0002", "0020", "0202", "2027"]) {
      fireEvent.change(start, { target: { value: `${year}-12-28T10:00` } });
      expect(start.value).toBe(`${year}-12-28T10:00`);
    }
  });

  it("isn't saved without a start", async () => {
    const created = vi.fn();
    open(created);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/title/i), "Site visit");
    const start = screen.getByLabelText<HTMLInputElement>(/start/i);
    fireEvent.change(start, { target: { value: "" } });
    expect(start.value).toBe("");
    expect(start.validity.valueMissing).toBe(true);
    await user.keyboard("{Enter}");
    expect(created).not.toHaveBeenCalled();
  });
});
