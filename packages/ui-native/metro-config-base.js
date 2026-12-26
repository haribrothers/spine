const path = require("node:path");

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Shared Metro wiring for a native app in this monorepo:
 * `const config = withSpineWorkspace(getDefaultConfig(__dirname), __dirname);`
 *
 * Metro watches the workspace root, so changes to @spine/ui-native,
 * @spine/shared and @spine/config reach the app, and resolves node_modules
 * from both the app's own folder and the hoisted workspace root (pnpm's
 * layout), as Expo's monorepo setup describes.
 *
 * It must not watch everything there, though. Metro tells a running app to
 * refresh for any changed file it watches, even one that isn't in the bundle,
 * so `next dev`, the API's file store or an E2E run would keep the app
 * refreshing for no reason. The other apps, docs, backups and Turborepo's logs
 * are therefore on the block list; a native app imports from `packages/` only.
 */
function withSpineWorkspace(config, projectRoot) {
  const workspaceRoot = path.resolve(projectRoot, "../..");
  const app = escapeRegExp(path.basename(projectRoot));
  const root = escapeRegExp(workspaceRoot);
  // Anchored to the workspace root: `apps/` or `docs/` inside a dependency still resolves.
  const notThisApp = new RegExp(
    `^${root}[\\\\/](?:apps[\\\\/](?!${app}[\\\\/])[^\\\\/]+|docs|backups|(?:(?:apps|packages)[\\\\/][^\\\\/]+[\\\\/])?\\.turbo)[\\\\/].*$`,
  );

  config.watchFolders = [workspaceRoot];
  config.resolver.nodeModulesPaths = [path.resolve(projectRoot, "node_modules"), path.resolve(workspaceRoot, "node_modules")];
  config.resolver.blockList = [config.resolver.blockList ?? [], notThisApp].flat();
  return config;
}

module.exports = { withSpineWorkspace };
