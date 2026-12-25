import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { expectNoA11yViolations } from "../test/a11y";
import { Label } from "./label";
import { NumberInput } from "./number-input";

describe("NumberInput a11y", () => {
  it("has no violations with an associated label, and announces its value and range", async () => {
    const { container } = render(
      <div>
        <Label htmlFor="line-discount">Discount %</Label>
        <NumberInput id="line-discount" value={12.5} max={100} onValueChange={() => {}} />
      </div>,
    );
    const field = screen.getByRole("spinbutton", { name: "Discount %" });
    expect(field.getAttribute("aria-valuenow")).toBe("12.5");
    expect(field.getAttribute("aria-valuemax")).toBe("100");
    await expectNoA11yViolations(container);
  });

  it("has no violations in an error state", async () => {
    const { container } = render(
      <div>
        <Label htmlFor="line-quantity-error">Quantity</Label>
        <NumberInput id="line-quantity-error" value={0} onValueChange={() => {}} error aria-describedby="line-quantity-error-msg" />
        <p id="line-quantity-error-msg">Enter a quantity.</p>
      </div>,
    );
    await expectNoA11yViolations(container);
  });
});
