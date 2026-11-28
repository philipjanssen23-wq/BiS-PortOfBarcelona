"""Kept for compatibility – use `python -m portbcn history` instead."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from portbcn.cli import main  # noqa: E402

sys.argv = ["portbcn", "history", *sys.argv[1:]]
main()
