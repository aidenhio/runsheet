"""Projects, credentials and inventories: the things that templates are built from."""

import json
import re
import subprocess
import tempfile
import threading
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from .. import config, projects, security
from ..db import Credential, Host, Inventory, Project, Session, Template
from ..engine import ansible_env
from ..variables import parse_vars
from .common import Db, Input, Name, Output, Text, fetch, refuse_if_used, save

router = APIRouter()

# --- Credentials --------------------------------------------------------------------------------

SECRETS = {
    "machine": {"password", "private_key", "passphrase", "become_password"},
    "vault": {"vault_password"},
    "git": {"token", "private_key", "passphrase"},
}
INPUTS = {
    "machine": {"username", "become_method", "become_user"},
    "vault": {"vault_id"},
    "git": {"username"},
}


class CredentialIn(Input):
    """In `secrets`, leave a key out to keep what is stored, or send an empty string to clear it."""

    name: Name
    description: Text = ""
    kind: Literal["machine", "vault", "git"]
    inputs: dict[str, Text] = {}
    secrets: dict[str, str] = {}


class CredentialOut(Output):
    id: int
    name: str
    description: str
    kind: str
    inputs: dict
    stored: list[str]  # names of the secrets that are set, never their values


def credential_out(c: Credential) -> CredentialOut:
    stored = sorted(security.decrypt(c.secrets))
    return CredentialOut(id=c.id, name=c.name, description=c.description, kind=c.kind, inputs=c.inputs,
                         stored=stored)  # fmt: skip


def write_credential(db, credential: Credential, body: CredentialIn) -> CredentialOut:
    unknown = (set(body.secrets) - SECRETS[body.kind]) | (set(body.inputs) - INPUTS[body.kind])
    if unknown:
        raise ValueError(f"Not used by {body.kind} credentials: {', '.join(sorted(unknown))}")
    if credential.id and credential.kind != body.kind:
        raise ValueError("A credential's type can't be changed. Create a new one instead")
    secrets = {k: v for k, v in (security.decrypt(credential.secrets) | body.secrets).items() if v}
    if body.kind == "vault" and not secrets.get("vault_password"):
        raise ValueError("Vault password: enter one")
    if body.kind == "vault" and re.search(r"[@\s]", body.inputs.get("vault_id", "")):
        raise ValueError("Vault ID: can't contain spaces or @")
    if secrets.get("private_key"):
        security.plain_private_key(secrets["private_key"], secrets.get("passphrase"))
    values = body.model_dump(exclude={"secrets", "inputs"})
    values |= {"inputs": {k: v for k, v in body.inputs.items() if v}, "secrets": security.encrypt(secrets)}
    return credential_out(save(db, credential, values))


@router.get("/credentials", response_model=list[CredentialOut], tags=["credentials"])
def list_credentials(db: Db):
    return [credential_out(c) for c in db.scalars(select(Credential).order_by(Credential.name))]


@router.post("/credentials", response_model=CredentialOut, status_code=201, tags=["credentials"])
def create_credential(body: CredentialIn, db: Db):
    return write_credential(db, Credential(), body)


@router.put("/credentials/{item_id}", response_model=CredentialOut, tags=["credentials"])
def update_credential(item_id: int, body: CredentialIn, db: Db):
    return write_credential(db, fetch(db, Credential, item_id), body)


@router.delete("/credentials/{item_id}", status_code=204, tags=["credentials"])
def delete_credential(item_id: int, db: Db):
    credential = fetch(db, Credential, item_id)
    users = [t.name for t in db.scalars(select(Template)) if item_id in t.credential_ids]
    users += db.scalars(select(Project.name).where(Project.credential_id == item_id)).all()
    refuse_if_used("credential", users)
    db.delete(credential)
    db.commit()


# --- Projects -----------------------------------------------------------------------------------


class ProjectIn(Input):
    name: Name
    description: Text = ""
    source: Literal["git", "local"]
    url: Text = ""
    branch: Text = ""
    credential_id: int | None = None
    local_path: Text = ""
    update_on_launch: bool = True


class ProjectOut(ProjectIn, Output):
    id: int
    status: str
    revision: str
    log: str
    synced_at: datetime | None


class ProjectFiles(Output):
    playbooks: list[str]
    inventories: list[str]


def sync_in_background(project_id: int) -> None:
    def work():
        with projects.lock(project_id):
            try:
                projects.sync(project_id, lambda line: None)
            except projects.ProjectError:
                pass  # recorded on the project

    with Session() as db:
        project = db.get(Project, project_id)
        if project.status == "syncing":
            return
        project.status = "syncing"
        db.commit()
    threading.Thread(target=work, daemon=True, name=f"sync-{project_id}").start()


