# Runsheet

A small web UI and API for Ansible. It covers the everyday parts of AWX (projects, inventories,
credentials, job templates, surveys, workflows and schedules) as one Python service on one VM, with a
SQLite file for storage. No Docker, Kubernetes, message queue or runners.

## Install

You need a VM with systemd and Python 3.10 or newer, such as Ubuntu 22.04+, Debian 12+ or a recent
Fedora. From this folder:

```sh
sudo ./deploy/install.sh
```

It prints the address and the first password. Run the same command from a newer copy to upgrade.

| What | Where |
| --- | --- |
| Program and Ansible | `/opt/runsheet/venv` |
| Database, encryption key, project checkouts, job output | `/var/lib/runsheet/data` |
| Settings (port, parallel jobs, session length) | `/etc/runsheet.env` |
| Service log | `journalctl -u runsheet` |

**Back up** all of `/var/lib/runsheet/data`. Stored credentials can't be read without its `secret.key`.

**Forgotten password**:

```sh
sudo -u runsheet env HOME=/var/lib/runsheet RUNSHEET_DATA=/var/lib/runsheet/data \
  /opt/runsheet/venv/bin/runsheet set-password
```

**HTTPS**: Runsheet itself speaks plain HTTP, so passwords cross your network unencrypted unless you put
a reverse proxy in front. With [Caddy](https://caddyserver.com), the whole config is:

```
runsheet.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

Then set `RUNSHEET_HOST=127.0.0.1` so that the proxy is the only way in.

## How it works

- **Projects** are a GitHub repository (or any Git URL) or a folder on the server. Git projects update
  before each job unless you turn that off, and each job runs from its own copy.
- **Galaxy**: if a project has a `requirements.yml` (at the top, next to the playbook, or in
  `collections/` or `roles/`), its roles and collections are installed for that project before the job,
  and again whenever the file changes. The `ansible` package's bundled collections are always available.
  If a collection needs a Python library, install it with
  `sudo /opt/runsheet/venv/bin/pip install <library>`.
- **Inventories** are entered in the UI or read from a file in a project.
- **Prompt on launch** is a checkbox on each template field. **Surveys** add your own questions; answers
  become `extra_vars`. When several places set the same variable, the later one in this list wins:
  template, launch prompt, survey answer.
- **Workflows** run job templates as steps. A step waits for any number of others, each with a condition:
  it succeeded, it failed, or it ended either way (which includes being skipped). A step runs when all of
  its conditions hold and is skipped otherwise. A workflow fails if a step failed and nothing was set up
  to follow that failure. Its variables and survey answers go to every step.
- **Tabs** on the templates page are tags. A template can be in several.
- **Schedules** use a cron expression in a time zone you choose. A run is skipped if the last one from the
  same schedule is still going, or if the server was down at the time.
- **Secrets** are encrypted in the database, written to private files only while a job runs, and never
  returned by the API. Known passwords are blanked out of job output.
- **Host keys** are trusted the first time a host is seen, and refused if they change later. To accept a
  rebuilt host: `sudo -u runsheet ssh-keygen -f /var/lib/runsheet/.ssh/known_hosts -R <host>`.

Anyone who can sign in can run any playbook as the `runsheet` user, so treat the login like SSH access.

## API

Everything the UI does goes through the API. Create a token in Settings, then:

```sh
curl -X POST http://localhost:8080/api/templates/1/launch \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"limit": "web1", "answers": {"version": "1.4.2"}}'
```

Interactive docs are at `/api/docs` (the page loads its viewer from a CDN).

## Development

```sh
cd backend
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/runsheet set-password          # data goes in ./data
.venv/bin/runsheet serve                 # http://localhost:8080
.venv/bin/pytest && .venv/bin/ruff check .

cd frontend
npm install
npm run dev                              # http://localhost:5173, uses the server above
npm run build                            # writes into backend/runsheet/static
```

| File | What it does |
| --- | --- |
| `backend/runsheet/engine.py` | Job queue, running playbooks, workflows, scheduler |
| `backend/runsheet/launching.py` | Turns a template and launch options into a job |
| `backend/runsheet/projects.py` | Git sync, finding playbooks, Galaxy installs |
| `backend/runsheet/variables.py` | Surveys and extra variables |
| `backend/runsheet/db.py` | Tables and schema migrations |
| `backend/runsheet/api/` | HTTP endpoints |
| `frontend/src/pages/` | One file per screen; components are shadcn/ui style |

The accent colour is `--primary` in `frontend/src/index.css`.
