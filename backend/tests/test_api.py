from fastapi.testclient import TestClient

from runsheet.app import app


def test_everything_needs_a_login(client, api):
    stranger = TestClient(app)
    for path, methods in app.openapi()["paths"].items():
        if path in ("/api/login", "/api/logout"):
            continue
        for method in methods:
            url = path.replace("{", "").replace("}", "")
            for word in ("item_id", "job_id", "host_id", "token_id"):
                url = url.replace(word, "1")
            assert stranger.request(method, url, json={}).status_code == 401, (method, path)


def test_login_and_csrf_header(api):
    browser = TestClient(app)
    assert browser.post("/api/login", json={"username": "admin", "password": "no"}).status_code == 401
    assert browser.post("/api/login", json={"username": "admin", "password": "correct horse"}).is_success
    assert browser.get("/api/me").json() == {"username": "admin"}
    assert browser.post("/api/tags", json={"name": "x"}).status_code == 403  # no X-Requested-With


def test_api_token(api):
    created = api("POST", "/tokens", {"name": "ci"})
    script = TestClient(app, headers={"Authorization": f"Bearer {created['token']}"})
    assert script.get("/api/projects").is_success
    assert "token" not in api("GET", "/tokens")[0]
    api("DELETE", f"/tokens/{created['id']}")
    assert script.get("/api/projects").status_code == 401


def test_credentials_never_come_back(api):
    made = api("POST", "/credentials", {
        "name": "SSH", "kind": "machine", "inputs": {"username": "deploy"}, "secrets": {"password": "hunter22"},
    })  # fmt: skip
    assert made["stored"] == ["password"]
    assert "hunter22" not in str(api("GET", "/credentials"))
    body = {"name": "SSH", "kind": "machine", "secrets": {}}
    assert api("PUT", f"/credentials/{made['id']}", body)["stored"] == ["password"]
    body["secrets"] = {"password": ""}
    assert api("PUT", f"/credentials/{made['id']}", body)["stored"] == []
    body["secrets"] = {"private_key": "nonsense"}
    assert "private key" in api("PUT", f"/credentials/{made['id']}", body, 422)["detail"]
    api("DELETE", f"/credentials/{made['id']}")


def test_project_files_and_inventory_preview(api, base):
    files = api("GET", f"/projects/{base['project_id']}/files")
    assert files["playbooks"] == ["fail.yml", "ok.yml", "role.yml", "slow.yml", "types.yml", "vault.yml"]
    assert files["inventories"] == ["inventories/prod/hosts.ini"]
    made = api("POST", "/inventories", {
        "name": "From git", "source": "project", "project_id": base["project_id"], "path": files["inventories"][0],
    })  # fmt: skip
    assert api("GET", f"/inventories/{made['id']}/preview") == [
        {"name": "web1", "groups": ["web"]},
        {"name": "web2", "groups": ["web"]},
    ]
    escape = {**made, "path": "../../../../etc/passwd"}
    del escape["id"], escape["host_count"]
    api("PUT", f"/inventories/{made['id']}", escape)
    assert "outside" in api("GET", f"/inventories/{made['id']}/preview", status=422)["detail"]


def test_bad_project_urls(api):
    for url in ("ext::sh -c id", "--upload-pack=x", "https://user:token@github.com/a/b"):
        api("POST", "/projects", {"name": "bad", "source": "git", "url": url}, 422)


def test_things_in_use_cannot_be_deleted(api, base, template):
    template()
    assert "still used" in api("DELETE", f"/projects/{base['project_id']}", status=409)["detail"]
    assert "still used" in api("DELETE", f"/inventories/{base['inventory_id']}", status=409)["detail"]


def test_tags(api, template):
    one, two = api("POST", "/tags", {"name": "Web"}), api("POST", "/tags", {"name": "Prod"})
    made = template(tag_ids=[one["id"], two["id"]])
    api("PUT", "/tags/order", [two["id"], one["id"]])
    assert [t["name"] for t in api("GET", "/tags")] == ["Prod", "Web"]
    api("DELETE", f"/tags/{one['id']}")
    assert api("GET", f"/templates/{made}")["tag_ids"] == [two["id"]]


def test_unknown_api_path_is_json(client):
    assert client.get("/api/nope").json() == {"detail": "No such endpoint"}
