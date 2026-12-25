"""Project sources: git checkouts and local folders, plus their Galaxy requirements."""

import configparser
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import threading
from collections import defaultdict
from collections.abc import Callable
from pathlib import Path

from . import config, security
from .db import Credential, Project, Session, now

Log = Callable[[str], None]
Run = Callable[..., int]

_locks: dict[int, threading.Lock] = defaultdict(threading.Lock)
SKIP_DIRS = {
    ".git", ".github", "roles", "collections", "group_vars", "host_vars", "tasks", "handlers",
    "templates", "files", "vars", "defaults", "meta", "molecule", "node_modules", ".venv", "venv",
}  # fmt: skip
PLAY = re.compile(r"^\s*-?\s*[\"']?(hosts|import_playbook|ansible\.builtin\.import_playbook)[\"']?\s*:", re.M)


class ProjectError(Exception):
    pass


def lock(project_id: int) -> threading.Lock:
    return _locks[project_id]


def root(project: Project) -> Path:
    return Path(project.local_path) if project.source == "local" else config.PROJECTS_DIR / str(project.id)


def inside(base: Path, relative: str) -> Path:
    """Resolve a project-relative path, refusing anything that escapes the project."""
    path = (base / relative).resolve()
    if not path.is_relative_to(base.resolve()):
        raise ProjectError(f"'{relative}' is outside the project folder")
    if not path.exists():
        raise ProjectError(f"'{relative}' was not found in the project")
    return path


def clean_url(url: str) -> str:
    """Accept 'owner/repo' as shorthand for GitHub; otherwise require a normal git URL."""
    url = url.strip()
    if re.fullmatch(r"[\w.-]+/[\w.-]+", url):
        return f"https://github.com/{url}"
    if re.match(r"https?://[^/@]*:[^/@]*@", url):
        raise ValueError("Put the token in a Git credential, not in the URL")
    if not re.match(r"(https?://|ssh://|file:///|[\w.-]+@[\w.-]+:)\S+$", url):
        raise ValueError("Use owner/repo, an https:// URL or a git@ URL")
    return url


def run_logged(args: list[str], log: Log, env: dict | None = None, cwd: Path | None = None) -> int:
    process = subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
        env=env, cwd=cwd, text=True, errors="replace",
    )  # fmt: skip
    for line in process.stdout:
        log(line)
    return process.wait()


def _git_env(credential: Credential | None, tmp: Path) -> dict:
    env = os.environ | {
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_ALLOW_PROTOCOL": "https:http:ssh:file",
        # Give up on a stalled connection instead of leaving the project "syncing" forever.
        "GIT_HTTP_LOW_SPEED_LIMIT": "100",
        "GIT_HTTP_LOW_SPEED_TIME": "30",
    }
    ssh = "ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15"
    secrets = security.decrypt(credential.secrets) if credential else {}
    if secrets.get("token"):
        # The token travels in the environment, so it never appears in a URL, argv or .git/config.
        askpass = tmp / "askpass"
        askpass.write_text(
            '#!/bin/sh\ncase "$1" in Username*) echo "$GIT_USER";; *) echo "$GIT_TOKEN";; esac\n'
        )
        askpass.chmod(0o700)
        env |= {
            "GIT_ASKPASS": str(askpass),
            "GIT_USER": credential.inputs.get("username") or "x-access-token",
            "GIT_TOKEN": secrets["token"],
        }
    if secrets.get("private_key"):
        key = tmp / "key"
        key.touch(0o600)
        key.write_text(security.plain_private_key(secrets["private_key"], secrets.get("passphrase")))
        ssh += f" -i {key} -o IdentitiesOnly=yes"
    return env | {"GIT_SSH_COMMAND": ssh}


def sync(project_id: int, log: Log, run: Run = run_logged) -> None:
    """Bring a git project up to date. For a local folder, just check that it is readable."""
    with Session() as db:
        project = db.get(Project, project_id)
        project.status = "syncing"
        db.commit()
        lines: list[str] = []

        def record(line: str) -> None:
            lines.append(line)
            log(line)

        try:
            revision = _sync(project, db, record, run)
            project.status, project.revision, project.synced_at = "ready", revision, now()
        except Exception as e:
            record(f"{e}\n")
            project.status = "failed"
            raise ProjectError(str(e)) from e
        finally:
            project.log = "".join(lines)[-20000:]
            db.commit()


def _sync(project: Project, db, log: Log, run: Run) -> str:
    path = root(project)
    if project.source == "local":
        if not path.is_dir() or not os.access(path, os.R_OK | os.X_OK):
            raise ProjectError(f"{path} is not a folder that the Runsheet service can read")
        log(f"Using local folder {path}\n")
        return ""

    credential = db.get(Credential, project.credential_id) if project.credential_id else None
    with tempfile.TemporaryDirectory(dir=config.DATA_DIR) as tmp:
        env = _git_env(credential, Path(tmp))

        def git(*args: str) -> None:
            if run(["git", *args], log, env=env):
                raise ProjectError(f"git {args[0] if args[0] != '-C' else args[2]} failed")

        log(f"Syncing {project.url}\n")
        if not (path / ".git").exists():
            shutil.rmtree(path, ignore_errors=True)
            git("init", "--quiet", str(path))
        # Fetching by URL each time means that editing the project's URL just works.
        git("-C", str(path), "fetch", "--quiet", "--depth", "1", "--", project.url, project.branch or "HEAD")
        git("-C", str(path), "reset", "--quiet", "--hard", "FETCH_HEAD")
        git("-C", str(path), "clean", "--quiet", "-ffdx")
        if (path / ".gitmodules").exists():
            git("-C", str(path), "submodule", "update", "--init", "--recursive", "--depth", "1")
        head = subprocess.run(
            ["git", "-C", str(path), "log", "-1", "--format=%h%x09%s"], capture_output=True, text=True
        ).stdout.strip()
    revision, _, subject = head.partition("\t")
    log(f"At {revision}: {subject}\n")
    return revision


