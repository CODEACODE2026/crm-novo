#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 OUTPUT_DIRECTORY" >&2
  exit 64
fi

repo_root="$(git rev-parse --show-toplevel)"
output_dir="$1"
commit="$(git -C "$repo_root" rev-parse HEAD^{commit})"
tree="$(git -C "$repo_root" rev-parse HEAD^{tree})"

if [[ -n "$(git -C "$repo_root" status --short)" ]]; then
  echo "worktree must be clean before packaging" >&2
  exit 1
fi

if [[ -e "$output_dir" ]]; then
  echo "output directory already exists: $output_dir" >&2
  exit 1
fi

stage_root="$(mktemp -d)"
cleanup() {
  rm -rf -- "$stage_root"
}
trap cleanup EXIT

mkdir -p "$output_dir"

PRISMA_CLI_BINARY_TARGETS=debian-openssl-1.1.x,debian-openssl-3.0.x \
  pnpm --dir "$repo_root" --filter @crm-novo/api exec prisma -v >/dev/null
pnpm --dir "$repo_root" --filter @crm-novo/api prisma:generate
pnpm --dir "$repo_root" --filter @crm-novo/api build
pnpm --dir "$repo_root" --filter @crm-novo/api deploy --legacy --offline \
  "$stage_root/base"

(
  cd "$stage_root/base"
  PRISMA_CLI_BINARY_TARGETS=debian-openssl-1.1.x,debian-openssl-3.0.x \
    ./node_modules/.bin/prisma generate --schema=prisma/schema.prisma
)

test -f "$stage_root/base/dist/src/main-referral-candidate.js"
test -f "$stage_root/base/dist/src/main-referral-contingency.js"
test -f "$stage_root/base/dist/src/operations/inspect-referral-schema67.js"
test -f "$stage_root/base/dist/src/operations/replay-referral-contingency-events.js"
test -f "$stage_root/base/dist/src/operations/referral-rollback-preflight.js"
test -f "$stage_root/base/dist/src/operations/reconcile-historical-referrals.js"
test -f "$stage_root/base/prisma/schema.prisma"
test -d "$stage_root/base/prisma/migrations"
test -x "$stage_root/base/node_modules/.bin/prisma"
find "$stage_root/base/node_modules" -type f -name 'libquery_engine-debian-openssl-1.1.x.so.node' \
  -print -quit | grep -q .
find "$stage_root/base/node_modules" -type f -name 'schema-engine-debian-openssl-1.1.x' \
  -print -quit | grep -q .

mkdir -p "$stage_root/base/prisma-engines"
for target in debian-openssl-1.1.x debian-openssl-3.0.x; do
  query_source="$(find "$stage_root/base/node_modules" -type f \
    -name "libquery_engine-${target}.so.node" -print -quit)"
  schema_source="$(find "$stage_root/base/node_modules" -type f \
    -name "schema-engine-${target}" -print -quit)"
  test -n "$query_source"
  test -n "$schema_source"
  cp "$query_source" "$stage_root/base/prisma-engines/libquery_engine-${target}.so.node"
  cp "$schema_source" "$stage_root/base/prisma-engines/schema-engine-${target}"
done

create_profile() {
  local profile="$1"
  local entrypoint="$2"
  local target="$stage_root/$profile"

  cp -a "$stage_root/base" "$target"
  printf '%s\n' \
    "REFERRAL_MANAGEMENT1_RUNTIME_PROFILE=$profile" \
    "GIT_COMMIT=$commit" \
    "GIT_TREE=$tree" \
    "ENTRYPOINT=$entrypoint" \
    "SCHEMA_COMPATIBILITY=67" \
    "LEGACY_61977F9_ALLOWED=false" \
    "OPERATIONAL_CLIS=COMPILED_NODE_NO_PACKAGE_MANAGER" \
    > "$target/RELEASE-IDENTITY"
  printf '%s\n' \
    '#!/usr/bin/env bash' \
    'set -euo pipefail' \
    'runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"' \
    'export PRISMA_QUERY_ENGINE_LIBRARY="$runtime_dir/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"' \
    'export PRISMA_SCHEMA_ENGINE_BINARY="$runtime_dir/prisma-engines/schema-engine-debian-openssl-1.1.x"' \
    "exec node \"\$runtime_dir/$entrypoint\"" \
    > "$target/START.sh"
  find "$target" -type f -not -path '*/node_modules/.bin/*' -exec chmod u=rw,go=r {} +
  find "$target" -type d -exec chmod u=rwx,go=rx {} +
  find "$target/node_modules/.bin" -type l -o -type f -exec chmod u=rwx,go=rx {} + 2>/dev/null || true
  chmod 0644 "$target"/prisma-engines/libquery_engine-*.so.node
  chmod 0755 "$target"/prisma-engines/schema-engine-*
  chmod 0755 "$target/START.sh"

  (
    cd "$target"
    find . -type f ! -name 'RELEASE-CONTENTS-SHA256SUMS' -print0 \
      | sort -z \
      | xargs -0 sha256sum \
      > RELEASE-CONTENTS-SHA256SUMS
  )

  tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner \
    -C "$stage_root" -czf "$output_dir/REFERRAL-MANAGEMENT1-${profile}-${commit:0:12}.tar.gz" \
    "$profile"
}

create_profile candidate dist/src/main-referral-candidate.js
create_profile contingency dist/src/main-referral-contingency.js

git -C "$repo_root" archive --format=tar.gz \
  --output="$output_dir/REFERRAL-MANAGEMENT1-SOURCE-${commit:0:12}.tar.gz" HEAD

(
  cd "$output_dir"
  sha256sum ./*.tar.gz > SHA256SUMS
)

chmod 0755 "$output_dir"
chmod 0644 "$output_dir"/*

echo "commit=$commit"
echo "tree=$tree"
echo "output=$output_dir"
sha256sum "$output_dir"/*.tar.gz
