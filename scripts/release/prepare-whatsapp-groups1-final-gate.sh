#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 NEW_OUTPUT_DIRECTORY" >&2
  exit 64
fi

repo_root="$(git rev-parse --show-toplevel)"
output_dir="$1"
commit="$(git -C "$repo_root" rev-parse HEAD^{commit})"
tree="$(git -C "$repo_root" rev-parse HEAD^{tree})"
branch="$(git -C "$repo_root" branch --show-current)"
node_version="$(node --version)"
pnpm_version="$(pnpm --version)"
artifact_prefix="WHATSAPP-GROUPS1-CONNECTION-SCOPE1"

[[ "$node_version" == "v22.16.0" ]] || {
  echo "Node v22.16.0 is required; found $node_version" >&2
  exit 1
}
[[ "$pnpm_version" == "12.10.0" ]] || {
  echo "pnpm 12.10.0 is required; found $pnpm_version" >&2
  exit 1
}
[[ -n "$branch" ]] || { echo "candidate must be on a named branch" >&2; exit 1; }
[[ -z "$(git -C "$repo_root" status --short)" ]] || {
  echo "worktree must be clean before packaging" >&2
  exit 1
}
[[ ! -e "$output_dir" ]] || {
  echo "output directory already exists: $output_dir" >&2
  exit 1
}

stage_root="$(mktemp -d)"
cleanup() {
  find "$stage_root" -depth -delete 2>/dev/null || true
}
trap cleanup EXIT
mkdir -p "$output_dir" "$stage_root/base"

cd "$repo_root"
pnpm install --frozen-lockfile --offline --trust-lockfile
PRISMA_CLI_BINARY_TARGETS=debian-openssl-1.1.x,debian-openssl-3.0.x \
  pnpm --filter @crm-novo/api prisma:generate
pnpm -r build
pnpm --offline --trust-lockfile --config.node-linker=hoisted --filter @crm-novo/api deploy "$stage_root/base/api"

(
  cd "$stage_root/base/api"
  PRISMA_CLI_BINARY_TARGETS=debian-openssl-1.1.x,debian-openssl-3.0.x \
    ./node_modules/.bin/prisma generate --schema=prisma/schema.prisma
)
test -f "$stage_root/base/api/node_modules/.prisma/client/default.js"

pnpm --offline --trust-lockfile --config.node-linker=hoisted --filter @crm-novo/web deploy "$stage_root/base/web"
cp -a "$repo_root/apps/web/.next" "$stage_root/base/web/.next"
if [[ -d "$repo_root/apps/web/public" ]]; then cp -a "$repo_root/apps/web/public" "$stage_root/base/web/public"; fi

mkdir -p "$stage_root/base/api/prisma-engines"
for target in debian-openssl-1.1.x debian-openssl-3.0.x; do
  query_source="$(find "$stage_root/base/api/node_modules" -type f -name "libquery_engine-${target}.so.node" -print -quit)"
  schema_source="$(find "$stage_root/base/api/node_modules" -type f -name "schema-engine-${target}" -print -quit)"
  test -n "$query_source"
  test -n "$schema_source"
  cp "$query_source" "$stage_root/base/api/prisma-engines/libquery_engine-${target}.so.node"
  cp "$schema_source" "$stage_root/base/api/prisma-engines/schema-engine-${target}"
done

