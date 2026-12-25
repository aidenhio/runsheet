"""The job queue: runs playbooks, moves workflows forward and fires schedules.

Everything happens inside the one server process. Each running playbook has a thread that babysits an
`ansible-playbook` subprocess; workflows have no thread and simply advance when a step finishes.
"""

import json
import logging
import os
import re
import shlex
import shutil
import signal
import subprocess
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml
from cronsim import CronSim
from sqlalchemy import func, select, update

from . import config, projects, security
from .db import Credential, Host, Inventory, Job, Project, Schedule, Session, Template, now
from .launching import LaunchOptions, build_job
from .variables import dump_vars, parse_vars

logger = logging.getLogger("runsheet")
ANSI = re.compile(r"\x1b\[[0-9;]*m")
RECAP = re.compile(r"^(\S+)\s*:\s*(ok=\d+.*)$")
ACTIVE = ("queued", "running")
FAILED = ("failed", "cancelled")
LATE = timedelta(minutes=10)


class Cancelled(Exception):
    pass


def job_dir(job_id: int) -> Path:
    return config.JOBS_DIR / str(job_id)


def output_path(job_id: int) -> Path:
    return job_dir(job_id) / "output.log"


def private_file(path: Path, content: str) -> Path:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(content)
    return path


def manual_inventory(db, inventory: Inventory) -> str:
    """Render hosts entered in the UI as an Ansible YAML inventory."""
    hosts = db.scalars(select(Host).where(Host.inventory_id == inventory.id, Host.enabled)).all()
    groups = {
        name: {"hosts": {}, "vars": parse_vars(text, f"Group {name}")}
        for name, text in inventory.group_vars.items()
    }
    everything = {}
    for host in hosts:
        everything[host.name] = parse_vars(host.variables, f"Host {host.name}")
        for group in host.groups:
            groups.setdefault(group, {"hosts": {}})["hosts"][host.name] = {}
    data = {"all": {"hosts": everything, "vars": parse_vars(inventory.variables), "children": groups}}
    return yaml.safe_dump(data, sort_keys=False, allow_unicode=True)


def ansible_env(project_id: int | None, base: Path) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("RUNSHEET_")}
    env |= {
        "PATH": f"{config.BIN_DIR}:{env.get('PATH', '')}",
        "ANSIBLE_FORCE_COLOR": "1",
        "PYTHONUNBUFFERED": "1",
        "PYTHONWARNINGS": "ignore",
    }
    return env | projects.search_paths(project_id, base)


def next_run(cron: str, zone: str, after: datetime | None = None) -> datetime:
    return next(CronSim(cron, (after or now()).astimezone(ZoneInfo(zone)))).astimezone(timezone.utc)


