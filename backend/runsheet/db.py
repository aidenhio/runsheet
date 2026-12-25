"""SQLite tables. One file, no server."""

from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, ForeignKey, String, Text, TypeDecorator, create_engine, event
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from . import config


def now() -> datetime:
    return datetime.now(timezone.utc)


class UTCDateTime(TypeDecorator):
    """SQLite drops time zones, so put UTC back on the way out."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return value.astimezone(timezone.utc).replace(tzinfo=None) if value else None

    def process_result_value(self, value, dialect):
        return value.replace(tzinfo=timezone.utc) if value else None


class Base(DeclarativeBase):
    type_annotation_map = {datetime: UTCDateTime, dict: JSON, list: JSON}


class User(Base):
    __tablename__ = "user"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String, unique=True)
    password_hash: Mapped[str]


class ApiToken(Base):
    __tablename__ = "api_token"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    token_hash: Mapped[str] = mapped_column(String, unique=True)
    created_at: Mapped[datetime] = mapped_column(default=now)
    last_used_at: Mapped[datetime | None]


class Credential(Base):
    __tablename__ = "credential"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, unique=True)
    description: Mapped[str] = mapped_column(default="")
    kind: Mapped[str]  # machine | vault | git
    inputs: Mapped[dict] = mapped_column(default=dict)  # not secret: usernames, become method, vault id
    secrets: Mapped[str] = mapped_column(Text, default="")  # encrypted JSON


class Project(Base):
    __tablename__ = "project"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, unique=True)
    description: Mapped[str] = mapped_column(default="")
    source: Mapped[str]  # git | local
    url: Mapped[str] = mapped_column(default="")
    branch: Mapped[str] = mapped_column(default="")
    credential_id: Mapped[int | None] = mapped_column(ForeignKey("credential.id"))
    local_path: Mapped[str] = mapped_column(default="")
    update_on_launch: Mapped[bool] = mapped_column(default=True)
    status: Mapped[str] = mapped_column(default="new")  # new | syncing | ready | failed
    revision: Mapped[str] = mapped_column(default="")
    log: Mapped[str] = mapped_column(Text, default="")
    synced_at: Mapped[datetime | None]


class Inventory(Base):
    __tablename__ = "inventory"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, unique=True)
    description: Mapped[str] = mapped_column(default="")
    source: Mapped[str]  # manual | project
    project_id: Mapped[int | None] = mapped_column(ForeignKey("project.id"))
    path: Mapped[str] = mapped_column(default="")
    variables: Mapped[str] = mapped_column(Text, default="")
    group_vars: Mapped[dict] = mapped_column(default=dict)  # group name -> YAML text


class Host(Base):
    __tablename__ = "host"
    id: Mapped[int] = mapped_column(primary_key=True)
    inventory_id: Mapped[int] = mapped_column(ForeignKey("inventory.id", ondelete="CASCADE"))
    name: Mapped[str]
    groups: Mapped[list] = mapped_column(default=list)
    variables: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(default=True)


class Tag(Base):
    """Labels for templates. Each one is a tab on the templates page."""

    __tablename__ = "tag"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, unique=True)
    position: Mapped[int] = mapped_column(default=0)


class Template(Base):
    """A job template, or a workflow that chains job templates."""

    __tablename__ = "template"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str]  # job | workflow
    name: Mapped[str] = mapped_column(String, unique=True)
    description: Mapped[str] = mapped_column(default="")
    tag_ids: Mapped[list] = mapped_column(default=list)
    project_id: Mapped[int | None] = mapped_column(ForeignKey("project.id"))
    playbook: Mapped[str] = mapped_column(default="")
    inventory_id: Mapped[int | None] = mapped_column(ForeignKey("inventory.id"))
    credential_ids: Mapped[list] = mapped_column(default=list)
    extra_vars: Mapped[str] = mapped_column(Text, default="")
    limit: Mapped[str] = mapped_column(default="")
    job_tags: Mapped[str] = mapped_column(default="")
    skip_tags: Mapped[str] = mapped_column(default="")
    verbosity: Mapped[int] = mapped_column(default=0)
    check_mode: Mapped[bool] = mapped_column(default=False)
    become: Mapped[bool] = mapped_column(default=False)
    allow_parallel: Mapped[bool] = mapped_column(default=False)
    prompts: Mapped[list] = mapped_column(default=list)
    survey: Mapped[list] = mapped_column(default=list)
    nodes: Mapped[list] = mapped_column(default=list)


class Job(Base):
    """One run of a template. Everything it needs is copied here at launch."""

    __tablename__ = "job"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str]
    name: Mapped[str]
    template_id: Mapped[int | None] = mapped_column(
        ForeignKey("template.id", ondelete="SET NULL"), index=True
    )
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("job.id", ondelete="CASCADE"), index=True)
    node_id: Mapped[str] = mapped_column(default="")
    status: Mapped[str] = mapped_column(String, default="queued", index=True)
    launched_by: Mapped[str] = mapped_column(default="")
    schedule_id: Mapped[int | None]
    params: Mapped[dict] = mapped_column(default=dict)
    variables: Mapped[str] = mapped_column(Text, default="")  # encrypted: may hold survey passwords
    node_states: Mapped[dict] = mapped_column(default=dict)
    recap: Mapped[dict] = mapped_column(default=dict)
    revision: Mapped[str] = mapped_column(default="")
    error: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(default=now)
    started_at: Mapped[datetime | None]
    finished_at: Mapped[datetime | None]


class Schedule(Base):
    __tablename__ = "schedule"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, unique=True)
    template_id: Mapped[int] = mapped_column(ForeignKey("template.id"))
    cron: Mapped[str]
    timezone: Mapped[str] = mapped_column(default="UTC")
    enabled: Mapped[bool] = mapped_column(default=True)
    overrides: Mapped[str] = mapped_column(Text, default="")  # encrypted launch options
    next_run_at: Mapped[datetime | None]
    last_job_id: Mapped[int | None]
    last_result: Mapped[str] = mapped_column(Text, default="")


config.ensure_dirs()
engine = create_engine(f"sqlite:///{config.DATA_DIR / 'runsheet.db'}", connect_args={"timeout": 30})
Session = sessionmaker(engine, expire_on_commit=False)


@event.listens_for(engine, "connect")
def _pragmas(connection, _record):
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA foreign_keys=ON")


# To change the schema later: edit the table above and append the matching SQL here.
# New installs get the tables directly; existing ones run the statements they haven't seen.
MIGRATIONS: list[str] = []


def init_db() -> None:
    fresh = not (config.DATA_DIR / "runsheet.db").exists()
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        version = connection.exec_driver_sql("PRAGMA user_version").scalar()
        if not fresh:
            for statement in MIGRATIONS[version:]:
                connection.exec_driver_sql(statement)
        connection.exec_driver_sql(f"PRAGMA user_version = {len(MIGRATIONS)}")
