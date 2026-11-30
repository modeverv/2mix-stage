"""Freeze the Python server into a standalone folder for the packaged app.

    python packaging/build_server.py        ->  build/server/2mix-server[.exe] + _internal/ + static/

Needs: pip install pyinstaller certifi
The Electron package (electron-builder) copies build/server into the app's resources.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "build")
WORK = os.path.join(OUT, "pyinstaller")


def main() -> None:
    os.chdir(ROOT)
    server = os.path.join(OUT, "server")
    shutil.rmtree(server, ignore_errors=True)
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "app.py",
        "--name", "2mix-server", "--onedir", "--console", "--noconfirm", "--clean",
        "--distpath", OUT, "--workpath", WORK, "--specpath", WORK,
        "--hidden-import", "ytfame", "--hidden-import", "fame", "--hidden-import", "lyrics",
        "--hidden-import", "collector", "--hidden-import", "db",
        "--collect-data", "certifi",
    ], check=True)
    os.replace(os.path.join(OUT, "2mix-server"), server)
    shutil.copytree(os.path.join(ROOT, "static"), os.path.join(server, "static"))
    exe = os.path.join(server, "2mix-server" + (".exe" if os.name == "nt" else ""))
    if not os.path.isfile(exe):
        sys.exit(f"build failed: {exe} not found")
    print(f"server built: {server}")


if __name__ == "__main__":
    main()
