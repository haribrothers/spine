# Sourced by restore-verify.sh and upgrade-verify.sh: they check the images
# built from this commit, but install.sh and upgrade.sh pull, and once a version
# is published a pull replaces the built images with the published ones, which
# have the same names. Needs `version` and the caller's `fail`.

spine_image() { printf 'ghcr.io/haribrothers/spine-%s:%s' "$1" "$version"; }
image_id() { docker image inspect -f '{{.Id}}' "$1" 2>/dev/null; }

# Remembers the built images. Call it before anything can pull.
remember_built_images() {
  built_api=$(image_id "$(spine_image api)") || fail "build $(spine_image api) first"
  built_web=$(image_id "$(spine_image web)") || fail "build $(spine_image web) first"
  built_caddy=$(image_id "$(spine_image proxy)") || fail "build $(spine_image proxy) first"
}

# In the install's folder: Compose never pulls Spine's own images. It reads this
# file along with docker-compose.yml; the release's files stay as published.
never_pull_built_images() {
  [ ! -e docker-compose.override.yml ] || fail "docker-compose.override.yml is already here"
  cat >docker-compose.override.yml <<'EOF'
services:
  api:
    pull_policy: never
  web:
    pull_policy: never
  caddy:
    pull_policy: never
EOF
}

# In the install's folder, with Spine running: every Spine container runs a built image.
check_built_images() {
  for service in api web caddy; do
    eval "built=\$built_$service"
    container=$(docker compose ps -q "$service")
    [ -n "$container" ] || fail "$service isn't running"
    running=$(docker inspect -f '{{.Image}}' "$container")
    [ "$running" = "$built" ] || fail "$service runs $running, not the image built from this commit ($built)"
  done
}
