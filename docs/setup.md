# Trellis setup guide (for the owner)

> **Older page, kept for reference.** For version 1.4.7 read [INSTALL.md](INSTALL.md).

Plain steps to get the overlord and your machines running. Do this from a computer browser.

## 1. Start setup on the overlord (the Linux box)

```sh
sudo trellisd setup
```

It prints a one-time link. Open it in a browser on any of your devices that is on your tailnet. Opening it names you
as the owner and takes you to the first-run page. The link works once.

## 2. Add each machine

On the first-run page, pick **Linux** or **Windows**. The page shows an install line with a **Copy** button.

- **Linux** (Debian or Ubuntu, as root): paste the line into a terminal on that machine.
- **Windows**: paste the line into an administrator PowerShell on that machine.
  Trellis installs as a Windows **service** at a stable path and the installer is a **signed release**, so it keeps running
  after a reboot and after updates. Details: `docs/windows-permanent.md` (written by a later card, not in the tree yet).

The machine joins and appears on the page. Press **Approve** next to it. Then open the **mission page** (`/mission/`):
Mission, Live, Findings, Machines and Approvals are there.

## 3. Stop and Resume

The **Stop** button is on every operations page. Press it and confirm. The overlord stops itself and tells every
active machine to stop: running agents and browsers are killed and new launches are refused. The banner shows who
stopped it, when, and the result for each machine (an offline machine is listed with its error and is not retried).

Press **Resume** in the banner to clear the overlord and every machine. If a machine could not be reached, run
`sudo trellisd ctl stop --clear` on it (as an admin).

## 4. Doctor

Run `trellisd doctor` on a machine to check it. Each failing check prints a `fix:` line saying what to do:

| Check | Fix line means |
|---|---|
| disk | Free space so at least 2 GiB is available on the volume holding the Trellis state folder. |
| loopback | The machine cannot open a local port. On Windows error 10013 this is usually antivirus or a reserved port: add an antivirus exclusion for Trellis and release the reserved port with the command in the fix line. |
| clock | The clock is more than 5 minutes off the overlord. Sync it (NTP on Linux, `w32tm /resync` on Windows). |

Fix the problem, then run `trellisd doctor` again until it prints no fix lines.

## 5. Uninstall and check

- Linux: `sudo sh /tmp/trellis-install.sh --uninstall --purge`. Plain `--uninstall` keeps the state folder, so a
  later `--check` still reports it as left over. Add `--purge` to remove the state too; it then checks for you.
- Windows: `install.ps1 -Uninstall -Purge` (same rule: plain `-Uninstall` keeps the state).

Uninstall removes the service, the programs, the agent OS users and their home folders; `--purge` / `-Purge` also
removes the state. To check on its own, run `--check` (Linux) or `-Check` (Windows): it exits 0 when nothing is left
and 1 when it finds leftovers (it lists them). After a plain uninstall the kept state counts as a leftover, so only
expect exit 0 after a purge.

Running the overlord on Windows: see `docs/windows-overlord.md`.
