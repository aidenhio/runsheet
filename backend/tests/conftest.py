import os
import subprocess
import tempfile
import time

os.environ["RUNSHEET_DATA"] = tempfile.mkdtemp(prefix="runsheet-test-")

import pytest
from fastapi.testclient import TestClient

from runsheet.app import app
from runsheet.db import Session, User, init_db
from runsheet.security import hash_password

LOCAL = 'ansible_connection: local\nansible_python_interpreter: "{{ ansible_playbook_python }}"\n'

PLAYBOOKS = {
    "ok.yml": """
- hosts: all
  gather_facts: false
  tasks:
    - ansible.builtin.debug: {msg: "HOST={{ inventory_hostname }} WHO={{ who | default('nobody') }}"}
""",
    "fail.yml": """
- hosts: all
  gather_facts: false
  tasks:
    - ansible.builtin.fail: {msg: "on purpose"}
""",
    "slow.yml": """
- hosts: all
  gather_facts: false
  tasks:
    - ansible.builtin.command: sleep 60
""",
    "types.yml": """
- hosts: all
  gather_facts: false
  tasks:
    - ansible.builtin.assert:
        that:
          - text == "{" ~ "{ not_a_template }" ~ "}"
          - count is integer and count == 3
          - ratio is float
          - flag is boolean and flag
          - picks == ["a", "b"]
          - secret | length == 13
    - ansible.builtin.debug: {msg: "leak {{ secret }}"}
""",
    "vault.yml": """
- hosts: all
  gather_facts: false
  vars_files: [secret.yml]
  tasks:
    - ansible.builtin.debug: {msg: "FROM-VAULT {{ from_vault | length }}"}
""",
    "role.yml": """
- hosts: all
  gather_facts: false
  roles: [shipped]
""",
    "roles/shipped/tasks/main.yml": "- ansible.builtin.debug: {msg: FROM-ROLE}\n",
    "tasks/not_a_playbook.yml": "- ansible.builtin.debug: {msg: no}\n",
    "inventories/prod/hosts.ini": "[web]\nweb1 ansible_connection=local\nweb2 ansible_connection=local\n",
    "vars/other.yml": "a: 1\n",
}


def git(repo, *args):
    subprocess.run(
        ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.com",
         "-c", "commit.gpgsign=false", *args],
        check=True, capture_output=True,
    )  # fmt: skip


@pytest.fixture(scope="session")
def repo(tmp_path_factory):
    path = tmp_path_factory.mktemp("repo")
    for name, content in PLAYBOOKS.items():
        (path / name).parent.mkdir(parents=True, exist_ok=True)
        (path / name).write_text(content)
    git(path, "init", "-b", "main")
    git(path, "add", ".")
    git(path, "commit", "-m", "first")
    return path


class Api:
    """The test client, with helpers that check the status code."""

    def __init__(self, client):
        self.client = client

    def __call__(self, method, path, body=None, status=None):
        response = self.client.request(method, f"/api{path}", json=body)
        if status:
            assert response.status_code == status, response.text
        else:
            assert response.is_success, response.text
        return response.json() if response.content else None

    def wait(self, job_id, timeout=60):
        deadline = time.time() + timeout
        while time.time() < deadline:
            job = self("GET", f"/jobs/{job_id}")
            if job["status"] not in ("queued", "running"):
                return job
            time.sleep(0.1)
        raise AssertionError(f"job {job_id} still {job['status']}")

    def output(self, job_id):
        return self("GET", f"/jobs/{job_id}/output")["text"]

    def launch(self, template_id, **options):
        return self.wait(self("POST", f"/templates/{template_id}/launch", options)["id"])


@pytest.fixture(scope="session")
def client():
    init_db()
    with Session() as db:
        db.add(User(username="admin", password_hash=hash_password("correct horse")))
        db.commit()
    with TestClient(app) as client:
        yield client


@pytest.fixture(scope="session")
def api(client):
    client.headers["X-Requested-With"] = "runsheet"
    api = Api(client)
    api("POST", "/login", {"username": "admin", "password": "correct horse"})
    return api


@pytest.fixture(scope="session")
def base(api, repo):
    """A git project and a manual inventory with two hosts."""
    project = api("POST", "/projects", {"name": "Repo", "source": "git", "url": f"file://{repo}"})
    while (project := api("GET", "/projects")[0])["status"] == "syncing":
        time.sleep(0.05)
    assert project["status"] == "ready", project["log"]
    inventory = api("POST", "/inventories", {"name": "Hosts", "source": "manual", "variables": LOCAL})
    for name in ("alpha", "beta"):
        api("POST", f"/inventories/{inventory['id']}/hosts", {"name": name, "groups": [f"g_{name}"]})
    return {"project_id": project["id"], "inventory_id": inventory["id"]}


@pytest.fixture
def template(api, base):
    count = iter(range(100))

    def make(playbook="ok.yml", **fields):
        name = f"{playbook} {time.time_ns()} {next(count)}"
        return api("POST", "/templates", {"name": name, "playbook": playbook, **base, **fields})["id"]

    return make