class Runner:
    """Runs one playbook from start to finish."""

    def __init__(self, engine: "Engine", job_id: int):
        self.engine, self.id = engine, job_id
        self.dir = job_dir(job_id)
        self.tmp = self.dir / "tmp"
        self.process: subprocess.Popen | None = None
        self.cancelled = False
        self.masks: list[str] = []
        self.recap: dict[str, dict[str, int]] = {}
        self.in_recap = False

    def log(self, text: str) -> None:
        for secret in self.masks:
            text = text.replace(secret, "••••••••")
        self.output.write(text)
        self.output.flush()

    def note(self, text: str) -> None:
        self.log(f"\x1b[2m{text.rstrip()}\x1b[0m\n")

    def hide(self, *values) -> None:
        for value in values:
            for line in str(value or "").splitlines():
                if len(line) >= 4:  # shorter values would blank out ordinary words
                    self.masks += {line, json.dumps(line)[1:-1]}
        self.masks.sort(key=len, reverse=True)

    def run(self, args: list[str], log, env=None, cwd=None) -> int:
        """Run a command, streaming its output. Shared by git, ansible-galaxy and ansible-playbook."""
        with self.engine.lock:
            if self.cancelled:
                raise Cancelled
            self.process = subprocess.Popen(
                args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                env=env, cwd=cwd, text=True, errors="replace", start_new_session=True,
            )  # fmt: skip
        for line in self.process.stdout:
            log(line)
        code = self.process.wait()
        if self.cancelled:
            raise Cancelled
        return code

    def cancel(self) -> None:
        self.cancelled = True
        if self.process and self.process.poll() is None:
            self._signal(signal.SIGTERM)
            timer = threading.Timer(10, self._signal, [signal.SIGKILL])
            timer.daemon = True
            timer.start()

    def _signal(self, sig: signal.Signals) -> None:
        if self.process.poll() is None:
            os.killpg(self.process.pid, sig)

    def playbook_line(self, line: str) -> None:
        self.log(line)
        plain = ANSI.sub("", line).strip()
        if plain.startswith("PLAY RECAP"):
            self.in_recap = True
        elif self.in_recap and (match := RECAP.match(plain)):
            counts = (pair.split("=") for pair in match[2].split())
            self.recap[match[1]] = {key: int(value) for key, value in counts}

    def execute(self) -> tuple[str, str]:
        """Returns (status, error message)."""
        shutil.rmtree(self.dir, ignore_errors=True)
        self.tmp.mkdir(parents=True, mode=0o700)
        self.output = open(output_path(self.id), "w", errors="replace")
        try:
            code = self._execute()
            return ("success", "") if code == 0 else ("failed", f"ansible-playbook exited with code {code}")
        except Cancelled:
            self.log("\n\x1b[33mCancelled\x1b[0m\n")
            return "cancelled", ""
        except (projects.ProjectError, ValueError, OSError) as e:
            self.log(f"\n\x1b[31m{e}\x1b[0m\n")
            return "failed", str(e)
        except Exception as e:
            logger.exception("Job %s crashed", self.id)
            self.log(f"\n\x1b[31mInternal error: {e}\x1b[0m\n")
            return "failed", f"Internal error: {e}"
        finally:
            self.output.close()
            shutil.rmtree(self.tmp, ignore_errors=True)  # holds keys and passwords

    def _checkout(self, project: Project, playbook: str | None) -> Path:
        """Update a project and return the folder to run from.

        Git projects are copied, so that a sync can't change files under a running playbook.
        """
        with projects.lock(project.id):
            with Session() as db:
                project = db.get(Project, project.id)
            if project.source == "local" or project.update_on_launch or project.status != "ready":
                projects.sync(project.id, self.note, self.run)
            base = projects.root(project)
            if project.source != "local":
                copy = self.tmp / f"project-{project.id}"
                shutil.copytree(base, copy, symlinks=True)
                base = copy
            if playbook is not None:
                projects.inside(base, playbook)
                env = ansible_env(project.id, base)
                projects.install_requirements(project.id, base, playbook, self.note, self.run, env)
            return base

    def _execute(self) -> int:
        with Session() as db:
            job = db.get(Job, self.id)
            params = job.params
            variables = security.decrypt(job.variables)
            project = db.get(Project, params["project_id"])
            inventory = db.get(Inventory, params["inventory_id"])
            credentials = [db.get(Credential, i) for i in params["credential_ids"]]
            if not project or not inventory or None in credentials:
                raise ValueError("The project, inventory or a credential of this job has been deleted")
            manual = manual_inventory(db, inventory) if inventory.source == "manual" else None
            source = None if manual is not None else db.get(Project, inventory.project_id)

        self.hide(*(variables["answers"].get(name) for name in variables["secret"]))
        base = self._checkout(project, params["playbook"])
        with Session() as db:
            db.execute(
                update(Job).where(Job.id == self.id).values(revision=db.get(Project, project.id).revision)
            )
            db.commit()

        if manual is not None:
            inventory_path = private_file(self.tmp / "inventory.yml", manual)
        else:
            home = base if source.id == project.id else self._checkout(source, None)
            inventory_path = projects.inside(home, inventory.path)

        command = [config.tool("ansible-playbook"), "-i", str(inventory_path)]
        for credential in credentials:
            command += self._credential_args(credential)
        if variables["vars"] or variables["answers"]:
            path = private_file(self.tmp / "vars.yml", dump_vars(variables["vars"], variables["answers"]))
            command += ["-e", f"@{path}"]
        for flag, value in (("--limit", params["limit"]), ("--tags", params["job_tags"]),
                            ("--skip-tags", params["skip_tags"])):  # fmt: skip
            command += [f"{flag}={value}"] if value else []
        command += ["-" + "v" * params["verbosity"]] if params["verbosity"] else []
        command += ["--check", "--diff"] if params["check_mode"] else []
        command += ["--become"] if params["become"] else []
        command.append("./" + params["playbook"])

        self.note("$ " + shlex.join(["ansible-playbook", *command[1:]]).replace(f"{self.tmp}/", ""))
        env = ansible_env(project.id, base) | {
            "ANSIBLE_LOCAL_TEMP": str(self.tmp / "ansible"),
            # Ansible keeps SSH connections open for reuse. Without a folder of its own, a job could
            # ride on a connection that another job opened with different credentials.
            "ANSIBLE_SSH_CONTROL_PATH_DIR": str(self.tmp / "cp"),
        }
        return self.run(command, self.playbook_line, env=env, cwd=base)

    def _credential_args(self, credential: Credential) -> list[str]:
        """Secrets go into private files that are deleted after the run, never onto the command line."""
        secrets, inputs, name = security.decrypt(credential.secrets), credential.inputs, credential.id
        self.hide(*(v for k, v in secrets.items() if k != "private_key"))
        if credential.kind == "vault":
            path = private_file(self.tmp / f"vault-{name}", secrets.get("vault_password", ""))
            return ["--vault-id", f"{inputs.get('vault_id') or 'default'}@{path}"]
        args = []
        if inputs.get("username"):
            args += ["--user", inputs["username"]]
        if secrets.get("password"):
            args += ["--connection-password-file", str(private_file(self.tmp / "ssh", secrets["password"]))]
        if secrets.get("private_key"):
            key = security.plain_private_key(secrets["private_key"], secrets.get("passphrase"))
            args += ["--private-key", str(private_file(self.tmp / "key", key))]
        if inputs.get("become_method"):
            args += ["--become-method", inputs["become_method"]]
        if inputs.get("become_user"):
            args += ["--become-user", inputs["become_user"]]
        if secrets.get("become_password"):
            args += ["--become-password-file",
                     str(private_file(self.tmp / "become", secrets["become_password"]))]  # fmt: skip
        return args


