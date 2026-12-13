"""Development: serve the tagger UI at http://127.0.0.1:8765/?t=dev without opening a window."""
import os
import sys
from pathlib import Path

here = Path(__file__).parent
sys.path.insert(0, str(here))
os.environ.setdefault("MPLAY3R_TAGGER_PORT", "8765")
os.environ.setdefault("MPLAY3R_TAGGER_TOKEN", "dev")
os.environ.setdefault("MPLAY3R_TAGGER_DATA_DIR", str(here / ".dev-data"))
sys.argv.append("--browser")

from mplay3r_tagger.app import main  # noqa: E402

main()
