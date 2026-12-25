import type { Page } from "@playwright/test";

export interface CutRing {
  /** The control, as "button: Add lead". */
  control: string;
  /** Pixels of the ring that can't be seen, by side. */
  cut: Partial<Record<"top" | "right" | "bottom" | "left", number>>;
  /** The box that cuts it: its tag and classes. */
  by: string;
}

/**
 * Focuses every control in `scope` (the last match) and returns those whose focus ring is cut off by a
 * box that clips or scrolls. Each control is scrolled to the middle first, so what's left can't be
 * scrolled into view. A ring drawn inside its control can't be cut.
 */
export async function cutFocusRings(page: Page, scope = "body"): Promise<{ checked: number; cut: CutRing[] }> {
  // A key press first, so the browser draws focus as it does for a keyboard.
  await page.keyboard.press("Shift");
  return page.evaluate((selector) => {
    // The DOM isn't in this package's types; the page's own objects, loosely typed.
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const g = globalThis as any;
    const doc = g.document;
    const cutRings: any[] = [];
    let checked = 0;
    const root = (Array.from(doc.querySelectorAll(selector)) as any[]).pop();
    if (!root) return { checked, cut: cutRings };

    /** How far a ring reaches outside its element: a solid box shadow with no offset or blur, or an outline. */
    const ringWidth = (el: any): number => {
      const style = g.getComputedStyle(el);
      let width = 0;
      for (const shadow of String(style.boxShadow).split(/,(?![^(]*\))/)) {
        if (/inset/.test(shadow) || /, 0\)|\/ 0\)/.test(shadow)) continue;
        const [x, y, blur, spread] = (shadow.replace(/\([^)]*\)/g, "").match(/-?[\d.]+px/g) ?? []).map(parseFloat);
        if (x === 0 && y === 0 && blur === 0) width = Math.max(width, spread ?? 0);
      }
      return style.outlineStyle === "none" ? width : Math.max(width, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
    };

    for (const el of (Array.from(root.querySelectorAll('a[href], button, input, select, textarea, [tabindex], [role="tab"]')) as any[]).slice(0, 200)) {
      if (el.disabled || el.tabIndex < 0 || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 3 || box.height < 3) continue;
      el.focus({ focusVisible: true });
      if (doc.activeElement !== el) continue;
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      // That also scrolls a box that only hides its overflow (a shortened title), which a person can't scroll back.
      for (let up = el.parentElement; up; up = up.parentElement) {
        const { overflowX, overflowY } = g.getComputedStyle(up);
        if (overflowX === "hidden") up.scrollLeft = 0;
        if (overflowY === "hidden") up.scrollTop = 0;
      }
      checked++;

      // The ring may be on a box around the control (a field with a prefix).
      let ringed = el;
      let ring = ringWidth(el);
      for (let up = el.parentElement, i = 0; !ring && up && i < 3; up = up.parentElement, i++) {
        ring = ringWidth(up);
        if (ring) ringed = up;
      }
      if (!ring) continue;

      const r = ringed.getBoundingClientRect();
      const cut: any = {};
      let by = "";
      let fitsAcross = true;
      let fitsDown = true;
      let position = g.getComputedStyle(ringed).position;
      for (let box = ringed.parentElement; box && box !== doc.documentElement; box = box.parentElement) {
        const style = g.getComputedStyle(box);
        // Only the box something is placed in clips it.
        if (position === "fixed" && style.transform === "none") continue;
        if (position === "absolute" && style.position === "static" && style.transform === "none") continue;
        position = style.position;
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const b = box.getBoundingClientRect();
        const left = b.left + box.clientLeft;
        const top = b.top + box.clientTop;
        // Something larger than the space inside a box can't be seen whole in it (a title shortened with "…", even by
        // a pixel), so its ring that way isn't checked from there out.
        const px = (value: string) => parseFloat(value) || 0;
        fitsAcross &&= r.width <= box.clientWidth - px(style.paddingLeft) - px(style.paddingRight) + 0.5;
        fitsDown &&= r.height <= box.clientHeight - px(style.paddingTop) - px(style.paddingBottom) + 0.5;
        const hidden: Record<string, number> = {
          top: top - (r.top - ring),
          right: r.right + ring - (left + box.clientWidth),
          bottom: r.bottom + ring - (top + box.clientHeight),
          left: left - (r.left - ring),
        };
        for (const [side, px] of Object.entries(hidden)) {
          // More than a ring hidden is the control itself, not its ring.
          if (!(side === "left" || side === "right" ? fitsAcross : fitsDown)) continue;
          if (px < 0.75 || px > ring + 0.5 || cut[side] >= px) continue;
          cut[side] = Math.round(px * 10) / 10;
          by = `${box.tagName.toLowerCase()}.${String(box.className)}`.slice(0, 140);
        }
      }
      const name = String(el.getAttribute("aria-label") || el.textContent || el.id).trim().slice(0, 40);
      if (by) cutRings.push({ control: `${el.getAttribute("role") ?? el.tagName.toLowerCase()}: ${name}`, cut, by });
    }
    return { checked, cut: cutRings };
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, scope);
}