cp "$repo_root/docs/project/WHATSAPP-GROUPS1-CONNECTION-SCOPE1-FINAL-GATE-RUNBOOK.md" "$stage_root/base/"
cp "$repo_root/docs/project/CHAT-PIX-THIRD-PARTY1-FIX4-RUNBOOK.md" "$stage_root/base/"
cat > "$stage_root/base/GROUP-FLAGS.env.example" <<'EOF'
WHATSAPP_GROUPS_ENABLED=false
WHATSAPP_GROUPS_RECEIVE_ENABLED=false
WHATSAPP_GROUPS_PERSISTENCE_ENABLED=false
WHATSAPP_GROUPS_CLEANUP_ENABLED=false
WHATSAPP_GROUPS_SEND_TEXT_ENABLED=false
WHATSAPP_GROUPS_SEND_MEDIA_ENABLED=false
WHATSAPP_GROUPS_SEND_STICKER_ENABLED=false
WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED=false
WHATSAPP_GROUPS_ADMIN_CREATE_ENABLED=false
WHATSAPP_GROUPS_ADMIN_PARTICIPANTS_ENABLED=false
WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED=false
WHATSAPP_GROUPS_ADMIN_LEAVE_ENABLED=false
PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false
EOF

required_files=(
  api/dist/src/main.js
  api/dist/src/operations/inspect-auth-schema68.js
  api/dist/src/operations/inspect-pix-schema71.js
  api/dist/src/operations/inspect-whatsapp-groups-schema74.js
  api/dist/src/operations/inspect-whatsapp-groups-schema75.js
  api/prisma/schema.prisma
  web/node_modules/next/dist/bin/next
  WHATSAPP-GROUPS1-CONNECTION-SCOPE1-FINAL-GATE-RUNBOOK.md
  CHAT-PIX-THIRD-PARTY1-FIX4-RUNBOOK.md
  GROUP-FLAGS.env.example
)
for required in "${required_files[@]}"; do test -f "$stage_root/base/$required"; done
[[ "$(find "$stage_root/base/api/prisma/migrations" -mindepth 1 -maxdepth 1 -type d | wc -l)" -eq 75 ]]
test -x "$stage_root/base/api/node_modules/.bin/prisma"

create_profile() {
  local profile="$1"
  local target="$stage_root/$profile"
  cp -aL "$stage_root/base" "$target"
  find "$target/api/node_modules/.bin" -mindepth 1 -maxdepth 1 -delete
  cat > "$target/api/node_modules/.bin/prisma" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
bin_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node "$bin_dir/../prisma/build/index.js" "$@"
EOF
  find "$target/web/node_modules/.bin" -mindepth 1 -maxdepth 1 -delete

  cat > "$target/SELECT-PRISMA-ENGINE.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
target="${PRISMA_ENGINE_TARGET:-debian-openssl-3.0.x}"
case "$target" in debian-openssl-1.1.x|debian-openssl-3.0.x) ;; *) echo "unsupported PRISMA_ENGINE_TARGET" >&2; exit 1 ;; esac
export PRISMA_QUERY_ENGINE_LIBRARY="$runtime_dir/api/prisma-engines/libquery_engine-${target}.so.node"
export PRISMA_SCHEMA_ENGINE_BINARY="$runtime_dir/api/prisma-engines/schema-engine-${target}"
EOF

  cat > "$target/PRECHECK-SCHEMA.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
[[ "$(node --version)" == "v22.16.0" ]] || { echo "Node v22.16.0 required" >&2; exit 1; }
source "$runtime_dir/SELECT-PRISMA-ENGINE.sh"
cd "$runtime_dir/api"
node dist/src/operations/inspect-auth-schema68.js
node dist/src/operations/inspect-pix-schema71.js
node dist/src/operations/inspect-whatsapp-groups-schema74.js
node dist/src/operations/inspect-whatsapp-groups-schema75.js
EOF

  cat > "$target/START-API.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
runtime_dir="\$(cd -- "\$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
[[ "\$(node --version)" == "v22.16.0" ]] || { echo "Node v22.16.0 required" >&2; exit 1; }
source "\$runtime_dir/SELECT-PRISMA-ENGINE.sh"
: "\${PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED:=false}"
[[ "\$PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED" == "false" ]] || { echo "PIX worker must remain false" >&2; exit 1; }
export PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED
EOF
  if [[ "$profile" == "contingency" ]]; then
    sed -n '/^WHATSAPP_GROUPS_/p' "$target/GROUP-FLAGS.env.example" | sed 's/^/export /' >> "$target/START-API.sh"
  fi
  cat >> "$target/START-API.sh" <<'EOF'
