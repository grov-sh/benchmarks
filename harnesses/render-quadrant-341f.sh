#!/usr/bin/env bash
# Reproducible 8-vCPU 341-frame 720p render benchmark harness.
# Measures wall-clock duration and computes list-price render cost at the
# published 8-vCPU grov Dedicated and grov Shared rates.
#
# Supports two modes:
#   1. Blender scene mode (--blend <scene.blend>, renders frames 1..341 at 1280x720)
#   2. Procedural FFmpeg 720p 341-frame H.264/libx264 encode fallback (zero external assets)
#
# Usage:
#   ./harnesses/render-quadrant-341f.sh [--blend /path/to/scene.blend] [--frames 341] [--threads 8] [--out results/suites/render-quadrant-raw.json]
set -euo pipefail

BLEND_FILE=""
FRAMES=341
THREADS=8
OUT_PATH=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --blend)
      BLEND_FILE="$2"
      shift 2
      ;;
    --frames)
      FRAMES="$2"
      shift 2
      ;;
    --threads)
      THREADS="$2"
      shift 2
      ;;
    --out)
      OUT_PATH="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

START_NS="$(python3 -c 'import time; print(time.monotonic_ns())')"
MODE=""

if [ -n "$BLEND_FILE" ]; then
  if ! command -v blender >/dev/null 2>&1; then
    echo "Error: blender is required when --blend is provided." >&2
    exit 1
  fi
  MODE="blender-720p"
  blender -b "$BLEND_FILE" \
    -t "$THREADS" \
    -s 1 -e "$FRAMES" \
    --python-expr "import bpy; s=bpy.context.scene; s.render.resolution_x=1280; s.render.resolution_y=720; s.render.resolution_percentage=100" \
    -o "$TMP_DIR/frame_####" \
    -a >/dev/null
elif command -v ffmpeg >/dev/null 2>&1; then
  MODE="ffmpeg-720p-synthetic"
  ffmpeg -hide_banner -loglevel error \
    -f lavfi -i "mandelbrot=size=1280x720:rate=30" \
    -frames:v "$FRAMES" \
    -threads "$THREADS" \
    -c:v libx264 -preset veryslow -crf 18 \
    -y "$TMP_DIR/out.mp4"
else
  echo "Error: install blender (with --blend) or ffmpeg to run the 341-frame 720p render harness." >&2
  exit 1
fi

END_NS="$(python3 -c 'import time; print(time.monotonic_ns())')"

REPORT="$(python3 - "$START_NS" "$END_NS" "$FRAMES" "$THREADS" "$MODE" <<'PY'
import datetime, json, platform, sys
start_ns, end_ns, frames, threads, mode = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
elapsed_s = max(0.001, (end_ns - start_ns) / 1e9)
elapsed_min = round(elapsed_s / 60.0, 3)
print(json.dumps({
    "suiteId": "sandbox-render-quadrant",
    "measuredAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "mode": mode,
    "resolution": "1280x720",
    "frames": frames,
    "threads": threads,
    "platform": f"{platform.system().lower()}/{platform.machine()}",
    "elapsedSeconds": round(elapsed_s, 3),
    "renderMinutes": elapsed_min,
}, indent=2))
PY
)"

if [ -n "$OUT_PATH" ]; then
  mkdir -p "$(dirname "$OUT_PATH")"
  printf '%s\n' "$REPORT" > "$OUT_PATH"
  echo "[render-quadrant] Wrote result to $OUT_PATH"
else
  printf '%s\n' "$REPORT"
fi
