import argparse
import getpass
import sys

from sqlalchemy import select

from . import config


def set_password(username: str | None, from_stdin: bool) -> None:
    from .db import Session, User, init_db
    from .security import hash_password

    password = sys.stdin.readline().rstrip("\n") if from_stdin else getpass.getpass("New password: ")
    if len(password) < 8:
        sys.exit("The password must have at least 8 characters")
    if not from_stdin and getpass.getpass("Repeat it: ") != password:
        sys.exit("The passwords don't match")
    init_db()
    with Session() as db:
        user = db.scalar(select(User)) or User(username="admin")
        user.username = username or user.username
        user.password_hash = hash_password(password)
        db.add(user)
        db.commit()
        print(f"Password set for '{user.username}'")


def add_demo(path: str) -> None:
    """A tiny project to try things out with."""
    from .db import Host, Inventory, Project, Session, Template, init_db

    init_db()
    with Session() as db:
        if db.scalar(select(Template.id)) or db.scalar(select(Project.id)):
            print("Skipping the demo: this install already has content")
            return
        project = Project(name="Demo", source="local", local_path=path, status="ready",
                          description="Example playbooks that ship with Runsheet")  # fmt: skip
        inventory = Inventory(name="This server", source="manual", description="The VM Runsheet runs on")
        db.add_all([project, inventory])
        db.flush()
        local = 'ansible_connection: local\nansible_python_interpreter: "{{ ansible_playbook_python }}"\n'
        db.add(Host(inventory_id=inventory.id, name="localhost", variables=local))
        db.add(Template(kind="job", name="Hello from Runsheet", project_id=project.id, playbook="hello.yml",
                        inventory_id=inventory.id, description="Checks that everything works"))  # fmt: skip
        db.commit()
        print("Added a demo project, inventory and template")


def main() -> None:
    parser = argparse.ArgumentParser(prog="runsheet", description="A small web UI for Ansible")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("serve", help="run the server")
    password = commands.add_parser("set-password", help="create the account or reset its password")
    password.add_argument("--username", help="defaults to the current one, or admin")
    password.add_argument("--stdin", action="store_true", help="read the password from standard input")
    demo = commands.add_parser("add-demo", help="add an example project to a new install")
    demo.add_argument("path", help="folder that holds the example playbooks")
    args = parser.parse_args()

    if args.command == "set-password":
        set_password(args.username, args.stdin)
    elif args.command == "add-demo":
        add_demo(args.path)
    else:
        import uvicorn

        # Exactly one process: the job queue and scheduler live in memory.
        uvicorn.run("runsheet.app:app", host=config.HOST, port=config.PORT, access_log=False)
