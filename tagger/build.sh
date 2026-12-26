#!/bin/sh
set -e
cd "$(dirname "$0")"
[ -d .venv ] || python3 -m venv .venv
.venv/bin/python -m pip install -q -r requirements.txt 'pyinstaller>=6.22,<7'
.venv/bin/python -m PyInstaller --noconfirm --onefile --name MPlay3r-Tagger --specpath build --workpath build/work \
  --distpath dist --add-data "$PWD/mplay3r_tagger/ui:mplay3r_tagger/ui" --collect-submodules aioslsk \
  --collect-submodules keyring.backends --copy-metadata keyring launcher.py
