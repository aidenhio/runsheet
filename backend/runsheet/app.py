from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse

from . import __version__, config, projects
from .api import auth, jobs, resources, templates
from .api.common import current_user
from .db import init_db
from .engine import engine


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    engine.start()
    yield
    engine.stop()


app = FastAPI(
    title="Runsheet", version=__version__, lifespan=lifespan, redoc_url=None,
    docs_url="/api/docs", openapi_url="/api/openapi.json",
    description="Everything the web UI does goes through this API. Create a token in Settings and send "
                "it as `Authorization: Bearer <token>`.",
)  # fmt: skip

app.include_router(auth.router, prefix="/api")
for router in (resources.router, templates.router, jobs.router):
    app.include_router(router, prefix="/api", dependencies=[Depends(current_user)])


# Every error reaches the client as {"detail": "a sentence"}.


@app.exception_handler(ValueError)
@app.exception_handler(projects.ProjectError)
def bad_value(_: Request, error: Exception):
    return JSONResponse({"detail": str(error)}, 422)


@app.exception_handler(RequestValidationError)
def bad_request(_: Request, error: RequestValidationError):
    first = error.errors()[0]
    field = ".".join(str(part) for part in first["loc"][1:])
    message = first["msg"].removeprefix("Value error, ")
    return JSONResponse({"detail": f"{field}: {message}" if field else message}, 422)


@app.get("/{path:path}", include_in_schema=False)
def web(path: str):
    """The built web UI. Unknown paths get index.html because the browser does the routing."""
    if path.startswith("api/"):
        raise HTTPException(404, "No such endpoint")
    file = (config.STATIC_DIR / path).resolve()
    if path and file.is_file() and file.is_relative_to(config.STATIC_DIR.resolve()):
        cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
        return FileResponse(file, headers={"Cache-Control": cache})
    index = config.STATIC_DIR / "index.html"
    if not index.exists():
        raise HTTPException(404, "The web UI has not been built. See the README")
    return FileResponse(index, headers={"Cache-Control": "no-cache"})
