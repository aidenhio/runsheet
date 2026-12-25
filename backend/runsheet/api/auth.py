import secrets
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import StringConstraints
from sqlalchemy import select

from .. import config, security
from ..db import ApiToken, User
from .common import COOKIE, CurrentUser, Db, Input, Name, Output, Throttle, fetch, save

router = APIRouter(tags=["account"])
throttle = Throttle()


class Login(Input):
    username: str
    password: str


class Me(Output):
    username: str


class PasswordChange(Input):
    current_password: str
    new_password: Annotated[str, StringConstraints(min_length=8)]


class TokenIn(Input):
    name: Name


class TokenOut(Output):
    id: int
    name: str
    created_at: datetime
    last_used_at: datetime | None


class NewToken(TokenOut):
    token: str


def set_cookie(request: Request, response: Response, user: User) -> None:
    response.set_cookie(
        COOKIE, security.make_session(user.username, user.password_hash),
        max_age=config.SESSION_DAYS * 86400, httponly=True, samesite="lax",
        secure=request.url.scheme == "https",
    )  # fmt: skip


@router.post("/login", response_model=Me)
def login(body: Login, request: Request, response: Response, db: Db):
    address = request.client.host if request.client else ""
    throttle.check(address)
    user = db.scalar(select(User))
    if not user:
        raise HTTPException(503, "No account yet. Run 'runsheet set-password' on the server")
    valid = security.verify_password(body.password, user.password_hash)
    if not valid or body.username != user.username:
        throttle.fail(address)
        raise HTTPException(401, "Wrong username or password")
    set_cookie(request, response, user)
    return user


@router.post("/logout", status_code=204)
def logout(response: Response):
    response.delete_cookie(COOKIE)


@router.get("/me", response_model=Me)
def me(user: CurrentUser):
    return user


@router.post("/password", status_code=204)
def change_password(body: PasswordChange, request: Request, response: Response, user: CurrentUser, db: Db):
    if not security.verify_password(body.current_password, user.password_hash):
        raise HTTPException(422, "The current password is wrong")
    user.password_hash = security.hash_password(body.new_password)
    db.commit()
    set_cookie(request, response, user)


@router.get("/tokens", response_model=list[TokenOut])
def list_tokens(_: CurrentUser, db: Db):
    return db.scalars(select(ApiToken).order_by(ApiToken.id)).all()


@router.post("/tokens", response_model=NewToken, status_code=201)
def create_token(body: TokenIn, _: CurrentUser, db: Db):
    """The token is only ever shown in this response."""
    token = "rs_" + secrets.token_urlsafe(32)
    row = save(db, ApiToken(name=body.name, token_hash=security.hash_token(token)))
    return {**TokenOut.model_validate(row).model_dump(), "token": token}


@router.delete("/tokens/{token_id}", status_code=204)
def delete_token(token_id: int, _: CurrentUser, db: Db):
    db.delete(fetch(db, ApiToken, token_id))
    db.commit()
