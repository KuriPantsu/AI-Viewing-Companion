"""Finder launchers for the two local services."""
import errno
import json
import os
import socket
import subprocess
import sys
import time
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from threading import Thread

import uvicorn


def open_when_ready(port, title, url):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        conn = HTTPConnection("127.0.0.1", port, timeout=1)
        try:
            conn.request("GET", "/openapi.json")
            response = conn.getresponse()
            if response.status != 200 or json.load(response)["info"]["title"] != title:
                break
        except (ValueError, KeyError, TypeError):
            break
        except (OSError, HTTPException):
            time.sleep(0.2)
            continue
        finally:
            conn.close()
        if subprocess.run(["/usr/bin/open", url]).returncode:
            print(f"请在浏览器中打开 {url}", flush=True)
        return True
    print(f"端口 {port} 上未检测到可用的「{title}」服务。", file=sys.stderr)
    return False


def main():
    viewing = sys.argv[1] == "viewing"
    if viewing:
        port = int(os.environ.get("VIEWING_PORT") or 8775)
        title, page, route = "AI Viewing Companion", "index.html", "/"
        app = "backend.app:app"
    else:
        port = int(os.environ.get("CALL_PORT") or 8774)
        title, page, route = "大肥鱼通话", "call.html", "/call.html"
        app = "backend.call_app:create_call_app"
    url = f"http://127.0.0.1:{port}{route}"
    if not Path("dist", page).is_file():
        sys.exit("缺少前端页面，请先在项目目录运行 npm ci 和 npm run build。")

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", port))
            listener.listen()
        except OSError as error:
            if error.errno != errno.EADDRINUSE:
                raise
            return 0 if open_when_ready(port, title, url) else 1

        print(f"{title}  {url}\n使用时保持此终端打开，按 Ctrl+C 停止服务。", flush=True)
        Thread(target=open_when_ready, args=(port, title, url), daemon=True).start()
        config = uvicorn.Config(app, host="127.0.0.1", port=port, factory=not viewing)
        uvicorn.Server(config).run(sockets=[listener])
    return 0


if __name__ == "__main__":
    sys.exit(main())
