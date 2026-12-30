#!/usr/bin/env bash
# Reproducible wrapper around the open-source entireio/forgemark benchmark harness.
#
# Usage:
#   ./harnesses/forgemark-runner.sh --target <git-repo-url> [--concurrency 64] [--duration 60s] [--ref <commit-sha>] [--out results/forgemark-raw.json]
set -euo pipefail

TARGET_URL=""
CONCURRENCY="64"
DURATION="60s"
FORGEMARK_REF="main"
OUT_PATH=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --target)
      TARGET_URL="$2"
      shift 2
      ;;
    --concurrency)
      CONCURRENCY="$2"
      shift 2
      ;;
    --duration)
      DURATION="$2"
      shift 2
      ;;
    --ref)
      FORGEMARK_REF="$2"
      shift 2
      ;;
    --out)
      OUT_PATH="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,8p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$TARGET_URL" ]; then
  echo "Error: --target <git-repo-url> is required." >&2
  exit 2
fi

if ! command -v go >/dev/null 2>&1; then
  echo "Error: Go toolchain is required to build entireio/forgemark." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

git clone --depth 1 --no-checkout https://github.com/entireio/forgemark "$TMP_DIR/forgemark"
git -C "$TMP_DIR/forgemark" fetch --depth 1 origin "$FORGEMARK_REF"
git -C "$TMP_DIR/forgemark" checkout FETCH_HEAD

(cd "$TMP_DIR/forgemark" && go build -o "$TMP_DIR/forgemark-bin" ./...)

if [ -n "$OUT_PATH" ]; then
  mkdir -p "$(dirname "$OUT_PATH")"
  "$TMP_DIR/forgemark-bin" run \
    --target "$TARGET_URL" \
    --concurrency "$CONCURRENCY" \
    --duration "$DURATION" \
    --json > "$OUT_PATH"
  echo "[forgemark] Wrote raw output to $OUT_PATH"
else
  "$TMP_DIR/forgemark-bin" run \
    --target "$TARGET_URL" \
    --concurrency "$CONCURRENCY" \
    --duration "$DURATION" \
    --json
fi
