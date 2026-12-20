#!/usr/bin/env bash
# Forced-command receiver for ProofMesh production static web (proofmesh-web) deploys.
# Installed at /usr/local/libexec/proofmesh-prod-web-deploy (root:root, 0755) and invoked
# via a locked-down sudoers wrapper from ~proofmesh-release/.ssh/authorized_keys.
#
# Expected stdin: tar.gz archive of Vite dist/ contents.
set -euo pipefail

PROD_DIR="/opt/proofmesh/production"
RELEASES_DIR="${PROD_DIR}/web-releases"
WEB_LINK="${PROD_DIR}/web"
WEB_PREV_LINK="${PROD_DIR}/web-previous"
LOCK_FILE="${PROD_DIR}/.deploy-web.lock"
KEEP_RELEASES=5
MIN_FREE_KB=$((4 * 1024 * 1024))

sha="${1:-${SSH_ORIGINAL_COMMAND:-}}"
sha="$(printf '%s' "$sha" | tr -d ' \t\r\n' | tr '[:upper:]' '[:lower:]')"
if [[ ! "$sha" =~ ^[0-9a-f]{7,40}$ ]]; then
  echo "Rejected deploy: invalid release SHA '${sha}'" >&2
  exit 1
fi
short_sha="${sha:0:12}"

mkdir -p "$RELEASES_DIR"
exec 9>"$LOCK_FILE"
flock -w 60 9

avail_kb="$(df -Pk "$PROD_DIR" | awk 'NR==2 {print $4}')"
if [[ ! "$avail_kb" =~ ^[0-9]+$ ]] || [ "$avail_kb" -lt "$MIN_FREE_KB" ]; then
  echo "Rejected deploy: insufficient free disk space on ${PROD_DIR} (${avail_kb} KiB < ${MIN_FREE_KB} KiB)" >&2
  exit 1
fi

stage="$(mktemp -d "${RELEASES_DIR}/.web-stage-${short_sha}-XXXXXX")"
cleanup() {
  rm -rf "$stage"
}
trap cleanup EXIT

tar -xzf - -C "$stage" --no-same-owner --no-same-permissions

if find "$stage" -type l | grep -q .; then
  echo "Rejected archive: symbolic links are not allowed" >&2
  exit 1
fi

if [ ! -f "${stage}/index.html" ] || [ ! -s "${stage}/index.html" ]; then
  echo "Rejected archive: missing index.html" >&2
  exit 1
fi
if ! grep -q '<div id="root"></div>' "${stage}/index.html"; then
  echo "Rejected archive: index.html missing React root div" >&2
  exit 1
fi

entry_js="$(grep -m1 -oE '/assets/index-[A-Za-z0-9_-]+\.js' "${stage}/index.html" || true)"
entry_css="$(grep -m1 -oE '/assets/index-[A-Za-z0-9_-]+\.css' "${stage}/index.html" || true)"
if [ -z "$entry_js" ] || [ ! -f "${stage}${entry_js}" ] || [ ! -s "${stage}${entry_js}" ]; then
  echo "Rejected archive: missing JS entry '${entry_js}'" >&2
  exit 1
fi
if [ -z "$entry_css" ] || [ ! -f "${stage}${entry_css}" ] || [ ! -s "${stage}${entry_css}" ]; then
  echo "Rejected archive: missing CSS entry '${entry_css}'" >&2
  exit 1
fi

printf '%s\n' "$sha" > "${stage}/release.txt"
chmod -R u=rwX,go=rX "$stage"

ts="$(date -u +%Y%m%dT%H%M%SZ)"
target="${RELEASES_DIR}/${short_sha}-${ts}"
mv "$stage" "$target"
chmod 0755 "$target"

prev="$(readlink -e -- "$WEB_LINK" 2>/dev/null || true)"
ln -sfn "$target" "${PROD_DIR}/.web.next"
mv -Tf "${PROD_DIR}/.web.next" "$WEB_LINK"

if [ -n "$prev" ] && [ "$prev" != "$target" ] && [ -d "$prev" ]; then
  ln -sfn "$prev" "${PROD_DIR}/.web-previous.next"
  mv -Tf "${PROD_DIR}/.web-previous.next" "$WEB_PREV_LINK"
fi

curr_real="$(readlink -f "$WEB_LINK" 2>/dev/null || true)"
prev_real="$(readlink -f "$WEB_PREV_LINK" 2>/dev/null || true)"
count=0
while IFS= read -r dir; do
  [ -z "$dir" ] && continue
  count=$((count + 1))
  if [ "$count" -gt "$KEEP_RELEASES" ] && [ "$dir" != "$curr_real" ] && [ "$dir" != "$prev_real" ]; then
    echo "==> Pruning old web release: ${dir}"
    rm -rf "$dir"
  fi
done < <(ls -1dt "${RELEASES_DIR}"/* 2>/dev/null || true)

echo "DEPLOY_OK component=web sha=${sha} release=${target} js=${entry_js} css=${entry_css}"