def _walk(base: Path, skip: set[str]):
    for folder, dirs, files in os.walk(base):
        dirs[:] = sorted(d for d in dirs if d not in skip)
        if len(Path(folder).relative_to(base).parts) > 5:
            dirs.clear()
        for name in sorted(files):
            yield Path(folder) / name


def _is_playbook(path: Path) -> bool:
    try:
        return path.suffix in {".yml", ".yaml"} and bool(
            PLAY.search(path.read_text(errors="ignore")[:100_000])
        )
    except OSError:
        return False


def find_playbooks(project: Project) -> list[str]:
    base = root(project)
    return [str(p.relative_to(base)) for p in _walk(base, SKIP_DIRS) if _is_playbook(p)]


def find_inventories(project: Project) -> list[str]:
    """Best-effort suggestions. Any path in the project can still be typed by hand."""
    base, found = root(project), []
    for path in _walk(base, SKIP_DIRS):
        parts = path.relative_to(base).parts
        in_folder = any("inventor" in part.lower() for part in parts[:-1])
        named = re.match(r"(hosts|inventor)", path.name.lower())
        if (
            (in_folder or named)
            and path.suffix in {"", ".ini", ".yml", ".yaml", ".cfg"}
            and not _is_playbook(path)
        ):
            found.append("/".join(parts))
    return found


# --- Ansible Galaxy -----------------------------------------------------------------------------


def _requirements(base: Path, playbook: str) -> list[Path]:
    folders = dict.fromkeys([base, (base / playbook).parent])
    names = ["requirements", "collections/requirements", "roles/requirements"]
    candidates = [f / f"{n}{ext}" for f in folders for n in names for ext in (".yml", ".yaml")]
    return [p for p in candidates if p.is_file()]


def install_requirements(project_id: int, base: Path, playbook: str, log: Log, run: Run, env: dict) -> None:
    """Install Galaxy roles and collections if a requirements file changed since last time."""
    files = _requirements(base, playbook)
    if not files:
        return
    target = config.GALAXY_DIR / str(project_id)
    digest = hashlib.sha256(b"\0".join(f.read_bytes() for f in files)).hexdigest()
    stamp = target / digest
    if stamp.exists():
        log("Galaxy requirements are already installed\n")
        return
    target.mkdir(parents=True, exist_ok=True)
    for file in files:
        log(f"Installing Galaxy requirements from {file.relative_to(base)}\n")
        for kind, path in (("collection", "collections"), ("role", "roles")):
            if file.parent.name in {"collections", "roles"} and file.parent.name != path:
                continue
            command = [
                config.tool("ansible-galaxy"),
                kind,
                "install",
                "-r",
                str(file),
                "-p",
                str(target / path),
            ]
            command += ["--upgrade"] if kind == "collection" else ["--force"]
            if run(command, log, env=env, cwd=base):
                raise ProjectError(f"Installing Galaxy {kind}s from {file.relative_to(base)} failed")
    stamp.touch()


def search_paths(project_id: int | None, base: Path) -> dict[str, str]:
    """Where Ansible looks for roles and collections.

    Environment variables beat ansible.cfg, so paths the project configured there are merged back in.
    """
    parser = configparser.ConfigParser(interpolation=None, strict=False)
    try:
        parser.read(base / "ansible.cfg")
    except configparser.Error:
        pass  # Ansible will report a broken ansible.cfg itself

    def build(kind: str, options: tuple[str, ...], system: list[str]) -> str:
        paths = [str(config.GALAXY_DIR / str(project_id) / kind)] if project_id else []
        paths.append(str(base / kind))
        for option in options:
            for entry in parser.get("defaults", option, fallback="").split(":"):
                if entry.strip():
                    paths.append(str(base / Path(os.path.expandvars(entry.strip())).expanduser()))
        return ":".join(dict.fromkeys(paths + system))

    return {
        "ANSIBLE_COLLECTIONS_PATH": build(
            "collections", ("collections_path", "collections_paths"),
            [os.path.expanduser("~/.ansible/collections"), "/usr/share/ansible/collections"],
        ),
        "ANSIBLE_ROLES_PATH": build(
            "roles", ("roles_path",),
            [os.path.expanduser("~/.ansible/roles"), "/usr/share/ansible/roles", "/etc/ansible/roles"],
        ),
    }  # fmt: skip


def remove_files(project_id: int) -> None:
    """Delete our checkout and Galaxy installs. A local folder itself is never touched."""
    for folder in (config.PROJECTS_DIR, config.GALAXY_DIR):
        shutil.rmtree(folder / str(project_id), ignore_errors=True)
