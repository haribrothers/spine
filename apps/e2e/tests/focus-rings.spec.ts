import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { cutFocusRings, type CutRing } from "./focus-ring-helpers";
import { PANES, appRoutes, settle } from "./routes";

const DIALOG = '[role="dialog"], [role="alertdialog"]';
const MENU_ITEM = '[role="menuitem"]:not([data-disabled])';
/** Page buttons that open a form. */
const OPENS_A_FORM = /^\s*\+?\s*(New|Add|Record|Submit|Import|Edit|Transfer|Invite|Create|Convert|Send|Apply|Schedule|Complete|Adjust)\b/;
/** Menu items that act at once or leave the page, so have no dialog to check. */
const NO_DIALOG = /archive|restore|duplicate|copy|download|print|preview|^view|^open|sign out/i;
/** Pages looked at side by side, to keep this to about a minute. */
const TABS = 4;

type Look = (page: Page) => Promise<void>;

/**
 * Every control's focus ring can be seen whole (WCAG 2.4.7): no box that clips or scrolls cuts it off.
 * Looks at every page, the dialogs its buttons and first ⋯ menu open, and every Settings pane.
 */
for (const { name, viewport, dialogs } of [
  { name: "on a computer", viewport: { width: 1280, height: 800 }, dialogs: true },
  { name: "in a narrow window", viewport: { width: 390, height: 844 }, dialogs: false },
]) {
  test(`no focus ring is cut off ${name}`, async ({ page, seededOrg, context }) => {
    test.setTimeout(300_000);
    expect(seededOrg.ownerEmail).toBeTruthy();
    const found: (CutRing & { where: string })[] = [];
    const seen = { places: 0, dialogs: 0, controls: 0 };
    const check = async (tab: Page, where: string, scope?: string) => {
      const { checked, cut } = await cutFocusRings(tab, scope);
      seen.places++;
      if (scope) seen.dialogs++;
      seen.controls += checked;
      for (const ring of cut) found.push({ where, ...ring });
    };
    const checkDialog = async (tab: Page, where: string) => {
      await tab.waitForTimeout(400);
      if (await tab.locator(DIALOG).count()) await check(tab, where, DIALOG);
    };

    const looks: Look[] = [
      async (tab) => {
        await tab.goto("/dashboard");
        await settle(tab);
        await tab.keyboard.press("ControlOrMeta+k");
        await checkDialog(tab, "Search");
      },
    ];
    for (const pane of PANES)
      looks.push(async (tab) => {
        await tab.goto(`/dashboard?settings=${pane}`);
        await settle(tab);
        await checkDialog(tab, `Settings › ${pane}`);
      });
    for (const route of await appRoutes(page))
      looks.push(async (tab) => {
        await tab.goto(route);
        await settle(tab);
        const main = tab.getByRole("main");
        const buttons = [...new Set((await main.getByRole("button").filter({ hasText: OPENS_A_FORM }).allInnerTexts()).map((text) => text.trim()))];
        await check(tab, route);
        if (!dialogs) return;
        for (const text of buttons)
          looks.push(async (other) => {
            await other.goto(route);
            await settle(other);
            await other.getByRole("main").getByRole("button").filter({ hasText: text }).first().click();
            await checkDialog(other, `${route} › ${text}`);
          });
        const menu = main.locator('button[aria-haspopup="menu"]:visible').first();
        if (!(await menu.count())) return;
        await menu.click();
        const items = (await tab.locator(MENU_ITEM).allInnerTexts()).map((text) => text.trim()).filter((text) => text && !NO_DIALOG.test(text));
        for (const text of items)
          looks.push(async (other) => {
            await other.goto(route);
            await settle(other);
            await other.getByRole("main").locator('button[aria-haspopup="menu"]:visible').first().click();
            await other.locator(MENU_ITEM).filter({ hasText: text }).first().click();
            await checkDialog(other, `${route} › ⋯ › ${text}`);
          });
      });

    const tabs = [page, ...(await Promise.all(Array.from({ length: TABS - 1 }, () => context.newPage())))];
    let busy = 0;
    await Promise.all(
      tabs.map(async (tab) => {
        await tab.setViewportSize(viewport);
        tab.setDefaultTimeout(15_000);
        while (looks.length || busy) {
          const look = looks.shift();
          if (!look) {
            await tab.waitForTimeout(200);
            continue;
          }
          busy++;
          try {
            await look(tab);
          } finally {
            busy--;
          }
        }
      }),
    );

    // It really looked: every page, and with dialogs every Settings pane and the forms.
    expect(seen.places).toBeGreaterThan(80);
    expect(seen.dialogs).toBeGreaterThan(dialogs ? 50 : 20);
    expect(seen.controls).toBeGreaterThan(1000);
    expect(found.map((ring) => `${ring.where} — ${ring.control} ${JSON.stringify(ring.cut)} by ${ring.by}`)).toEqual([]);
  });
}