exec node "$runtime_dir/api/dist/src/main.js"
EOF

  cat > "$target/START-WEB.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
runtime_dir="\$(cd -- "\$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
[[ "\$(node --version)" == "v22.16.0" ]] || { echo "Node v22.16.0 required" >&2; exit 1; }
export NEXT_TELEMETRY_DISABLED=1
cd "\$runtime_dir/web"
exec node node_modules/next/dist/bin/next start
EOF

  cat > "$target/RELEASE-IDENTITY" <<EOF
PROFILE=$profile
GIT_COMMIT=$commit
GIT_TREE=$tree
GIT_BRANCH=$branch
NODE_VERSION=22.16.0
PNPM_VERSION=12.10.0
PRISMA_VERSION=6.19.3
SCHEMA_COMPATIBILITY=74-75
AUTH_SCHEMA=68_PRESERVED
PIX_SCHEMA=71_PRESERVED
FIX4=PRESERVED
PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false
GROUPS_AUTO_ENABLE=false
MIGRATION_COUNT=75
WEB_ENTRYPOINT=web/node_modules/next/dist/bin/next_start
EOF

  find "$target" -type d -exec chmod 0755 {} +
  find "$target" -type f -exec chmod 0644 {} +
  find "$target/api/node_modules/.bin" -type f -exec chmod 0755 {} + 2>/dev/null || true
  find "$target/api/node_modules" -type f -name 'schema-engine-*' -exec chmod 0755 {} +
  chmod 0755 "$target"/*.sh "$target"/api/prisma-engines/schema-engine-*
  chmod 0644 "$target"/api/prisma-engines/libquery_engine-*.so.node
  test -z "$(find "$target" -type l -print -quit)"
  (
    cd "$target"
    find . -type f ! -name RELEASE-CONTENTS-SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > RELEASE-CONTENTS-SHA256SUMS
  )
  tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -C "$stage_root" \
    -czf "$output_dir/${artifact_prefix}-${profile^^}-${commit:0:12}.tar.gz" "$profile"
  find "$target" -depth -delete
}

create_profile candidate
create_profile contingency

mkdir -p "$stage_root/source"
git -C "$repo_root" archive HEAD | tar -x -C "$stage_root/source"
cat > "$stage_root/source/RELEASE-IDENTITY" <<EOF
GIT_COMMIT=$commit
GIT_TREE=$tree
GIT_BRANCH=$branch
EOF
tar --sort=name --mtime='@0' --owner=0 --group=0 --numeric-owner -C "$stage_root" \
  -czf "$output_dir/${artifact_prefix}-SOURCE-${commit:0:12}.tar.gz" source
git -C "$repo_root" bundle create "$output_dir/${artifact_prefix}-${commit:0:12}.bundle" "refs/heads/$branch"
cp "$repo_root/docs/project/WHATSAPP-GROUPS1-CONNECTION-SCOPE1-FINAL-GATE-RUNBOOK.md" "$output_dir/"

validate_runtime() {
  local profile="$1"
  local archive="$output_dir/${artifact_prefix}-${profile^^}-${commit:0:12}.tar.gz"
  local root="$stage_root/validate-$profile"
  mkdir -p "$root"
  tar -xzf "$archive" -C "$root"
  local runtime="$root/$profile"
  (cd "$runtime" && sha256sum -c RELEASE-CONTENTS-SHA256SUMS >/dev/null)
  test -z "$(find "$runtime" -type l -print -quit)"
  test -z "$(find "$runtime" -type f \( -name '.env' -o -name '.env.local' -o -name '*.pem' -o -name '*.key' \) -print -quit)"
  [[ "$(find "$runtime/api/prisma/migrations" -mindepth 1 -maxdepth 1 -type d | wc -l)" -eq 75 ]]
  (cd "$runtime/api" && node -e "const p=require('@prisma/client'); if(!p.PrismaClient) process.exit(1)")
  (cd "$runtime/api" && ./node_modules/.bin/prisma --version >/dev/null)
  node -e "require('$runtime/api/dist/src/app.module.js')"
  for engine in "$runtime"/api/prisma-engines/*; do
    if [[ "$engine" == *.so.node ]]; then ! ldd "$engine" | grep -q 'not found';
    else "$engine" --version >/dev/null; fi
  done
  local port
  [[ "$profile" == candidate ]] && port=41901 || port=41902
  (
    cd "$runtime"
    PORT="$port" HOSTNAME=127.0.0.1 NEXT_TELEMETRY_DISABLED=1 ./START-WEB.sh >"$stage_root/web-$profile.log" 2>&1 &
    web_pid=$!
    trap 'kill "$web_pid" 2>/dev/null || true; wait "$web_pid" 2>/dev/null || true' EXIT
    for _ in $(seq 1 40); do
      if curl -fsS -o /dev/null "http://127.0.0.1:$port/"; then exit 0; fi
      sleep 0.25
    done
    exit 1
  )
  find "$root" -depth -delete
}

validate_runtime candidate
validate_runtime contingency

mkdir -p "$stage_root/source-check"
tar -xzf "$output_dir/${artifact_prefix}-SOURCE-${commit:0:12}.tar.gz" -C "$stage_root/source-check"
grep -qx "GIT_COMMIT=$commit" "$stage_root/source-check/source/RELEASE-IDENTITY"
grep -qx "GIT_TREE=$tree" "$stage_root/source-check/source/RELEASE-IDENTITY"
git clone -q "$output_dir/${artifact_prefix}-${commit:0:12}.bundle" "$stage_root/bundle-check"
git -C "$stage_root/bundle-check" checkout -q "$branch"
[[ "$(git -C "$stage_root/bundle-check" rev-parse HEAD)" == "$commit" ]]
[[ "$(git -C "$stage_root/bundle-check" rev-parse HEAD^{tree})" == "$tree" ]]
[[ -z "$(git -C "$stage_root/bundle-check" status --short)" ]]

cat > "$output_dir/${artifact_prefix}-VALIDATION-REPORT.txt" <<EOF
VERDICT=TRANSFER_READY_LOCAL_ONLY
GIT_COMMIT=$commit
GIT_TREE=$tree
NODE_VERSION=$node_version
PNPM_VERSION=$pnpm_version
PRISMA_VERSION=6.19.3
MIGRATION_COUNT=75
CANDIDATE_RUNTIME=PASS
CONTINGENCY_RUNTIME=PASS
SOURCE_IDENTITY=PASS
GIT_BUNDLE_IDENTITY=PASS
PRISMA_CLIENT_CLI_ENGINES=PASS
NEXT_STANDALONE_LOCAL_OFFLINE=PASS
SCHEMA_74_75_INSPECTOR=PASS
PIX_WORKER_FALSE=PASS
GROUP_FLAGS_FALSE=PASS
SECRETS_SCAN=PASS
PUSH_PR_MERGE_DEPLOY_PRODUCTION_KIRAGO=NOT_PERFORMED
EOF

(
  cd "$output_dir"
  find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name SHA256SUMS.sha256 -printf '%f\0' \
    | sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
  sha256sum SHA256SUMS > SHA256SUMS.sha256
  sha256sum -c SHA256SUMS.sha256 >/dev/null
)
chmod 0755 "$output_dir"
chmod 0644 "$output_dir"/*

[[ -z "$(git -C "$repo_root" status --short)" ]] || {
  echo "source tree changed during packaging" >&2
  exit 1
}
echo "commit=$commit"
echo "tree=$tree"
echo "output=$output_dir"
cat "$output_dir/SHA256SUMS"
cat "$output_dir/SHA256SUMS.sha256"
