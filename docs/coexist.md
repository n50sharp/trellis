# Trellis beside your other services

Trellis runs next to the other services on your machine. It opens no host port of its own (it listens on its tailnet node and a local socket or pipe), and everything it creates starts with `trellis`: the `trellis-boot.service` / `TrellisBoot` service, the `trellis-a-<name>` agent users, the `/opt/trellis`, `/var/lib/trellis`, `/etc/trellis` folders (on Windows `C:\Program Files\Trellis` and `C:\ProgramData\Trellis`), the `trellis-overlord-<host>` and `trellis-m-<host>` tailnet names and the `tag:trellis-*` tags.

## List your other services

Put a `coexist.json` next to `core.toml` (`/etc/trellis/coexist.json`, `C:\ProgramData\Trellis\coexist.json`). Made-up example:

```json
{"neighbours": [
  {"name": "notes.example.test", "health_url": "http://127.0.0.1:8080/health"},
  {"name": "jobs.example.test", "unit": "jobs.service", "port": 9000},
  {"name": "sync.example.test", "unit": "sync.service", "user_unit": true}
]}
```

Every field except `name` is optional. `health_url` must answer 2xx within 3 seconds, `unit` must be active (a Windows service must be running; `user_unit` uses `systemctl --user`), and `port` must still be bound. No file means nothing is checked.

## Check

After an install, `trellisd doctor` prints a `coexist` check. It fails with the neighbour's name when one stopped, and when a Trellis identifier does not start with `trellis`.

Importing other agents' skills and memory comes later (PRD E34-S02, release 2).
