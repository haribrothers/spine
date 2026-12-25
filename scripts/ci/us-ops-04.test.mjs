// US-OPS-04, US-OPS-50 — restore-verify and upgrade-verify check the images
// built from the commit, never the published ones (built-images.sh).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./built-images.sh", import.meta.url));
const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** Runs shell steps with built-images.sh loaded and a stand-in docker: `built` and `running` map api, web and proxy to image ids. */
function run(steps, { built, running = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "built-images-"));
  dirs.push(dir);
  const cases = (ids) => Object.entries(ids).map(([name, id]) => `*${name}*) echo ${id};;`).join(" ");
  writeFileSync(
    join(dir, "docker"),
    `#!/bin/sh
case "$1 $2" in
  "image inspect") case "$5" in ${cases(built)} *) exit 1;; esac;;
  "compose ps") echo "container-$4";;
  "inspect -f") case "$4" in ${cases(running)} esac;;
esac
`,
  );
  chmodSync(join(dir, "docker"), 0o755);
  const result = spawnSync("sh", ["-euc", `version=9.9.9; fail() { echo "$*" >&2; exit 1; }; . "${script}"; ${steps}`], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
  });
  return { ...result, dir };
}

describe("US-OPS-04 · the self-hosting checks run on the built images", () => {
  const built = { api: "sha256:a", web: "sha256:w", proxy: "sha256:p" };

  it("passes when every Spine container runs a built image", () => {
    const result = run("remember_built_images; check_built_images", { built, running: { api: "sha256:a", web: "sha256:w", caddy: "sha256:p" } });
    assert.equal(result.status, 0, result.stderr);
  });

  it("fails, naming the service, when a published image took a built one's place", () => {
    const result = run("remember_built_images; check_built_images", { built, running: { api: "sha256:a", web: "sha256:published", caddy: "sha256:p" } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^web runs sha256:published, not the image built from this commit \(sha256:w\)/);
  });

  it("fails before installing when an image wasn't built", () => {
    const result = run("remember_built_images", { built: { api: "sha256:a", proxy: "sha256:p" } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /build ghcr\.io\/haribrothers\/spine-web:9\.9\.9 first/);
  });

  it("tells Compose never to pull the three Spine images", () => {
    const { dir, status } = run("never_pull_built_images", { built });
    assert.equal(status, 0);
    const override = readFileSync(join(dir, "docker-compose.override.yml"), "utf8");
    for (const service of ["api", "web", "caddy"]) assert.match(override, new RegExp(`^  ${service}:\\n    pull_policy: never$`, "m"));
  });
});
