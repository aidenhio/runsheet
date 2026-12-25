"""Settings, all from environment variables so the systemd unit is the only config file."""

import os
import shutil
import sys
from pathlib import Path

DATA_DIR = Path(os.environ.get("RUNSHEET_DATA", "data")).resolve()
HOST = os.environ.get("RUNSHEET_HOST", "0.0.0.0")
PORT = int(os.environ.get("RUNSHEET_PORT", "8080"))
MAX_JOBS = int(os.environ.get("RUNSHEET_MAX_JOBS", "4"))
SESSION_DAYS = int(os.environ.get("RUNSHEET_SESSION_DAYS", "7"))

PROJECTS_DIR = DATA_DIR / "projects"
GALAXY_DIR = DATA_DIR / "galaxy"
JOBS_DIR = DATA_DIR / "jobs"
STATIC_DIR = Path(__file__).parent / "static"
# Not resolve(): the venv's python is a symlink and we want the venv's bin directory.
BIN_DIR = Path(sys.executable).parent


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.chmod(0o700)
    for path in (PROJECTS_DIR, GALAXY_DIR, JOBS_DIR):
        path.mkdir(exist_ok=True)


def tool(name: str) -> str:
    """Path of an Ansible command, preferring the one installed next to us."""
    local = BIN_DIR / name
    return str(local) if local.exists() else (shutil.which(name) or name)