class Engine:
    def __init__(self):
        self.lock = threading.RLock()
        self.runners: dict[int, Runner] = {}
        self.cancelled_workflows: set[int] = set()
        self._stop = threading.Event()

    # --- lifecycle ---

    def start(self) -> None:
        """Clean up after an unclean stop, then start the scheduler."""
        message = "Runsheet was restarted while this was running"
        with Session() as db:
            for job in db.scalars(select(Job).where(Job.status.in_(ACTIVE))):
                job.status, job.error, job.finished_at = "failed", message, now()
                shutil.rmtree(job_dir(job.id) / "tmp", ignore_errors=True)
                job.node_states = {
                    k: {**s, "status": "failed"} if s["status"] in ACTIVE else s
                    for k, s in job.node_states.items()
                }
            db.execute(update(Project).where(Project.status == "syncing").values(status="failed"))
            db.commit()
        self._stop.clear()
        threading.Thread(target=self._schedule_loop, daemon=True, name="scheduler").start()

    def stop(self) -> None:
        self._stop.set()
        with self.lock:
            for runner in self.runners.values():
                runner.cancel()

    # --- launching and cancelling ---

    def submit(self, db, job: Job) -> None:
        """Commit a new job and get it going."""
        with self.lock:
            db.commit()
            if job.kind == "workflow":
                job.status, job.started_at = "running", now()
                db.commit()
                self._advance(db, job)
            self._pump()
            db.refresh(job)

    def cancel(self, job_id: int) -> None:
        with self.lock, Session() as db:
            job = db.get(Job, job_id)
            if not job or job.status not in ACTIVE:
                return
            if job.kind == "workflow":
                self.cancelled_workflows.add(job.id)
                children = db.scalars(select(Job.id).where(Job.parent_id == job.id, Job.status.in_(ACTIVE)))
                for child in children.all():
                    self.cancel(child)
                db.refresh(job)
                if job.status in ACTIVE:
                    self._advance(db, job)
            elif runner := self.runners.get(job.id):
                runner.cancel()
            else:
                self._finish(job.id, "cancelled", "", {})

    # --- queue ---

    def _pump(self) -> None:
        """Start queued jobs while there is room. Call with the lock held."""
        with Session() as db:
            busy = set(
                db.scalars(select(Job.template_id).where(Job.status == "running", Job.kind == "job")).all()
            )
            queued = db.scalars(
                select(Job).where(Job.status == "queued", Job.kind == "job").order_by(Job.id)
            ).all()
            for job in queued:
                if len(self.runners) >= config.MAX_JOBS:
                    break
                if job.template_id in busy and job.template_id and not job.params["allow_parallel"]:
                    continue
                job.status, job.started_at = "running", now()
                db.commit()
                busy.add(job.template_id)
                runner = self.runners[job.id] = Runner(self, job.id)
                threading.Thread(target=self._run, args=[runner], daemon=True, name=f"job-{job.id}").start()

    def _run(self, runner: Runner) -> None:
        status, error = "failed", "Internal error"
        try:
            status, error = runner.execute()
        finally:
            with self.lock:
                self.runners.pop(runner.id, None)
                self._finish(runner.id, status, error, runner.recap)

    def _finish(self, job_id: int, status: str, error: str, recap: dict) -> None:
        with Session() as db:
            job = db.get(Job, job_id)
            job.status, job.error, job.recap, job.finished_at = status, error, recap, now()
            db.commit()
            if job.parent_id:
                parent = db.get(Job, job.parent_id)
                parent.node_states = {**parent.node_states, job.node_id: {"status": status, "job_id": job.id}}
                db.commit()
                self._advance(db, parent)
        self._pump()

    # --- workflows ---

    def _advance(self, db, workflow: Job) -> None:
        """Start every step whose turn has come, and finish the workflow when nothing is left."""
        nodes = workflow.params["nodes"]
        states = dict(workflow.node_states)
        stopped = workflow.id in self.cancelled_workflows
        matches = {
            "success": lambda s: s == "success",
            "failure": lambda s: s in FAILED,
            "always": lambda s: True,
        }

        progress = True
        while progress:
            progress = False
            for node in nodes:
                before = [states.get(e["node"], {}).get("status", "waiting") for e in node["after"]]
                if node["id"] in states or any(s in (*ACTIVE, "waiting") for s in before):
                    continue
                progress = True
                if stopped or not all(
                    matches[e["on"]](s) for e, s in zip(node["after"], before, strict=True)
                ):
                    states[node["id"]] = {"status": "skipped"}
                    continue
                try:
                    template = db.get(Template, node["template_id"])
                    if not template:
                        raise ValueError("The job template has been deleted")
                    child = build_job(db, template, LaunchOptions(), "workflow", workflow, node)
                    db.flush()
                    states[node["id"]] = {"status": "queued", "job_id": child.id}
                except ValueError as e:
                    states[node["id"]] = {"status": "failed", "error": str(e)}

        workflow.node_states = states
        if len(states) == len(nodes) and not any(s["status"] in ACTIVE for s in states.values()):
            handled = {e["node"] for n in nodes for e in n["after"] if e["on"] != "success"}
            failed = [i for i, s in states.items() if s["status"] in FAILED and i not in handled]
            workflow.status = "cancelled" if stopped else "failed" if failed else "success"
            workflow.finished_at = now()
            self.cancelled_workflows.discard(workflow.id)
        db.commit()

    # --- schedules ---

    def _schedule_loop(self) -> None:
        while not self._stop.wait(5):
            try:
                self.run_due_schedules()
            except Exception:
                logger.exception("Scheduler error")

    def run_due_schedules(self) -> None:
        with Session() as db:
            due = db.scalars(select(Schedule).where(Schedule.enabled, Schedule.next_run_at <= now())).all()
            for schedule in due:
                late = now() - schedule.next_run_at > LATE
                schedule.next_run_at = next_run(schedule.cron, schedule.timezone)
                active = db.scalar(
                    select(func.count()).where(Job.schedule_id == schedule.id, Job.status.in_(ACTIVE))
                )
                if late:
                    schedule.last_result = "Skipped: Runsheet was not running at the scheduled time"
                elif active:
                    schedule.last_result = "Skipped: the previous run had not finished"
                else:
                    self.fire(db, schedule)
                db.commit()

    def fire(self, db, schedule: Schedule) -> None:
        try:
            options = LaunchOptions(**security.decrypt(schedule.overrides))
            template = db.get(Template, schedule.template_id)
            job = build_job(db, template, options, f"schedule: {schedule.name}")
            job.schedule_id = schedule.id
            self.submit(db, job)
            schedule.last_job_id, schedule.last_result = job.id, ""
        except ValueError as e:
            schedule.last_result = f"Could not start: {e}"


engine = Engine()