def write_project(db, project: Project, body: ProjectIn) -> Project:
    values = body.model_dump()
    if body.source == "git":
        values["url"] = projects.clean_url(body.url)
        if body.branch.startswith("-"):
            raise ValueError("Branch: can't start with a dash")
        if body.credential_id and fetch(db, Credential, body.credential_id).kind != "git":
            raise ValueError("Credential: choose a Git credential")
    elif not Path(body.local_path).is_absolute():
        raise ValueError("Folder: enter a full path that starts with /")
    save(db, project, values)
    sync_in_background(project.id)
    db.refresh(project)
    return project


@router.get("/projects", response_model=list[ProjectOut], tags=["projects"])
def list_projects(db: Db):
    return db.scalars(select(Project).order_by(Project.name)).all()


@router.post("/projects", response_model=ProjectOut, status_code=201, tags=["projects"])
def create_project(body: ProjectIn, db: Db):
    return write_project(db, Project(), body)


@router.put("/projects/{item_id}", response_model=ProjectOut, tags=["projects"])
def update_project(item_id: int, body: ProjectIn, db: Db):
    return write_project(db, fetch(db, Project, item_id), body)


@router.post("/projects/{item_id}/sync", response_model=ProjectOut, tags=["projects"])
def sync_project(item_id: int, db: Db):
    """Starts a sync and returns at once. Poll the project until its status is no longer `syncing`."""
    project = fetch(db, Project, item_id)
    sync_in_background(item_id)
    db.refresh(project)
    return project


@router.get("/projects/{item_id}/files", response_model=ProjectFiles, tags=["projects"])
def project_files(item_id: int, db: Db):
    """Playbooks and likely inventory files found in the project."""
    project = fetch(db, Project, item_id)
    return {"playbooks": projects.find_playbooks(project), "inventories": projects.find_inventories(project)}


@router.delete("/projects/{item_id}", status_code=204, tags=["projects"])
def delete_project(item_id: int, db: Db):
    project = fetch(db, Project, item_id)
    users = list(db.scalars(select(Template.name).where(Template.project_id == item_id)))
    users += db.scalars(select(Inventory.name).where(Inventory.project_id == item_id)).all()
    refuse_if_used("project", users)
    with projects.lock(item_id):
        db.delete(project)
        db.commit()
        projects.remove_files(item_id)


# --- Inventories --------------------------------------------------------------------------------


class InventoryIn(Input):
    name: Name
    description: Text = ""
    source: Literal["manual", "project"]
    project_id: int | None = None
    path: Text = ""
    variables: str = ""
    group_vars: dict[Name, str] = {}


class InventoryOut(InventoryIn, Output):
    id: int
    host_count: int | None = None


class HostIn(Input):
    name: Name
    groups: list[Name] = []
    variables: str = ""
    enabled: bool = True


class HostOut(HostIn, Output):
    id: int


class PreviewHost(Output):
    name: str
    groups: list[str]


def check_group_name(name: str) -> None:
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name) or name in {"all", "ungrouped"}:
        raise ValueError(f"Group '{name}': use letters, numbers and underscores (not 'all' or 'ungrouped')")


def write_inventory(db, inventory: Inventory, body: InventoryIn) -> InventoryOut:
    if inventory.id and inventory.source != body.source:
        raise ValueError("An inventory's source can't be changed. Create a new one instead")
    if body.source == "project":
        if not body.project_id:
            raise ValueError("Project: choose the one that holds the inventory")
        if not body.path:
            raise ValueError("Path: enter the inventory file or folder")
    parse_vars(body.variables)
    for name, text in body.group_vars.items():
        check_group_name(name)
        parse_vars(text, f"Group {name}")
    if inventory.id:
        # Groups that were deleted also come off the hosts.
        for host in db.scalars(select(Host).where(Host.inventory_id == inventory.id)):
            host.groups = [g for g in host.groups if g in body.group_vars]
    save(db, inventory, body.model_dump())
    return inventory_out(db, inventory)


def inventory_out(db, inventory: Inventory) -> InventoryOut:
    out = InventoryOut.model_validate(inventory)
    if inventory.source == "manual":
        out.host_count = db.scalar(select(func.count()).where(Host.inventory_id == inventory.id))
    return out


@router.get("/inventories", response_model=list[InventoryOut], tags=["inventories"])
def list_inventories(db: Db):
    return [inventory_out(db, i) for i in db.scalars(select(Inventory).order_by(Inventory.name))]


