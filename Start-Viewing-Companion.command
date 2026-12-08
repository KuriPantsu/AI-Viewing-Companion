#!/bin/zsh
# Keep this filename ASCII-only for macOS terminal app launch compatibility.
set -euo pipefail
cd "${0:A:h}"
exec .venv/bin/python -m scripts.open_service viewing
