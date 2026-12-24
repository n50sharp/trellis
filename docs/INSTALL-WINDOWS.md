# Installing Kheira on Windows

For version 1.4.7, on Windows 11 (64-bit Intel/AMD). This page sets up a **new group**: one main machine (the
*overlord*) and the machines that work for it (the *minions*). Do the main machine first and finish it before you start on
a minion.

> **How far this is tested (24 December 2026).** The download and unzip commands were run on Windows 11, and every file
> in the package matched its checksum. The installer itself is used for each upgrade of an existing machine. A first
> install on a brand-new computer has not been done yet, so check the line under each step before you go on.

> **Do not use `git clone` or the "Source code" download on Windows.** Up to version 1.4.7 the source has a folder called
> `aux`, a name Windows reserves, so git stops with `invalid path 'aux/...'`. From version 1.5.0 on the folder is called
> `auxiliary` and git accepts it. You do not need the source to install Kheira.

[1. Before you start](#1-before-you-start) · [2. Tailscale](#2-tailscale-once-for-the-group) ·
[3. Main machine](#3-the-main-machine) · [4. First-time setup](#4-first-time-setup-in-the-browser) ·
[5. Add a minion](#5-add-a-minion) · [6. Check it](#6-check-that-it-works) · [7. Problems](#7-when-something-goes-wrong)

## 1. Before you start

You need:

- a Windows account that may *Run as administrator*, on each computer
- a Tailscale account for the group (step 2)
- for **each** computer, a key for an AI provider, or Claude Code installed and a Claude subscription.
  Kheira runs its own checked copy of Claude Code, in `C:\Program Files\Trellis\claude`. It makes the copy by itself and looks
  once a day for a newer version, so you update Claude Code as usual

**One main machine for each Tailscale network.** If you already have a Kheira group and want a second, separate one, use a
different Tailscale account for it. A new main machine that finds another group on its network refuses to start.

**Antivirus.** Some programs block parts of Kheira. Add an exclusion for `C:\Program Files\Trellis` and
`C:\ProgramData\Trellis` before you install.

Kheira's programs and folders still carry its earlier name, **Trellis**.

## 2. Tailscale, once for the group

1. Install Tailscale on every computer of the group and sign in with the group's account.
2. Go to login.tailscale.com with the same account and open **Access controls**. On a new account, replace the whole text
   with [this template](../core/internal/netpolicy/policy-template.hujson) and save. On an account you already use, add only
   its `tagOwners` and `grants` blocks, and change any rule that has `"src": ["*"]` to `"autogroup:member"`.
3. Open **DNS** and turn on *MagicDNS* and *HTTPS certificates*.
4. Open **Settings, Keys** and make two auth keys. Treat both like passwords.

   | Key | Tag | Reusable | Used for |
   |---|---|---|---|
   | overlord key | `tag:trellis-overlord` | no | the main machine, in step 3 |
   | minion key | `tag:trellis-pending` | yes | every minion, in step 4 |

## 3. The main machine

Right-click the Start button, choose **Terminal (Admin)** and use that one window for all of step 3. The lines are for
PowerShell.

**3.1 Download and unzip.** About 375 MB.

```powershell
New-Item -ItemType Directory -Force C:\kheira | Out-Null
Set-Location C:\kheira
$ProgressPreference = 'SilentlyContinue'
$url = 'https://github.com/n50sharp/trellis/releases/download/v1.4.7'
Invoke-WebRequest -UseBasicParsing "$url/kheira-1.4.7-release.zip" -OutFile kheira-1.4.7-release.zip
Expand-Archive kheira-1.4.7-release.zip -DestinationPath C:\kheira -Force
Test-Path C:\kheira\release-v1.4.7\get\install.ps1
```

*Check:* the last line prints `True`.

**3.2 Save the overlord key.** Notepad opens. Paste the key, save and close.

```powershell
notepad C:\kheira\authkey.txt
```

**3.3 Install.** This installs Kheira and starts the agent part in one step.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.4.7\get\install.ps1 -Overlord -From C:\kheira\release-v1.4.7 -AuthKeyFile C:\kheira\authkey.txt
```

*Check:* it prints `the agent part is running (overlord)` and ends with `overlord installed; open the link above to finish setup`. Keep the link for step 4 and show it to nobody: whoever opens it first becomes the owner.

Desktop control uses the name of the Windows user who is signed in now. If you opened the window with a different administrator account, add `-DesktopUser <name>` with the name of the user who normally sits at this computer.

**3.4 Delete the key file.**

```powershell
Remove-Item C:\kheira\authkey.txt
```

## 4. First-time setup in the browser

1. Open the one-time link **on the main machine**. It works once, for 15 minutes. For a new one:

   ```powershell
   & 'C:\Program Files\Trellis\bin\trellisd.exe' setup
   ```

2. **Welcome.** Name your assistant, pick the provider and model, and enter the key. For a Claude subscription choose
   *Claude Code (subscription)*, press *Sign in to Claude*, sign in and paste the code back.
3. **Mission.** Describe a first job in one sentence. You can change or delete it later.
4. **Team.** Save the minion key from step 2. *Finish setup* needs at least one invited machine, so go on with step 5.

From then on Kheira is at `https://<main machine>.<your tailnet>.ts.net:4443/mission/`. The Tailscale console lists the
main machine under a name that starts with `trellis-overlord-`. Any device signed in to the group's Tailscale account as
the owner can open the page.

## 5. Add a minion

**5.1 On the main machine's page**, open **Team**, press **Add machine**, name it and press **Send request**. Copy the
install line. It is shown once and expires, so do the next steps straight away.

**5.2 On the minion**, open **Terminal (Admin)** and paste the install line. It fetches everything from the main machine, installs Kheira and starts the agent part.

*Check:* it prints `the agent part is running (missioner)` and ends with `joined realm ...: link up`, or `quarantined`. Both are fine here. If you opened the window with a different administrator account, add `-DesktopUser <name>` with the name of the user who normally sits at this computer.

**5.3 On the main machine**, approve the minion on the **Team** page if it asks. Then allow it to take work. The first
line lists the machines; put the minion's id from that list in place of `ID` in the second:

```powershell
& 'C:\Program Files\Trellis\bin\trellisd.exe' node list
& 'C:\Program Files\Trellis\bin\trellisd.exe' node scope ID add work
```

**5.4 On the minion**, open `http://127.0.0.1:4480/mission/`, fill in its **Welcome** page and choose its model.

## 6. Check that it works

- On the main machine's page, ask the chat: *"Reply with just the word OK."* It should answer.
- **Team** shows the minion as online.
- On each computer, this prints `Running` twice:

  ```powershell
  (Get-Service TrellisBoot).Status; (Get-ScheduledTask TrellisAux).State
  ```

Next: the [quick guide](QUICK-GUIDE.md), the [browser add-on](INSTALL.md#5-the-browser-add-on) and, before you rely on
Kheira, the [backup key](INSTALL.md#8-backup-and-restore). [Upgrade](INSTALL.md#7-upgrade) and
[remove](INSTALL.md#9-remove-kheira) are in the general guide.

## 7. When something goes wrong

| What you see | What to do |
|---|---|
| `error: invalid path 'aux/...'` from git | You are downloading the source code of version 1.4.7 or older. Delete that folder and start at step 3.1. |
| `the agent part cannot be installed, nothing was changed: ...` | An agent-part file is missing or failed its checksum. Nothing was changed on the computer. Download or copy the release files again and repeat step 3.1. |
| `the agent part in these files is version ..., older than the installed ...; nothing was changed` | You are installing an older version over a newer one. Use a release folder at least as new as the installed version. |
| `the desktop user '...' is no account on this machine; nothing was changed` (or `has a character that cannot be used`) | Run the installer again with `-DesktopUser <name>`, using the Windows user name of the person who sits at that computer. |
| `...\aux-run.cmd starts the agent part in a way this installer does not know; nothing was changed` | `aux-run.cmd` was edited by hand in a way the installer cannot update. Rename `C:\ProgramData\Trellis\aux-run.cmd`, run the installer again, and copy any custom lines back into the new file. |
| `the agent part was not installed: ...` | Putting in the agent part failed after stopping Kheira (the installer started any earlier service and task again). Read the reason inside the message, fix it and run the installer again. |
| `Kheira is installed, but the agent part did not start` (or `is not ready after 120s`) | Check the printed last lines of `C:\ProgramData\Trellis\logs\trellis-aux.log` and the antivirus exclusions in step 1, then run the installer again. |
| The page or link does not open | Run the two-line check in step 6. If both run, make a new link with `trellisd.exe setup`. |
| `another realm's overlord is on this tailnet` in `boot.log` | Another Kheira group uses the same Tailscale account. Use a separate account for this group. |
| 403, or "not allowed" | Open the page on a device signed in to the group's Tailscale account as the owner. |
| `checksum mismatch` | A download is damaged. Nothing was installed. Repeat step 3.1. |
| `the link is not up` on a minion | It cannot reach the main machine. Check that Tailscale is on, the minion key has not expired, and the rules in step 2. |
| The minion is online but gets no work | Do step 5.3. |
| "Kheira has not made its own copy of it yet", or "cannot use the Claude Code on this machine" | Wait a few minutes. If it stays, `boot.log` has a line with the reason: search it for `not taken over`. Kheira takes only a Claude Code that is signed by Anthropic, PBC. Install the newest Claude Code; Kheira tries it within a few minutes. |
| Kheira cannot control desktop programs | Look for `uia-helper.ps1` in the antivirus quarantine, restore it and add the exclusions from step 1. Someone must be signed in to Windows. |

Logs are in `C:\ProgramData\Trellis\logs`: `boot.log` for the core, `trellis-aux.log` for the agent part.

**Start again on a new computer.** This deletes everything Kheira stored there. Never use it on a machine whose data you
want to keep.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.4.7\get\install.ps1 -Uninstall -Purge
```

On a minion without the release folder, download it first with step 3.1. Also remove the computer in the Tailscale
console, and make a new overlord key if you are setting up the main machine again.
