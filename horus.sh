#!/usr/bin/env bash
# HORUS for Linux / macOS: creates .venv on first start, then runs the program.
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ] || [ ! -f .venv/horus_ok.txt ]; then
  echo "Setting up HORUS (needs internet once)..."
  if command -v uv >/dev/null 2>&1; then uv venv .venv --python 3.12 && uv pip install --python .venv/bin/python -r requirements.txt
  else python3 -m venv .venv && .venv/bin/pip install --upgrade pip && .venv/bin/pip install -r requirements.txt; fi
  date > .venv/horus_ok.txt
  echo "Photogrammetry needs Docker (opendronemap/odm) or a native OpenDroneMap install."
fi
exec .venv/bin/python -m horus "$@"
