"""Shared pieces for the API routers."""

import time
from collections import defaultdict
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DbSession

from .. import security
from ..db import ApiToken, Session, User, now

COOKIE = "runsheet_session"
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Text = Annotated[str, StringConstraints(strip_whitespace=True)]
bearer = HTTPBearer(auto_error=False, description="An API token from Settings")


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Output(BaseModel):
    model_config = ConfigDict(from_attributes=True)


def get_db():
    with Session() as db:
        yield db


Db = Annotated[DbSession, Depends(get_db)]


def current_user(
    request: Request, db: Db, token: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]
) -> User:
    user = db.scalar(select(User))
    if token and user:
        found = db.scalar(
            select(ApiToken).where(ApiToken.token_hash == security.hash_token(token.credentials))
        )
        if found:
            if not found.last_used_at or (now() - found.last_used_at).total_seconds() > 60:
                found.last_used_at = now()
                db.commit()
            return user
    session = request.cookies.get(COOKIE)
    if session and user and security.check_session(session, user.username, user.password_hash):
        # Other websites can't send this header, which stops them from acting with the user's cookie.
        if request.method not in {"GET", "HEAD"} and request.headers.get("x-requested-with") != "runsheet":
            raise HTTPException(403, "Missing X-Requested-With header")
        return user
    raise HTTPException(401, "Sign in first")


CurrentUser = Annotated[User, Depends(current_user)]


def fetch(db: DbSession, model, item_id: int):
    item = db.get(model, item_id)
    if not item:
        raise HTTPException(404, f"{model.__name__} {item_id} was not found")
    return item


def save(db: DbSession, item, values: dict | None = None):
    for key, value in (values or {}).items():
        setattr(item, key, value)
    db.add(item)
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        if "UNIQUE" in str(e.orig):
            raise HTTPException(409, "That name is already in use") from e
        raise HTTPException(422, "Something this refers to no longer exists") from e
    return item


def refuse_if_used(what: str, users: list[str]) -> None:
    if users:
        raise HTTPException(409, f"This {what} is still used by {', '.join(users)}")


class Throttle:
    """Slows down password guessing: ten failures per address in five minutes."""

    def __init__(self):
        self.failures: dict[str, list[float]] = defaultdict(list)

    def check(self, address: str) -> None:
        recent = [t for t in self.failures[address] if t > time.time() - 300]
        self.failures[address] = recent
        if len(recent) >= 10:
            raise HTTPException(429, "Too many failed attempts. Try again in a few minutes")

    def fail(self, address: str) -> None:
        self.failures[address].append(time.time())
