#!/bin/zsh
set -euo pipefail
cd "${0:A:h:h}"
if [[ ! -x .venv/bin/python ]]; then
  print '缺少 Python 环境，请先运行：uv sync --cache-dir .uv-cache'
  exit 1
fi
if [[ ! -f dist/index.html ]]; then
  print '缺少前端构建，请先运行：npm ci && npm run build'
  exit 1
fi
viewing_port="${VIEWING_PORT:-8773}"
print "同看：http://127.0.0.1:${viewing_port}"
print '按 Ctrl+C 停止。'
exec .venv/bin/python -m uvicorn backend.app:app --host 127.0.0.1 --port "$viewing_port"
