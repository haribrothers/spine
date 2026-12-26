import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { expectNoA11yViolations } from "../test/a11y";
import { ScrollX } from "./scroll-x";

describe("ScrollX a11y", () => {
  it("has no violations", async () => {
    const { container } = render(
      <ScrollX label="Lines, scrolls sideways">
        <table>
          <tbody>
            <tr>
              <td>Window installation</td>
            </tr>
          </tbody>
        </table>
      </ScrollX>,
    );
    await expectNoA11yViolations(container);
  });

  it("US-OPS-62: adds no tab stop when everything fits", () => {
    render(
      <ScrollX label="Lines, scrolls sideways" data-testid="box">
        <p>Short</p>
      </ScrollX>,
    );
    const box = screen.getByTestId("box");
    expect(box.getAttribute("tabindex")).toBeNull();
    expect(box.getAttribute("role")).toBeNull();
    expect(box.className).toContain("overflow-x-auto");
  });

  it("US-OPS-65: says there's more to the right until it's scrolled to the end", () => {
    render(
      <ScrollX label="Lines, scrolls sideways" data-testid="box">
        <p>Wide</p>
      </ScrollX>,
    );
    const box = screen.getByTestId("box");
    Object.defineProperties(box, { scrollWidth: { value: 900 }, clientWidth: { value: 600 }, scrollLeft: { value: 0, writable: true } });
    fireEvent.scroll(box);
    expect(box.hasAttribute("data-more-end")).toBe(true);
    box.scrollLeft = 300;
    fireEvent.scroll(box);
    expect(box.hasAttribute("data-more-end")).toBe(false);
  });
});