@router.post("/inventories", response_model=InventoryOut, status_code=201, tags=["inventories"])
def create_inventory(body: InventoryIn, db: Db):
    return write_inventory(db, Inventory(), body)


@router.get("/inventories/{item_id}", response_model=InventoryOut, tags=["inventories"])
def get_inventory(item_id: int, db: Db):
    return inventory_out(db, fetch(db, Inventory, item_id))


@router.put("/inventories/{item_id}", response_model=InventoryOut, tags=["inventories"])
def update_inventory(item_id: int, body: InventoryIn, db: Db):
    return write_inventory(db, fetch(db, Inventory, item_id), body)


@router.delete("/inventories/{item_id}", status_code=204, tags=["inventories"])
def delete_inventory(item_id: int, db: Db):
    inventory = fetch(db, Inventory, item_id)
    refuse_if_used(
        "inventory", list(db.scalars(select(Template.name).where(Template.inventory_id == item_id)))
    )
    db.delete(inventory)
    db.commit()


@router.get("/inventories/{item_id}/preview", response_model=list[PreviewHost], tags=["inventories"])
def preview_inventory(item_id: int, db: Db):
    """Hosts and groups of a project inventory, as Ansible reads them."""
    inventory = fetch(db, Inventory, item_id)
    if inventory.source != "project":
        raise HTTPException(422, "Only project inventories have a preview")
    project = fetch(db, Project, inventory.project_id)
    with projects.lock(project.id), tempfile.TemporaryDirectory(dir=config.DATA_DIR) as tmp:
        base = projects.root(project)
        path = projects.inside(base, inventory.path)
        try:
            result = subprocess.run(
                [config.tool("ansible-inventory"), "-i", str(path), "--list"],
                capture_output=True, text=True, cwd=base, timeout=60, stdin=subprocess.DEVNULL,
                env=ansible_env(project.id, base) | {"ANSIBLE_FORCE_COLOR": "0", "ANSIBLE_LOCAL_TEMP": tmp},
            )  # fmt: skip
        except subprocess.TimeoutExpired:
            raise HTTPException(422, "Reading the inventory took longer than a minute") from None
    if result.returncode:
        raise HTTPException(422, result.stderr.strip()[-2000:] or "Ansible could not read this inventory")
    data = json.loads(result.stdout)
    hosts: dict[str, list[str]] = {name: [] for name in data.get("_meta", {}).get("hostvars", {})}
    for group, content in data.items():
        for host in content.get("hosts", []) if group != "_meta" else []:
            hosts.setdefault(host, [])
            if group != "ungrouped":
                hosts[host].append(group)
    return [{"name": name, "groups": groups} for name, groups in sorted(hosts.items())]


@router.get("/inventories/{item_id}/hosts", response_model=list[HostOut], tags=["inventories"])
def list_hosts(item_id: int, db: Db):
    fetch(db, Inventory, item_id)
    return db.scalars(select(Host).where(Host.inventory_id == item_id).order_by(Host.name)).all()


def write_host(db, host: Host, body: HostIn) -> Host:
    inventory = fetch(db, Inventory, host.inventory_id)
    if inventory.source != "manual":
        raise ValueError("Hosts of a project inventory are edited in the project")
    if re.search(r"[\s,]", body.name):
        raise ValueError("Name: can't contain spaces or commas")
    if db.scalar(select(Host.id).where(Host.inventory_id == inventory.id, Host.name == body.name,
                                       Host.id != (host.id or 0))):  # fmt: skip
        raise HTTPException(409, "This inventory already has a host with that name")
    parse_vars(body.variables)
    for group in body.groups:
        check_group_name(group)
    new = {g: "" for g in body.groups if g not in inventory.group_vars}
    if new:
        inventory.group_vars = {**inventory.group_vars, **new}
    return save(db, host, body.model_dump())


@router.post("/inventories/{item_id}/hosts", response_model=HostOut, status_code=201, tags=["inventories"])
def create_host(item_id: int, body: HostIn, db: Db):
    """Groups that don't exist yet are created."""
    return write_host(db, Host(inventory_id=item_id), body)


@router.put("/hosts/{host_id}", response_model=HostOut, tags=["inventories"])
def update_host(host_id: int, body: HostIn, db: Db):
    return write_host(db, fetch(db, Host, host_id), body)


@router.delete("/hosts/{host_id}", status_code=204, tags=["inventories"])
def delete_host(host_id: int, db: Db):
    db.delete(fetch(db, Host, host_id))
    db.commit()
