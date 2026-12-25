import shutil
from datetime import datetime

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import select

from ..db import Job
from ..engine import ACTIVE, engine, job_dir, output_path
from ..launching import copy_job, visible_variables
from .common import CurrentUser, Db, Output, fetch

router = APIRouter(prefix="/jobs", tags=["jobs"])
CHUNK = 512 * 1024


class JobSummary(Output):
    id: int
    kind: str
    name: str
    template_id: int | None
    parent_id: int | None
    status: str
    launched_by: str
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


class JobOut(JobSummary):
    params: dict
    variables: dict
    node_states: dict
    recap: dict
    revision: str
    error: str


class OutputChunk(Output):
    text: str
    offset: int
    status: str


def job_out(db, job: Job) -> dict:
    states = {}
    for node, state in job.node_states.items():
        child = db.get(Job, state["job_id"]) if state.get("job_id") else None
        states[node] = {**state, "status": child.status} if child else state
    return {
        **{c.name: getattr(job, c.name) for c in Job.__table__.columns},
        "variables": visible_variables(job),
        "node_states": states,
    }


@router.get("", response_model=list[JobSummary])
def list_jobs(db: Db, template_id: int | None = None, status: str | None = None, before: int | None = None,
              limit: int = 50, include_steps: bool = False):  # fmt: skip
    """Newest first. For the next page, pass the last ID you got as `before`."""
    query = select(Job).order_by(Job.id.desc()).limit(min(max(limit, 1), 200))
    if template_id:
        query = query.where(Job.template_id == template_id)
    if status:
        query = query.where(Job.status == status)
    if before:
        query = query.where(Job.id < before)
    if not include_steps and not template_id:
        query = query.where(Job.parent_id.is_(None))
    return db.scalars(query).all()


@router.get("/{job_id}", response_model=JobOut)
def get_job(job_id: int, db: Db):
    return job_out(db, fetch(db, Job, job_id))


@router.get("/{job_id}/output", response_model=OutputChunk)
def get_output(job_id: int, db: Db, offset: int = 0):
    """Output from a byte offset. To follow a running job, keep asking with the returned `offset`."""
    status = fetch(db, Job, job_id).status  # read before the file, so a finished job's output is complete
    try:
        with open(output_path(job_id), "rb") as f:
            f.seek(max(offset, 0))
            data = f.read(CHUNK)
    except FileNotFoundError:
        data = b""
    # Don't cut a multi-byte character in half; the rest of it comes with the next chunk.
    for cut in range(min(4, len(data))):
        try:
            text = data[: len(data) - cut].decode()
            return {"text": text, "offset": offset + len(data) - cut, "status": status}
        except UnicodeDecodeError:
            continue
    return {"text": data.decode(errors="replace"), "offset": offset + len(data), "status": status}


@router.get("/{job_id}/output.txt", response_class=FileResponse)
def download_output(job_id: int, db: Db):
    fetch(db, Job, job_id)
    if not output_path(job_id).exists():
        raise HTTPException(404, "This job has no output")
    return FileResponse(output_path(job_id), media_type="text/plain", filename=f"job-{job_id}.txt")


@router.post("/{job_id}/cancel", response_model=JobOut)
def cancel_job(job_id: int, db: Db):
    job = fetch(db, Job, job_id)
    engine.cancel(job_id)
    db.refresh(job)
    return job_out(db, job)


@router.post("/{job_id}/relaunch", response_model=JobOut, status_code=201)
def relaunch_job(job_id: int, user: CurrentUser, db: Db):
    """Run it again with exactly the same options and answers."""
    job = copy_job(db, fetch(db, Job, job_id), user.username)
    engine.submit(db, job)
    return job_out(db, job)


@router.delete("/{job_id}", status_code=204)
def delete_job(job_id: int, db: Db):
    job = fetch(db, Job, job_id)
    if job.status in ACTIVE:
        raise HTTPException(409, "Cancel the job before deleting it")
    if job.parent_id:
        raise HTTPException(409, "This is part of a workflow run. Delete that run instead")
    folders = [job_dir(i) for i in [job_id, *db.scalars(select(Job.id).where(Job.parent_id == job_id))]]
    db.delete(job)
    db.commit()
    for folder in folders:
        shutil.rmtree(folder, ignore_errors=True)
