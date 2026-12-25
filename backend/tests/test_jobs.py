import subprocess
import threading
import time
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer

from conftest import LOCAL, git
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519

from runsheet import config
from runsheet.db import Schedule, Session, now
from runsheet.engine import engine
from runsheet.variables import check_answers


def test_run_with_limit_and_vars(api, template):
    made = template(extra_vars="who: template", prompts=["limit", "extra_vars"])
    job = api.launch(made)
    assert job["status"] == "success" and job["revision"]
    assert set(job["recap"]) == {"alpha", "beta"} and job["recap"]["alpha"]["ok"] == 1
    assert "WHO=template" in api.output(job["id"])

    job = api.launch(made, limit="g_beta", extra_vars="who: launch")
    assert set(job["recap"]) == {"beta"}
    assert "WHO=launch" in api.output(job["id"])
    again = api.wait(api("POST", f"/jobs/{job['id']}/relaunch")["id"])
    assert set(again["recap"]) == {"beta"}


def test_overrides_need_prompt_on_launch(api, template):
    detail = api("POST", f"/templates/{template()}/launch", {"limit": "alpha"}, 422)["detail"]
    assert "limit" in detail


def test_failure_is_reported(api, template):
    job = api.launch(template("fail.yml"))
    assert job["status"] == "failed" and job["recap"]["alpha"]["failed"] == 1


SURVEY = [
    {"variable": "text", "label": "Text", "type": "text"},
    {"variable": "count", "label": "Count", "type": "integer", "min": 1, "max": 5},
    {"variable": "ratio", "label": "Ratio", "type": "float", "default": 1.5},
    {"variable": "flag", "label": "Flag", "type": "boolean"},
    {"variable": "picks", "label": "Picks", "type": "multichoice", "choices": ["a", "b", "c"]},
    {"variable": "secret", "label": "Secret", "type": "password"},
]
ANSWERS = {
    "text": "{{ not_a_template }}",
    "count": "3",
    "flag": True,
    "picks": ["a", "b"],
    "secret": "pa{{ss}}'\"%#x",
}


def test_survey_types_and_password_hiding(api, template):
    made = template("types.yml", survey=SURVEY)
    job = api.launch(made, answers=ANSWERS)
    output = api.output(job["id"])
    assert job["status"] == "success", output
    assert ANSWERS["secret"] not in output and "leak ••••" in output
    assert job["variables"]["secret"] == "••••••••" and job["variables"]["count"] == 3
    assert not (config.JOBS_DIR / str(job["id"]) / "tmp").exists()

    for bad in (
        {"count": 9},
        {"count": "1.5"},
        {"flag": "maybe"},
        {"picks": ["z"]},
        {"text": ""},
        {"nope": 1},
    ):
        api("POST", f"/templates/{made}/launch", {"answers": {**ANSWERS, **bad}}, 422)


def test_optional_answer_is_left_out():
    question = {"variable": "a", "label": "A", "type": "text", "required": False, "default": None}
    assert check_answers([question], {}) == {}
    question["default"] = "d"
    assert check_answers([question], {}) == {"a": "d"}
    assert check_answers([question], {"a": ""}) == {}  # cleared on purpose


def test_vault_credential(api, base, template, repo, tmp_path):
    (tmp_path / "pass").write_text("open sesame")
    encrypt = [
        config.tool("ansible-vault"),
        "encrypt_string",
        "--vault-password-file",
        str(tmp_path / "pass"),
    ]
    secret = subprocess.run([*encrypt, "treasure", "--name", "from_vault"], capture_output=True, text=True)
    (repo / "secret.yml").write_text(secret.stdout)
    git(repo, "add", ".")
    git(repo, "commit", "-m", "vault")
    vault = api("POST", "/credentials", {
        "name": "Vault", "kind": "vault", "secrets": {"vault_password": "open sesame"},
    })  # fmt: skip
    # The commit above is only visible because the project updates on launch.
    job = api.launch(template("vault.yml", credential_ids=[vault["id"]]))
    # New versions of Ansible redact vaulted values themselves, so the playbook prints the length.
    assert "FROM-VAULT 8" in api.output(job["id"])


def test_project_role_and_private_key_with_passphrase(api, template):
    key = ed25519.Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.OpenSSH,
        serialization.BestAvailableEncryption(b"sesame"),
    )
    body = {"name": "Key", "kind": "machine", "secrets": {"private_key": key.decode()}}
    assert "passphrase" in api("POST", "/credentials", body, 422)["detail"]
    body["secrets"]["passphrase"] = "sesame"
    credential = api("POST", "/credentials", body)
    job = api.launch(template("role.yml", credential_ids=[credential["id"]]))
    assert job["status"] == "success" and "FROM-ROLE" in api.output(job["id"])


