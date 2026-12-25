"""Templates, tags, launching and schedules."""

from datetime import datetime
from typing import Annotated, Any, Literal
from zoneinfo import available_timezones

from cronsim import CronSim, CronSimError
from fastapi import APIRouter
from pydantic import Field
from sqlalchemy import func, select

from .. import security
from ..db import Inventory, Job, Project, Schedule, Tag, Template, now
from ..engine import engine, next_run
from ..launching import (
    EDGE_CONDITIONS,
    JOB_PROMPTS,
    WORKFLOW_PROMPTS,
    LaunchOptions,
    build_job,
    check_credentials,
    check_workflow,
)
from ..variables import SURVEY_TYPES, VARIABLE_NAME, check_answers, parse_vars
from .common import CurrentUser, Db, Input, Name, Output, Text, fetch, refuse_if_used, save
from .jobs import JobOut, job_out

router = APIRouter()

# --- Tags ---------------------------------------------------------------------------------------


class TagIn(Input):
    name: Name


class TagOut(TagIn, Output):
    id: int


@router.get("/tags", response_model=list[TagOut], tags=["tags"])
def list_tags(db: Db):
    return db.scalars(select(Tag).order_by(Tag.position, Tag.id)).all()


@router.post("/tags", response_model=TagOut, status_code=201, tags=["tags"])
def create_tag(body: TagIn, db: Db):
    return save(db, Tag(name=body.name, position=db.scalar(select(func.count(Tag.id)))))


@router.put("/tags/order", status_code=204, tags=["tags"])
def order_tags(body: list[int], db: Db):
    """Send every tag ID in the order the tabs should appear."""
    for tag in db.scalars(select(Tag)):
        tag.position = body.index(tag.id) if tag.id in body else len(body)
    db.commit()


@router.put("/tags/{item_id}", response_model=TagOut, tags=["tags"])
def rename_tag(item_id: int, body: TagIn, db: Db):
    return save(db, fetch(db, Tag, item_id), {"name": body.name})


@router.delete("/tags/{item_id}", status_code=204, tags=["tags"])
def delete_tag(item_id: int, db: Db):
    """Templates keep existing; they just lose the tag."""
    for template in db.scalars(select(Template)):
        if item_id in template.tag_ids:
            template.tag_ids = [t for t in template.tag_ids if t != item_id]
    db.delete(fetch(db, Tag, item_id))
    db.commit()


# --- Templates ----------------------------------------------------------------------------------


class Question(Input):
    variable: Text
    label: Name
    help: Text = ""
    type: Literal[SURVEY_TYPES]
    required: bool = True
    default: Any = None
    choices: list[Name] = []
    min: float | None = None
    max: float | None = None


class Edge(Input):
    node: str
    on: Literal[EDGE_CONDITIONS] = "success"


class Node(Input):
    """A workflow step. It starts once every step in `after` has ended with the given result."""

    id: Name
    template_id: int
    after: list[Edge] = []
    extra_vars: str = ""
    limit: Text = ""


class TemplateIn(Input):
    kind: Literal["job", "workflow"] = "job"
    name: Name
    description: Text = ""
    tag_ids: list[int] = []
    project_id: int | None = None
    playbook: Text = ""
    inventory_id: int | None = None
    credential_ids: list[int] = []
    extra_vars: str = ""
    limit: Text = ""
    job_tags: Text = ""
    skip_tags: Text = ""
    verbosity: Annotated[int, Field(ge=0, le=5)] = 0
    check_mode: bool = False
    become: bool = False
    allow_parallel: bool = False
    prompts: list[Literal[JOB_PROMPTS]] = []
    survey: list[Question] = []
    nodes: list[Node] = []


class RecentJob(Output):
    id: int
    status: str
    started_at: datetime | None
    finished_at: datetime | None


class TemplateOut(TemplateIn, Output):
    id: int
    recent: list[RecentJob] = []


def template_out(db, template: Template) -> TemplateOut:
    out = TemplateOut.model_validate(template)
    recent = select(Job).where(Job.template_id == template.id).order_by(Job.id.desc()).limit(10)
    out.recent = [RecentJob.model_validate(j) for j in db.scalars(recent)][::-1]
    return out


def write_template(db, template: Template, body: TemplateIn) -> TemplateOut:
    if template.id and template.kind != body.kind:
        raise ValueError("A job template can't be turned into a workflow, or the other way round")
    parse_vars(body.extra_vars)
    names = [q.variable for q in body.survey]
    for q in body.survey:
        if not VARIABLE_NAME.fullmatch(q.variable):
            raise ValueError(f"Survey: '{q.variable}' is not a valid variable name")
        if names.count(q.variable) > 1:
            raise ValueError(f"Survey: two questions set '{q.variable}'")
        if q.type in {"choice", "multichoice"} and not q.choices:
            raise ValueError(f"Survey: '{q.label}' needs at least one choice")
        if q.type == "password" and q.default:
            raise ValueError(f"Survey: '{q.label}' is a password, so it can't have a default")
        if q.default not in (None, "", []):
            q.default = check_answers([q.model_dump()], {})[q.variable]
    if body.kind == "job":
        body.nodes = []
        if not body.project_id or not db.get(Project, body.project_id):
            raise ValueError("Project: choose one")
        if not body.playbook and "playbook" not in body.prompts:
            raise ValueError("Playbook: choose one, or set it to prompt on launch")
        if not body.inventory_id and "inventory_id" not in body.prompts:
            raise ValueError("Inventory: choose one, or set it to prompt on launch")
        check_credentials(db, body.credential_ids)
    else:
        body.project_id, body.playbook, body.credential_ids = None, "", []
        body.prompts = [p for p in body.prompts if p in WORKFLOW_PROMPTS]
    if body.inventory_id and not db.get(Inventory, body.inventory_id):
        raise ValueError("Inventory: it no longer exists")
    known = set(db.scalars(select(Tag.id)))
    body.tag_ids = [t for t in body.tag_ids if t in known]
    if body.kind == "workflow":
        check_workflow(db, Template(**body.model_dump()))
    return template_out(db, save(db, template, body.model_dump()))


