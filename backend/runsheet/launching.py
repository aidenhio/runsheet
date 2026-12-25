"""Turning a template plus launch options into a queued job."""

from pydantic import BaseModel, ConfigDict

from . import security
from .db import Credential, Inventory, Job, Project, Template
from .variables import check_answers, parse_vars

# Fields that can be marked "prompt on launch".
JOB_PROMPTS = (
    "playbook", "inventory_id", "credential_ids", "extra_vars", "limit",
    "job_tags", "skip_tags", "verbosity", "check_mode",
)  # fmt: skip
WORKFLOW_PROMPTS = ("inventory_id", "extra_vars", "limit")
EDGE_CONDITIONS = ("success", "failure", "always")


class LaunchOptions(BaseModel):
    """Values that override the template for one run. Anything left out keeps the template's value.

    `extra_vars` is merged over the template's variables rather than replacing them.
    """

    model_config = ConfigDict(extra="forbid")

    playbook: str | None = None
    inventory_id: int | None = None
    credential_ids: list[int] | None = None
    extra_vars: str | None = None
    limit: str | None = None
    job_tags: str | None = None
    skip_tags: str | None = None
    verbosity: int | None = None
    check_mode: bool | None = None
    answers: dict = {}


def check_credentials(db, ids: list[int]) -> None:
    credentials = [db.get(Credential, i) for i in ids]
    if None in credentials:
        raise ValueError("Credentials: one of them no longer exists")
    if any(c.kind == "git" for c in credentials):
        raise ValueError("Credentials: Git credentials belong on a project, not a template")
    if sum(c.kind == "machine" for c in credentials) > 1:
        raise ValueError("Credentials: only one machine credential can be used at a time")
    vault_ids = [c.inputs.get("vault_id") or "default" for c in credentials if c.kind == "vault"]
    if len(set(vault_ids)) != len(vault_ids):
        raise ValueError("Credentials: two vault credentials use the same vault ID")


def build_job(db, template: Template, options: LaunchOptions, launched_by: str, workflow: Job | None = None,
              node: dict | None = None) -> Job:  # fmt: skip
    """Validate the options and add a queued job to the session. Raises ValueError on bad input."""
    given = options.model_dump(exclude={"answers"}, exclude_none=True)
    if refused := [name for name in given if name not in template.prompts]:
        raise ValueError(f"Not set to prompt on launch: {', '.join(refused)}")

    fields = JOB_PROMPTS if template.kind == "job" else WORKFLOW_PROMPTS
    params = {name: getattr(template, name) for name in fields if name != "extra_vars"}
    params |= {name: value for name, value in given.items() if name != "extra_vars"}
    launch_vars = parse_vars(options.extra_vars or "")

    inherited = {"answers": {}, "secret": []}
    if workflow:
        inherited = security.decrypt(workflow.variables)
        launch_vars = {**inherited["vars"], **parse_vars(node.get("extra_vars", ""))}
        if workflow.params.get("inventory_id"):
            params["inventory_id"] = workflow.params["inventory_id"]
        if limit := workflow.params.get("limit") or node.get("limit"):
            params["limit"] = limit

    own = check_answers(template.survey, options.answers, set(launch_vars) | set(inherited["answers"]))
    variables = {
        "vars": {**parse_vars(template.extra_vars), **launch_vars},
        "answers": {**own, **inherited["answers"]},
        "secret": inherited["secret"] + [q["variable"] for q in template.survey if q["type"] == "password"],
    }

    if template.kind == "job":
        if not db.get(Project, template.project_id or 0):
            raise ValueError("Project: choose one first")
        if not params["playbook"]:
            raise ValueError("Playbook: choose one to run")
        if not params["inventory_id"]:
            raise ValueError("Inventory: choose one to run against")
        if not 0 <= params["verbosity"] <= 5:
            raise ValueError("Verbosity: must be from 0 to 5")
        check_credentials(db, params["credential_ids"])
        params |= {
            "project_id": template.project_id,
            "become": template.become,
            "allow_parallel": template.allow_parallel,
        }
    else:
        if not template.nodes:
            raise ValueError("This workflow has no steps yet")
        params["nodes"] = template.nodes
    if params["inventory_id"] and not db.get(Inventory, params["inventory_id"]):
        raise ValueError("Inventory: it no longer exists")

    job = Job(
        kind=template.kind,
        name=template.name,
        template_id=template.id,
        parent_id=workflow.id if workflow else None,
        node_id=node["id"] if node else "",
        launched_by=launched_by,
        params=params,
        variables=security.encrypt(variables),
    )
    db.add(job)
    return job


def copy_job(db, old: Job, launched_by: str) -> Job:
    """Run the same thing again with the same options."""
    job = Job(kind=old.kind, name=old.name, template_id=old.template_id, launched_by=launched_by,
              params=old.params, variables=old.variables)  # fmt: skip
    db.add(job)
    return job


def visible_variables(job: Job) -> dict:
    """A job's variables with password answers hidden."""
    data = security.decrypt(job.variables)
    merged = {**data.get("vars", {}), **data.get("answers", {})}
    return {k: "••••••••" if k in data.get("secret", []) else v for k, v in merged.items()}


def check_workflow(db, template: Template) -> None:
    """Validate steps: known job templates, no loops, and every required survey answer available."""
    nodes = {n["id"]: n for n in template.nodes}
    if len(nodes) != len(template.nodes):
        raise ValueError("Steps: IDs must be unique")
    available = set(parse_vars(template.extra_vars)) | {q["variable"] for q in template.survey}
    for node in template.nodes:
        target = db.get(Template, node["template_id"])
        if not target or target.kind != "job":
            raise ValueError("Steps: each one needs a job template")
        for edge in node["after"]:
            if edge["node"] not in nodes:
                raise ValueError(f"Steps: '{target.name}' waits for a step that doesn't exist")
        if not target.playbook:
            raise ValueError(f"Steps: '{target.name}' has no playbook set")
        if not target.inventory_id and not template.inventory_id:
            raise ValueError(f"Steps: '{target.name}' has no inventory, so set one on the workflow")
        given = available | set(parse_vars(node["extra_vars"], f"Variables for step '{target.name}'"))
        for q in target.survey:
            if q["required"] and q["default"] in (None, "", []) and q["variable"] not in given:
                raise ValueError(
                    f"Steps: '{target.name}' needs a value for '{q['variable']}'. Set it in the step's "
                    "variables, or add it to the workflow's variables or survey"
                )

    done: set[str] = set()
    while len(done) < len(nodes):
        ready = {i for i, n in nodes.items() if i not in done and all(e["node"] in done for e in n["after"])}
        if not ready:
            raise ValueError("Steps: some of them wait for each other in a loop")
        done |= ready
