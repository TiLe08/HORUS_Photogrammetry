#!/usr/bin/env bash
# Updates the program from GitHub (download only). The workspace folder with your projects is never touched.
set -e
cd "$(dirname "$0")"
if [ -n "$(git ls-files workspace)" ]; then echo "Refusing: workspace is tracked by git"; exit 1; fi
git fetch origin main
git merge --ff-only origin/main
if [ -x .venv/bin/python ]; then .venv/bin/python -m pip install -q -r requirements.txt 2>/dev/null || uv pip install --python .venv/bin/python -r requirements.txt; fi
echo "HORUS $(cat VERSION)"