@router.get("/templates", response_model=list[TemplateOut], tags=["templates"])
def list_templates(db: Db):
    return [template_out(db, t) for t in db.scalars(select(Template).order_by(func.lower(Template.name)))]


@router.post("/templates", response_model=TemplateOut, status_code=201, tags=["templates"])
def create_template(body: TemplateIn, db: Db):
    return write_template(db, Template(), body)


@router.get("/templates/{item_id}", response_model=TemplateOut, tags=["templates"])
def get_template(item_id: int, db: Db):
    return template_out(db, fetch(db, Template, item_id))


@router.put("/templates/{item_id}", response_model=TemplateOut, tags=["templates"])
def update_template(item_id: int, body: TemplateIn, db: Db):
    return write_template(db, fetch(db, Template, item_id), body)


@router.delete("/templates/{item_id}", status_code=204, tags=["templates"])
def delete_template(item_id: int, db: Db):
    """Its past jobs stay in the history."""
    template = fetch(db, Template, item_id)
    users = [
        t.name for t in db.scalars(select(Template)) if any(n["template_id"] == item_id for n in t.nodes)
    ]
    users += db.scalars(select(Schedule.name).where(Schedule.template_id == item_id)).all()
    refuse_if_used("template", users)
    db.delete(template)
    db.commit()


@router.post("/templates/{item_id}/launch", response_model=JobOut, status_code=201, tags=["templates"])
def launch_template(item_id: int, body: LaunchOptions, user: CurrentUser, db: Db):
    """Only fields the template marks as prompt on launch can be overridden."""
    job = build_job(db, fetch(db, Template, item_id), body, user.username)
    engine.submit(db, job)
    return job_out(db, job)


# --- Schedules ----------------------------------------------------------------------------------


class ScheduleIn(Input):
    name: Name
    template_id: int
    cron: Text
    timezone: Text = "UTC"
    enabled: bool = True
    options: LaunchOptions = LaunchOptions()


class ScheduleOut(Output):
    """`options.answers` never includes password answers; `hidden_answers` names the ones that are set."""

    id: int
    name: str
    template_id: int
    cron: str
    timezone: str
    enabled: bool
    options: dict
    hidden_answers: list[str]
    summary: str
    next_run_at: datetime | None
    last_job_id: int | None
    last_result: str


def schedule_out(db, schedule: Schedule) -> dict:
    options = security.decrypt(schedule.overrides)
    survey = db.get(Template, schedule.template_id).survey
    secret = {q["variable"] for q in survey if q["type"] == "password"}
    answers = options.get("answers", {})
    return {
        **{c.name: getattr(schedule, c.name) for c in Schedule.__table__.columns},
        "options": {**options, "answers": {k: v for k, v in answers.items() if k not in secret}},
        "hidden_answers": sorted(secret & set(answers)),
        "summary": CronSim(schedule.cron, now()).explain(),
    }


def write_schedule(db, schedule: Schedule, body: ScheduleIn) -> dict:
    template = fetch(db, Template, body.template_id)
    if body.timezone not in available_timezones():
        raise ValueError(f"Time zone: '{body.timezone}' is not known")
    try:
        next_at = next_run(body.cron, body.timezone)
    except (CronSimError, StopIteration):
        raise ValueError(f"Timing: '{body.cron}' is not a valid cron expression") from None
    options = body.options.model_dump(exclude_none=True)
    if schedule.id and schedule.template_id == body.template_id:
        # Passwords are never sent back to the browser, so keep the stored one if it wasn't retyped.
        stored = security.decrypt(schedule.overrides).get("answers", {})
        for q in template.survey:
            name = q["variable"]
            if q["type"] == "password" and name in stored and not options["answers"].get(name):
                options["answers"][name] = stored[name]
    # A dry run, so that a schedule that could never start is refused now.
    build_job(db, template, LaunchOptions(**options), "")
    db.expunge_all()
    values = body.model_dump(exclude={"options"})
    values |= {"overrides": security.encrypt(options), "next_run_at": next_at, "last_result": ""}
    schedule = fetch(db, Schedule, schedule.id) if schedule.id else Schedule()
    return schedule_out(db, save(db, schedule, values))


@router.get("/schedules", response_model=list[ScheduleOut], tags=["schedules"])
def list_schedules(db: Db):
    return [schedule_out(db, s) for s in db.scalars(select(Schedule).order_by(Schedule.name))]


@router.post("/schedules", response_model=ScheduleOut, status_code=201, tags=["schedules"])
def create_schedule(body: ScheduleIn, db: Db):
    return write_schedule(db, Schedule(), body)


@router.put("/schedules/{item_id}", response_model=ScheduleOut, tags=["schedules"])
def update_schedule(item_id: int, body: ScheduleIn, db: Db):
    return write_schedule(db, fetch(db, Schedule, item_id), body)


@router.post("/schedules/{item_id}/toggle", response_model=ScheduleOut, tags=["schedules"])
def toggle_schedule(item_id: int, db: Db):
    schedule = fetch(db, Schedule, item_id)
    schedule.enabled = not schedule.enabled
    schedule.next_run_at = next_run(schedule.cron, schedule.timezone)
    db.commit()
    return schedule_out(db, schedule)


@router.delete("/schedules/{item_id}", status_code=204, tags=["schedules"])
def delete_schedule(item_id: int, db: Db):
    db.delete(fetch(db, Schedule, item_id))
    db.commit()
