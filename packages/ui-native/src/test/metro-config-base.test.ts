// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS config file, as Metro loads it
const { withSpineWorkspace } = require("../../metro-config-base") as {
  withSpineWorkspace: (config: { resolver: { blockList?: RegExp | RegExp[] } }, projectRoot: string) => {
    watchFolders: string[];
    resolver: { blockList: RegExp[]; nodeModulesPaths: string[] };
  };
};

const root = "/work/spine (1)";
const existing = /already-blocked$/;
const config = withSpineWorkspace({ resolver: { blockList: existing } }, `${root}/apps/mobile`);
const blocked = (file: string) => config.resolver.blockList.some((pattern) => pattern.test(`${root}/${file}`));

describe("the shared Metro config", () => {
  it.each([
    "apps/e2e/test-results/.playwright-artifacts-0/traces/a.trace",
    "apps/api/.data/files/ab/abcd",
    "apps/web/.next/server/app/page.js",
    "apps/mobile-two/app/index.tsx",
    "docs/progress.md",
    "backups/spine.tar",
    ".turbo/cache/a.log",
    "packages/shared/.turbo/turbo-build.log",
    "apps/mobile/.turbo/turbo-lint.log",
  ])("doesn't watch %s, so a change there can't refresh the app", (file) => {
    expect(blocked(file)).toBe(true);
  });

  it.each([
    "apps/mobile/app/_layout.tsx",
    "apps/mobile/node_modules/expo-router/entry.js",
    "packages/shared/dist/index.js",
    "packages/ui-native/src/index.ts",
    "packages/config/tokens.json",
    "node_modules/.pnpm/a@1/node_modules/a/docs/index.js",
    "node_modules/.pnpm/a@1/node_modules/a/apps/other/index.js",
  ])("still bundles %s", (file) => {
    expect(blocked(file)).toBe(false);
  });

  it("keeps the block list Expo sets, and watches the whole workspace otherwise", () => {
    expect(config.resolver.blockList).toContain(existing);
    expect(config.watchFolders).toEqual([root]);
    expect(config.resolver.nodeModulesPaths).toEqual([`${root}/apps/mobile/node_modules`, `${root}/node_modules`]);
  });
});