def test_local_project_with_galaxy_collection(api, base, tmp_path):
    """Builds a real collection and installs it through requirements.yml, without the network."""
    source = tmp_path / "src/demo/greet"
    (source / "roles/hi/tasks").mkdir(parents=True)
    (source / "galaxy.yml").write_text(
        "namespace: demo\nname: greet\nversion: 1.0.0\nreadme: README.md\nauthors: [t]\n"
    )
    (source / "README.md").write_text("x")
    (source / "roles/hi/tasks/main.yml").write_text("- ansible.builtin.debug: {msg: FROM-GALAXY}\n")
    subprocess.run([config.tool("ansible-galaxy"), "collection", "build", "--output-path", str(tmp_path)],
                   cwd=source, check=True, capture_output=True)  # fmt: skip
    folder = tmp_path / "local"
    folder.mkdir()
    (folder / "site.yml").write_text("- hosts: all\n  gather_facts: false\n  roles: [demo.greet.hi]\n")
    (folder / "requirements.yml").write_text(
        f"collections:\n  - name: {tmp_path}/demo-greet-1.0.0.tar.gz\n    type: file\n"
    )
    project = api("POST", "/projects", {"name": "Local", "source": "local", "local_path": str(folder)})
    made = api(
        "POST", "/templates", {**base, "name": "Galaxy", "project_id": project["id"], "playbook": "site.yml"}
    )
    first = api.launch(made["id"])
    output = api.output(first["id"])
    assert first["status"] == "success", output
    assert "Installing Galaxy requirements" in output and "FROM-GALAXY" in output
    assert "already installed" in api.output(api.launch(made["id"])["id"])


def test_cancel_and_one_at_a_time(api, template):
    made = template("slow.yml")
    first = api("POST", f"/templates/{made}/launch", {})
    second = api("POST", f"/templates/{made}/launch", {})
    assert (first["status"], second["status"]) == ("running", "queued")
    while "TASK" not in api.output(first["id"]):
        time.sleep(0.1)
    api("DELETE", f"/jobs/{first['id']}", status=409)
    api("POST", f"/jobs/{second['id']}/cancel")
    api("POST", f"/jobs/{first['id']}/cancel")
    assert api.wait(first["id"], 15)["status"] == "cancelled"
    assert api.wait(second["id"], 5)["status"] == "cancelled"
    api("DELETE", f"/jobs/{first['id']}")


def step(name, template_id, *after, **extra):
    return {
        "id": name,
        "template_id": template_id,
        "after": [{"node": n, "on": on} for n, on in after],
        **extra,
    }


def test_workflow_branches(api, template):
    good, bad = template("ok.yml"), template("fail.yml")
    flow = api("POST", "/templates", {
        "kind": "workflow", "name": "Flow", "prompts": ["limit"],
        "survey": [{"variable": "who", "label": "Who", "type": "text"}],
        "nodes": [
            step("a", good),
            step("b", bad, ("a", "success")),
            step("rollback", good, ("b", "failure"), extra_vars="who: step"),
            step("never", good, ("b", "success")),
            step("cleanup", good, ("rollback", "always"), ("never", "always")),
        ],
    })  # fmt: skip
    job = api.launch(flow["id"], limit="alpha", answers={"who": "survey"})
    states = {k: v["status"] for k, v in job["node_states"].items()}
    assert states == {
        "a": "success",
        "b": "failed",
        "rollback": "success",
        "never": "skipped",
        "cleanup": "success",
    }
    assert job["status"] == "success"  # the failure had a rollback
    child = api("GET", f"/jobs/{job['node_states']['a']['job_id']}")
    assert set(child["recap"]) == {"alpha"} and "WHO=survey" in api.output(child["id"])
    assert job["id"] in [j["id"] for j in api("GET", "/jobs")] and child["id"] not in [
        j["id"] for j in api("GET", "/jobs")
    ]
    api("DELETE", f"/templates/{good}", status=409)


