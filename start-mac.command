#!/bin/bash
# Tanqih: the first run installs what it needs (uv, Python, the libraries), then it opens the interface.
# Double-click this file in Finder. Keep the Terminal window open while you work.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export TANQIH_LAUNCHER=1
if ! command -v uv >/dev/null 2>&1; then
  echo "First run: installing uv (it brings Python and the libraries)..."
  if ! curl -LsSf https://astral.sh/uv/install.sh | sh; then
    echo "Could not install uv. Check the internet connection and try again."
    read -r -p "Press Enter to close."
    exit 1
  fi
  export PATH="$HOME/.local/bin:$PATH"
fi

# An update replaces this file while it runs; bash has read the whole function by then.
run() {
  echo "Starting Tanqih (the first run downloads Python and the libraries; this takes a few minutes)..."
  uv run python -m tanqih
  code=$?
  if [ $code -eq 75 ]; then exec bash ./start-mac.command; fi          # updated: start again
  # a new version removes pending.json once it runs; if it is still there, that version could not start
  if [ -f .update/pending.json ]; then
    echo "The new version did not start. Bringing the old one back..."
    uv run --no-project python .update/old/tanqih/update.py rollback
    if [ ! -f .update/pending.json ]; then exec bash ./start-mac.command; fi
    rm -f .update/pending.json
  fi
  if [ $code -ne 0 ]; then read -r -p "Something went wrong (see above). Press Enter to close."; fi
  exit
}
run
