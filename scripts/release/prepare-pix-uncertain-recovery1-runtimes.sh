#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 1 ]] || { echo "usage: $0 OUTPUT_DIRECTORY" >&2; exit 64; }
repo_root="$(git rev-parse --show-toplevel)"
output_dir="$1"
commit="$(git -C "$repo_root" rev-parse HEAD^{commit})"
tree="$(git -C "$repo_root" rev-parse HEAD^{tree})"
[[ "$(node --version)" == v22.16.0 ]] || { echo 'Node v22.16.0 required' >&2; exit 1; }
[[ "$(pnpm --version)" == 12.10.0 ]] || { echo 'pnpm 12.10.0 required' >&2; exit 1; }
[[ -z "$(git -C "$repo_root" status --short)" ]] || { echo 'worktree must be clean' >&2; exit 1; }
[[ ! -e "$output_dir" ]] || { echo "output exists: $output_dir" >&2; exit 1; }
stage_parent="${PIX_RELEASE_STAGE_PARENT:-/dev/shm}"
stage_root="$(mktemp -d -p "$stage_parent" pix-release.XXXXXX)"
trap 'find "$stage_root" -depth -delete 2>/dev/null || true' EXIT
mkdir -p "$output_dir"

PRISMA_CLI_BINARY_TARGETS=debian-openssl-1.1.x,debian-openssl-3.0.x pnpm --dir "$repo_root" --filter @crm-novo/api exec prisma -v >/dev/null
pnpm --dir "$repo_root" --filter @crm-novo/api prisma:generate
pnpm --dir "$repo_root" --filter @crm-novo/api build
pnpm --dir "$repo_root" --filter @crm-novo/api deploy --legacy "$stage_root/base"
(cd "$stage_root/base"; PRISMA_CLI_BINARY_TARGETS=debian-openssl-1.1.x,debian-openssl-3.0.x ./node_modules/.bin/prisma generate --schema=prisma/schema.prisma)

for file in dist/src/main-referral-candidate.js dist/src/main-referral-contingency.js dist/src/operations/inspect-pix-schema71.js dist/src/operations/inspect-auth-schema68.js dist/src/operations/inspect-referral-schema67.js dist/src/operations/recover-admin-access.js dist/src/operations/replay-referral-contingency-events.js prisma/schema.prisma; do test -f "$stage_root/base/$file"; done
[[ "$(find "$stage_root/base/prisma/migrations" -mindepth 1 -maxdepth 1 -type d | wc -l)" -eq 71 ]]

mkdir -p "$stage_root/base/prisma-engines"
for target in debian-openssl-1.1.x debian-openssl-3.0.x; do
  q="$(find "$stage_root/base/node_modules" -type f -name "libquery_engine-${target}.so.node" -print -quit)"
  s="$(find "$stage_root/base/node_modules" -type f -name "schema-engine-${target}" -print -quit)"
  test -n "$q"; test -n "$s"; cp "$q" "$stage_root/base/prisma-engines/"; cp "$s" "$stage_root/base/prisma-engines/"
done
cp "$repo_root/docs/project/PIX-UNCERTAIN-RECOVERY1-RUNBOOK.md" "$stage_root/base/"

profile() {
  local name="$1" entry="$2" referral="$3" target="$stage_root/$1"
  cp -a "$stage_root/base" "$target"
  printf '%s\n' "PIX_UNCERTAIN_RECOVERY1_RUNTIME_PROFILE=$name" "GIT_COMMIT=$commit" "GIT_TREE=$tree" "ENTRYPOINT=$entry" 'NODE_VERSION=22.16.0' 'PNPM_VERSION=12.10.0' 'SCHEMA_COMPATIBILITY=71' 'AUTH_SESSION_MODE=REVOCABLE_SCHEMA68' "REFERRAL_RUNTIME_MODE=$referral" 'PIX_UNCERTAIN_RECOVERY_WORKER_REQUIRED_INITIAL_VALUE=false' 'LEGACY_RUNTIME_ALLOWED=false' 'OPERATIONAL_CLIS=COMPILED_NODE_NO_PACKAGE_MANAGER' > "$target/RELEASE-IDENTITY"
  printf '%s\n' '#!/usr/bin/env bash' 'set -euo pipefail' 'runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"' '[[ "$(node --version)" == "v22.16.0" ]] || { echo "Node v22.16.0 required" >&2; exit 1; }' '[[ "${PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED:-}" == "false" ]] || { echo "PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false required for initial release" >&2; exit 1; }' 'export PRISMA_QUERY_ENGINE_LIBRARY="$runtime_dir/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"' 'export PRISMA_SCHEMA_ENGINE_BINARY="$runtime_dir/prisma-engines/schema-engine-debian-openssl-1.1.x"' "exec node \"\$runtime_dir/$entry\"" > "$target/START.sh"
  find "$target" -type f -not -path '*/node_modules/.bin/*' -exec chmod u=rw,go=r {} +
  find "$target" -type d -exec chmod u=rwx,go=rx {} +
  find "$target/node_modules/.bin" \( -type l -o -type f \) -exec chmod u=rwx,go=rx {} + 2>/dev/null || true
  chmod 0755 "$target"/prisma-engines/schema-engine-* "$target/START.sh"
  chmod 0644 "$target"/prisma-engines/libquery_engine-*.so.node
  (cd "$target"; find . -type f ! -name RELEASE-CONTENTS-SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > RELEASE-CONTENTS-SHA256SUMS)
  tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -C "$stage_root" -czf "$output_dir/PIX-UNCERTAIN-RECOVERY1-${name}-${commit:0:12}.tar.gz" "$name"
}

profile candidate dist/src/main-referral-candidate.js NORMAL
profile contingency dist/src/main-referral-contingency.js CONTINGENCY
git -C "$repo_root" archive --format=tar.gz --output="$output_dir/PIX-UNCERTAIN-RECOVERY1-SOURCE-${commit:0:12}.tar.gz" HEAD
git -C "$repo_root" bundle create "$output_dir/PIX-UNCERTAIN-RECOVERY1-${commit:0:12}.bundle" HEAD
cp "$repo_root/docs/project/PIX-UNCERTAIN-RECOVERY1-RUNBOOK.md" "$output_dir/"
(cd "$output_dir"; sha256sum ./*.tar.gz ./*.bundle PIX-UNCERTAIN-RECOVERY1-RUNBOOK.md > SHA256SUMS; sha256sum --check --strict SHA256SUMS)
chmod 0755 "$output_dir"; chmod 0644 "$output_dir"/*
printf 'commit=%s\ntree=%s\noutput=%s\n' "$commit" "$tree" "$output_dir"
cat "$output_dir/SHA256SUMS"