def test_workflow_unhandled_failure_and_cancel(api, template):
    flow = {
        "kind": "workflow",
        "name": "Fails",
        "nodes": [step("a", template("fail.yml")), step("b", template(), ("a", "success"))],
    }
    job = api.launch(api("POST", "/templates", flow)["id"])
    assert job["status"] == "failed" and job["node_states"]["b"]["status"] == "skipped"

    flow = {
        "kind": "workflow",
        "name": "Slow",
        "nodes": [step("a", template("slow.yml")), step("b", template(), ("a", "always"))],
    }
    job = api("POST", f"/templates/{api('POST', '/templates', flow)['id']}/launch", {})
    api("POST", f"/jobs/{job['id']}/cancel")
    job = api.wait(job["id"], 20)
    assert job["status"] == "cancelled" and job["node_states"]["b"]["status"] == "skipped"


def test_workflow_validation(api, template):
    needy = template(survey=[{"variable": "need", "label": "Need", "type": "text"}])
    flow = {"kind": "workflow", "name": "Bad", "nodes": [step("a", needy)]}
    assert "'need'" in api("POST", "/templates", flow, 422)["detail"]
    flow["nodes"] = [step("a", template(), ("b", "success")), step("b", template(), ("a", "success"))]
    assert "loop" in api("POST", "/templates", flow, 422)["detail"]


def test_schedules(api, template):
    made = template(prompts=["limit"], survey=[{"variable": "pw", "label": "PW", "type": "password"}])
    body = {"name": "Nightly", "template_id": made, "cron": "0 2 * * *", "timezone": "Europe/London"}
    assert "PW" in api("POST", "/schedules", body, 422)["detail"]
    body["options"] = {"limit": "beta", "answers": {"pw": "scheduled-secret"}}
    api("POST", "/schedules", {**body, "cron": "nope"}, 422)
    schedule = api("POST", "/schedules", body)
    assert schedule["hidden_answers"] == ["pw"] and "scheduled-secret" not in str(schedule)
    body["options"]["answers"] = {}
    api("PUT", f"/schedules/{schedule['id']}", body)  # keeps the stored password

    def make_due(minutes):
        with Session() as db:
            db.get(Schedule, schedule["id"]).next_run_at = now() - timedelta(minutes=minutes)
            db.commit()
        engine.run_due_schedules()
        return next(s for s in api("GET", "/schedules") if s["id"] == schedule["id"])

    assert "not running" in make_due(60)["last_result"]
    fired = make_due(1)
    job = api.wait(fired["last_job_id"])
    assert job["status"] == "success" and set(job["recap"]) == {"beta"}
    assert job["launched_by"] == "schedule: Nightly"
    assert fired["next_run_at"] > now().isoformat()


def test_restart_marks_running_jobs_failed(api, template):
    from runsheet.db import Job

    with Session() as db:
        job = Job(kind="job", name="lost", status="running", params={}, variables="")
        db.add(job)
        db.commit()
    engine._stop.set()
    engine.start()
    assert api("GET", f"/jobs/{job.id}")["error"].startswith("Runsheet was restarted")


def test_git_token_is_sent_but_not_stored(api):
    """A private repository: check the token arrives as a password and stays out of the logs."""
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.headers.get("Authorization"))
            self.send_response(401)
            self.send_header("WWW-Authenticate", 'Basic realm="x"')
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    token = api("POST", "/credentials", {"name": "PAT", "kind": "git", "secrets": {"token": "ghp_secret"}})
    url = f"http://127.0.0.1:{server.server_port}/a/b"
    made = api(
        "POST", "/projects", {"name": "Private", "source": "git", "url": url, "credential_id": token["id"]}
    )
    while (project := next(p for p in api("GET", "/projects") if p["id"] == made["id"]))[
        "status"
    ] == "syncing":
        time.sleep(0.05)
    server.shutdown()
    import base64

    assert "Basic " + base64.b64encode(b"x-access-token:ghp_secret").decode() in seen
    assert project["status"] == "failed" and "ghp_secret" not in project["log"]


def test_manual_inventory_uses_group_and_host_vars(api, template):
    made = api("POST", "/inventories", {
        "name": "Vars", "source": "manual", "variables": LOCAL, "group_vars": {"web": "who: group"},
    })  # fmt: skip
    hosts = f"/inventories/{made['id']}/hosts"
    api("POST", hosts, {"name": "one", "groups": ["web"]})
    api("POST", hosts, {"name": "two", "groups": ["web"], "variables": "who: host"})
    api("POST", hosts, {"name": "off", "enabled": False})
    api("POST", hosts, {"name": "one"}, 409)
    job = api.launch(template(prompts=["inventory_id"]), inventory_id=made["id"])
    output = api.output(job["id"])
    assert "HOST=one WHO=group" in output and "HOST=two WHO=host" in output and "off" not in job["recap"]
