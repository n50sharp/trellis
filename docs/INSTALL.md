# Installing Kheira

For version 1.4.6. Set up the main machine first, then add the others one at a time.

> **How far this is tested (23 December 2026).** Upgrading existing Windows machines is done with these steps' own building
> blocks on every release. The Linux agent-part script was run on a clean Ubuntu 24.04, without joining a main machine.
> The Windows agent-part script is new: only its syntax was checked. A full install on a brand-new Windows computer
> with this page has not been done yet.

Contents: [Before you start](#1-before-you-start) · [Main machine](#2-the-main-machine-windows) ·
[First-time setup](#3-first-time-setup-in-the-browser) · [Add a machine](#4-add-another-machine) ·
[Browser add-on](#5-the-browser-add-on) · [Talk](#6-talk-voice-optional) · [Upgrade](#7-upgrade) ·
[Backup](#8-backup-and-restore) · [Remove](#9-remove-kheira) · [Problems](#10-when-something-goes-wrong)

## 1. Before you start

**The computers.** Windows 11 (64-bit Intel/AMD), or Ubuntu/Debian (64-bit Intel/AMD). You need an administrator account.
Install Tailscale on each one and sign in with the same account.

**The files.** From the [v1.4.6 release](https://github.com/n50sharp/trellis/releases/tag/v1.4.6) download
`kheira-1.4.6-release.zip` and unzip it, for example to `C:\kheira`. You get a folder `release-v1.4.6`. Also download
`windows-agent-part.ps1` (for Windows) and `linux-agent-part.sh` (for Linux) to the same place. They are in
[docs/install](install/) too.

**Tailscale rules**, once, at login.tailscale.com:

1. *Access controls*: add the `tagOwners` and `grants` blocks from
   [policy-template.hujson](../core/internal/netpolicy/policy-template.hujson). They let Kheira's machines reach the main
   machine and nothing else. If a rule still has `"src": ["*"]`, change it to `"autogroup:member"`, or the new machines
   can reach everything.
2. *DNS*: turn on MagicDNS and HTTPS certificates.
3. *Settings, Keys*: make two auth keys. One has the tag `tag:trellis-overlord` (for the main machine). The other has the
   tag `tag:trellis-pending` and is reusable (for every other machine). Treat both like passwords.

**The AI.** Have your provider key ready. For a Claude subscription, install Claude Code on each machine instead.

**Antivirus.** Some antivirus programs block parts of Kheira. Bitdefender has quarantined its desktop-control helper.
Add an exclusion for `C:\Program Files\Trellis` and `C:\ProgramData\Trellis` before you install.

> ### The 10-minute rule
> The installer puts the agent part on the computer but does not start it; the *agent part* script does. If the agent
> part is not running within 10 minutes of the install, Kheira withdraws it and refuses the same version afterwards.
> **Run the script straight after the installer.** If you were too late, see [Problems](#10-when-something-goes-wrong).

## 2. The main machine (Windows)

Open PowerShell with *Run as administrator*.

1. Save the `tag:trellis-overlord` key in a text file, for example `C:\kheira\authkey.txt`.
2. Install:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.4.6\get\install.ps1 -Overlord -From C:\kheira\release-v1.4.6 -AuthKeyFile C:\kheira\authkey.txt
   ```

   It checks every file, installs the Windows service `TrellisBoot` and prints a one-time link.
3. **Within 10 minutes**, start the agent part. Put your own Windows user name at the end:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\windows-agent-part.ps1 -Agent overlord -User YourWindowsName
   ```

   It ends with `Kheira agent part is running (overlord)`.
4. Delete `C:\kheira\authkey.txt`.

## 3. First-time setup in the browser

1. Open the one-time link on a device signed in to your Tailscale account. It makes **you** the owner. It works once and
   for 15 minutes. For a new one, run this as administrator:

   ```powershell
   & 'C:\Program Files\Trellis\bin\trellisd.exe' setup
   ```

2. **Welcome.** Name your assistant, pick the provider and model, and enter the key. For Claude choose *Claude Code
   (subscription)* and press *Sign in to Claude*: open the link, sign in, and paste the code back. Your own Claude sign-in
   on that computer does not count, because Kheira runs under its own Windows account.
3. **Mission.** Describe a first job in one sentence. You can change or delete it later.
4. **Team.** Save the `tag:trellis-pending` key, then [add a machine](#4-add-another-machine). *Finish setup* needs at
   least one invited machine.

From then on, open Kheira at `https://<main machine>.<your tailnet>.ts.net:4443/mission/`. Use the `https` address: the
microphone does not work without it. There is no password. Kheira recognises you by your Tailscale sign-in and refuses
everyone else.

## 4. Add another machine

On the main machine's **Team** page press **Add machine**, name it and press **Send request**. You get an install line. It is shown once
and expires, so use it straight away.

### Windows

1. Paste the line into an *administrator* PowerShell on the new machine.
2. **Within 10 minutes**, run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\windows-agent-part.ps1 -Agent missioner -User YourWindowsName
   ```

### Ubuntu or Debian

1. Install the system packages first, so they do not use up the 10 minutes:

   ```sh
   sudo sh linux-agent-part.sh packages
   ```

2. Paste the install line into the terminal.
3. **Within 10 minutes**, run:

   ```sh
   sudo sh linux-agent-part.sh missioner
   ```

   This also downloads the browser the agents use. It ends with `Kheira agent part is running (missioner)`.

### On both

1. If the installer says *quarantined*, or the Team page shows *Joined - approve*, approve the machine on the Team page.
2. Allow the machine to take work. On the **main machine**, as administrator:

   ```powershell
   & 'C:\Program Files\Trellis\bin\trellisd.exe' node list
   & 'C:\Program Files\Trellis\bin\trellisd.exe' node scope <id from the list> add work
   ```

3. On the new machine open `http://127.0.0.1:4480/mission/`, fill in its **Welcome** page and choose its model. Every
   machine makes its own calls to the AI provider, so each needs its own key or sign-in.

If Tailscale allows it, the machine's own page also opens from your other devices, through *Open ...'s Kheira* on the
Team page. More in [minion-remote-access.md](minion-remote-access.md).

## 5. The browser add-on

The add-on lets the agent work in tabs you already have open and are signed in to. It works in Chrome and Edge.

1. In Kheira open **Settings** (the gear), **Connect my browser...**, download the add-on and unzip it to a folder you will keep.
2. Open `chrome://extensions` (Edge: `edge://extensions`), turn on *Developer mode*, choose *Load unpacked* and pick the folder.
3. Open the add-on's side panel, enter the *node address* and the *ticket* from step 1 and press **Connect**. A ticket
   lasts only seconds; press *New ticket* for another.
4. Open the tab you want to share and press **Attach this tab**. Only attached tabs are shared.

After a Kheira upgrade, download the add-on again, replace the folder's contents and reload it on the extensions page.

## 6. Talk (voice, optional)

The Talk button appears only when the voice files are on that machine. They are a separate download, not part of the release.

1. On Linux, in this repository, run `bash scripts/voice-pack.sh voice-pack.tar.gz`.
2. Unpack it into the voice folder:

   ```powershell
   mkdir C:\ProgramData\Trellis\auxstate\voice
   tar -xzf voice-pack.tar.gz -C C:\ProgramData\Trellis\auxstate\voice
   ```

   On Linux the folder is `/var/lib/trellis/aux/state/voice`.

More in [voice.md](voice.md).

## 7. Upgrade

Running work stops during an upgrade. Make a [backup](#8-backup-and-restore) first. Your missions, keys, skills and
settings are kept. Upgrade the main machine first. In the commands, replace the folder with the new version's.

**Main machine (Windows)**, in an administrator PowerShell. The agent part must start again within 10 minutes, so paste
the block as a whole:

```powershell
$new = 'C:\kheira\release-v1.4.6'
Stop-ScheduledTask TrellisAux
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'aux-run|ProgramData.Trellis' -and $_.Name -in 'cmd.exe','node.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
powershell -NoProfile -ExecutionPolicy Bypass -File "$new\get\install.ps1" -Overlord -From $new
Start-ScheduledTask TrellisAux
```

Ignore the setup link it prints.

**Another Windows machine**, in an administrator PowerShell:

```powershell
$new = 'C:\kheira\release-v1.4.6'
$t = 'C:\Program Files\Trellis\bin'
Stop-ScheduledTask TrellisAux
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'aux-run|ProgramData.Trellis' -and $_.Name -in 'cmd.exe','node.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Stop-Service TrellisBoot -Force
Copy-Item "$new\windows-amd64\trellisd.exe", "$new\windows-amd64\trellis-boot.exe" $t -Force
& "$t\trellisd.exe" ctl stage "$new\aux-windows-amd64.tar" "$new\aux-windows-amd64.sig.json" --activate --state-dir C:\ProgramData\Trellis\core --owner-keys "$new\owner-keys.json"
Start-Service TrellisBoot
Start-ScheduledTask TrellisAux
```

**Ubuntu or Debian**, inside the new release folder:

```sh
sudo systemctl stop trellis-aux trellis-boot
sudo dpkg -i --force-confold trellis_*_amd64.deb
sudo systemctl stop trellis-boot
sudo /opt/trellis/bin/trellisd ctl stage aux-linux-amd64.tar aux-linux-amd64.sig.json --activate --owner-keys owner-keys.json
sudo systemctl start trellis-boot trellis-aux
```

**Check it.** The page shows the new version number. For the first 10 minutes the new agent part is on trial. If it does
not run properly, Kheira goes back to the previous one by itself. Do not restart Kheira during that time.

## 8. Backup and restore

Kheira backs itself up every day at 03:00 and keeps the last seven, but **only after you make an owner key**. Run this
once on the main machine, as administrator:

```powershell
$t = 'C:\Program Files\Trellis\bin\trellisd.exe'
& $t backup init-key --out C:\kheira\owner.key
```

**Move `owner.key` to a password manager or another computer.** Backups open only with that file. Without it they are
useless.

To use the same key on another machine, copy `C:\ProgramData\Trellis\core\backup\owner.pub` there (it is not secret) and
run `trellisd backup set-key <file>` on it.

```powershell
& $t backup run                       # back up now
& $t backup verify <backup folder>    # check one
```

Backups go to `C:\ProgramData\Trellis\backup` (Linux: `/var/lib/trellis/backup`). That is the same disk, so copy them
elsewhere too.

**Check that your skills are in it.** A backup should hold `aux\config` and `aux\state` with files in them. On a Windows
machine set up before this page existed, Kheira may be looking in the wrong place. The fix is to run these two lines as
administrator and restart the computer:

```powershell
[Environment]::SetEnvironmentVariable('TRELLIS_AUX_CONFIG', 'C:\ProgramData\Trellis\auxconf', 'Machine')
[Environment]::SetEnvironmentVariable('TRELLIS_AUX_STATE', 'C:\ProgramData\Trellis\auxstate', 'Machine')
```

**Restore** on a fresh install, with Kheira stopped (`TrellisAux` and `TrellisBoot`):

```powershell
& $t restore <backup folder> --owner-key C:\kheira\owner.key --bump-epoch
```

`--bump-epoch` is for the main machine only: it tells the others to follow the restored one. Start Kheira again afterwards.

## 9. Remove Kheira

Without *purge*, your data stays for a later install. With it, missions, keys, skills and backups in the Kheira folder
are deleted for good.

**Windows**, as administrator:

```powershell
Stop-ScheduledTask TrellisAux; Unregister-ScheduledTask TrellisAux -Confirm:$false
powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.4.6\get\install.ps1 -Uninstall          # add -Purge to delete the data too
```

**Linux**, inside the release folder:

```sh
sudo systemctl disable --now trellis-aux
sudo rm -f /etc/systemd/system/trellis-aux.service /usr/local/sbin/trellis-aux-run
sudo sh get/install.sh --uninstall          # add --purge to delete the data too
```

Also remove the machine in the Tailscale console.

## 10. When something goes wrong

| What you see | What to do |
|---|---|
| The one-time link or page does not open | Check that the agent part runs: `Get-ScheduledTask TrellisAux` says *Running*. Then make a new link with `trellisd setup`. |
| "no agent bundle is staged", or `is quarantined` | The 10 minutes ran out. On a **new** machine: uninstall with *purge*, get a new install line, and run the script straight away. On a machine with data, do not purge: install the next version instead. |
| The page says you are not allowed (403) | Open it on a device signed in to Tailscale with the owner's account. Devices with a Tailscale *tag* are refused. |
| The installer stops with "checksum mismatch" | A download is damaged. Nothing was installed. Download the files again. |
| The installer stops with "link is not up" | The machine cannot reach the main one. Check that Tailscale is on, that the key has not expired, and the access rules in step 1. |
| "lacks scope work", or a machine gets no tasks | Do the `node scope ... add work` step in [section 4](#4-add-another-machine). |
| Linux: `libatomic.so.1` missing | Run `sudo sh linux-agent-part.sh packages`. |
| Kheira cannot control desktop programs | Check your antivirus quarantine for `uia-helper.ps1`, restore it and add the exclusions. You must also be signed in to Windows. |
| "Claude is not signed in for Kheira" | Sign in from Kheira's Welcome page, not only in Claude Code. |

A health check that prints how to fix what it finds: `trellisd doctor` (as administrator).

Logs:

| | Windows (`C:\ProgramData\Trellis\logs`) | Linux |
|---|---|---|
| Core | `boot.log` | `journalctl -u trellis-boot` |
| Agent part | `trellis-aux.log` | `/var/log/trellis/aux.log` |

There is also an install without administrator rights ([install-user-level.md](install-user-level.md)). The agent-part
scripts on this page do not cover it.
