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

> **No Tailscale?** From version 1.5.0 a group can be on a plain home or office network instead. Read
> [part 8, On a local network](#8-on-a-local-network-without-tailscale) **before** step 1. A group that uses Tailscale
> stays as it is: there is nothing to redo.

[1. Before you start](#1-before-you-start) · [2. Tailscale](#2-tailscale-once-for-the-group) ·
[3. Main machine](#3-the-main-machine) · [4. First-time setup](#4-first-time-setup-in-the-browser) ·
[5. Add a minion](#5-add-a-minion) · [6. Check it](#6-check-that-it-works) · [7. Problems](#7-when-something-goes-wrong) ·
[8. Local network](#8-on-a-local-network-without-tailscale)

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

From version 1.5.0 on, the settings files under `C:\ProgramData\Trellis` can only be changed from an editor started as
Administrator.

**Start again on a new computer.** This deletes everything Kheira stored there. Never use it on a machine whose data you
want to keep.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.4.7\get\install.ps1 -Uninstall -Purge
```

On a minion without the release folder, download it first with step 3.1. Also remove the computer in the Tailscale
console, and make a new overlord key if you are setting up the main machine again.

## 8. On a local network, without Tailscale

New in version 1.5.0. **1.5.0 is not published yet** when this is written, and the download lines of step 3.1 fetch 1.4.7,
which cannot do this. You need the release folder of 1.5.0 or later; below it is written as `C:\kheira\release-v1.5.0`.

> **How far this part is tested (25 December 2026).** It was written from the program itself: the messages below are
> copied from it. Nobody has set up a local group on real computers or phones yet. The list of what is still to be tried
> is [the local network test list](v1.5.0/local-network-test-checklist.md).

The words used here: the **main machine** is the first computer (the overlord). A **machine** is a computer that does
work (a minion). A **device** is a browser you use, on a PC or a phone.

### 8.1 When to choose it

Choose a local network when **all** your machines are in one home or office network. You need no account. Kheira cannot
be reached from outside that network. Choose Tailscale (parts 2 to 6) when any machine or device must reach Kheira from
somewhere else.

A local group in 1.5.0 does **not** have:

- a machine outside the network;
- Tailscale machines and local machines together in one group;
- changing the kind of a group after it is set up, in either direction (to change, start a new group);
- a minion's own page from another device (use **Operate** on the main machine);
- *Connect my browser* (it says `Connect my browser is not available in a group on a local network yet.`);
- a password (devices are approved one by one);
- a Linux machine.

Two things to know first:

- Anybody on your network can see that a Kheira is there, but cannot open it.
- Your AI provider is still reached over the internet, as before.

### 8.2 Before you start

Do [part 1](#1-before-you-start), except the Tailscale account. Skip part 2. In addition:

- The main machine's window must be **Terminal (Admin)**. A local main machine cannot be installed for one user only.
- Windows must treat the network as **Private** (or a work domain), not Public: *Settings > Network & internet*, choose the
  connection, then *Private network*. Kheira never changes this setting itself.
- Ports 4443 and 4222 must be free on the main machine.
- **Reserve the main machine's address in your router**, so that it does not change.

### 8.3 The main machine

Do step 3.1 with the 1.5.0 files. There is **no auth key**: skip steps 3.2 and 3.4. Install with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.5.0\get\install.ps1 -Overlord -From C:\kheira\release-v1.5.0
```

It asks one question:

```text
How will your machines reach this main machine?

  1  Tailscale       Machines can be anywhere. Needs a Tailscale account.
  2  Local network   Machines in the same home or office network.
                     No account. Machines talk to each other only on
                     your own network.

Type 1 or 2 and press Enter [1]
```

Type `2` and press Enter. **Enter alone means Tailscale.** To skip the question, add `-Network local` to the line.

If the computer has one private address, it prints `trellis install: using <address> (<adapter>), network <range>`. If
it has several, it lists them and asks `Which one do your other machines use? [1]`. Kheira then answers only to
computers in that range. A script that cannot answer adds `-Address <address>`.

*Check:* near the end it prints lines like these (your numbers will differ):

```text
trellis install: firewall: 2 rules added, private networks only
                 (Kheira pages 4443, Kheira machines 4222, from 192.168.1.0/24)
trellis install: this machine now trusts Kheira's own certificate
                 (removed again by install.ps1 -Uninstall)
trellis install: main machine installed. Connection: local network
```

### 8.4 The first link, on the main machine itself

The installer then prints this (`mainpc` and `192.168.1.20` are examples):

```text
  Open this link in a browser on THIS machine to become the owner.
  It works once and for 15 minutes.

    https://mainpc.local:4443/setup/claim?t=<a long code>

  Kheira's address for your other devices:

    https://mainpc.local:4443
    if a device does not find that name: https://192.168.1.20:4443

  Other devices show a warning until they trust Kheira's certificate.
  Before you continue there, compare the fingerprint the browser shows
  with this one (it is also under Team > Your devices > Add a device):

    <16 groups of 4 letters and digits, on two lines>

  A new owner link at any time (as Administrator, on this machine):
    trellisd setup
```

Open the link **on the main machine**, in Edge or Chrome. Show it to nobody: whoever opens it first is the owner. You
should see no warning, and a page that says *This browser is now signed in*. Press **Continue** and do
[part 4](#4-first-time-setup-in-the-browser) from step 2. In part 4 there is no minion key to save: go on with 8.7.

Use the link exactly as printed. `https://localhost:4443` and `https://127.0.0.1:4443` are refused.

Where this page, or a Kheira page, says `trellisd ...`, type the whole line in PowerShell as Administrator, because
Windows does not find `trellisd` by itself:

```powershell
& 'C:\Program Files\Trellis\bin\trellisd.exe' setup
```

### 8.5 The address: by name and by number

Kheira has two addresses:

- **By name**, `https://<computer name>.local:4443`. Use this one. A device that opened Kheira by name stays signed in
  when the main machine gets a new number.
- **By number**, `https://192.168.1.20:4443`. For a device that does not find the name.

The name is announced by Windows itself, not by Kheira. Some devices may not find it: some Android phones (older than
Android 12, and some makers' browsers), and any device on a network whose router keeps Wi-Fi devices apart from each
other (often a guest Wi-Fi). The browser then says that the site cannot be found: use the number.

If the main machine does not announce a name at all, the installer says so and gives the number only:

```text
    https://192.168.1.20:4443
    (this machine does not announce its name on the network. If its
     address changes, your devices sign in again with a new code.
     Reserve the address in your router.)
```

### 8.6 The warning and the fingerprint

A private network cannot get a public certificate, so Kheira makes its own. A device that does not trust it yet shows a
warning page. **Before you continue past the warning, compare the fingerprint** the browser shows with the one Kheira
gave you: in the installer's last lines, or on a signed-in device under **Team > Your devices > Add a device**, or
**Team > Connection > Details**. If they differ, stop and do not type the code.

Where the browser shows it (as the makers describe it; not tried on a real device):

| Device | What to press |
|---|---|
| Windows (Edge, Chrome) | *Not secure* in the address bar, then the line about the certificate. The window that opens shows the SHA-256 fingerprint. |
| iPhone, iPad (Safari) | *Show Details*, then *view the certificate*. The fingerprints are at the end of the details. |
| Android (Chrome) | The warning sign in the address bar, then *Details*, then *Certificate information*. |

The fingerprint changes when Kheira renews the certificate, so always compare with the one shown now.

### 8.7 Add a machine

1. On the main machine's page open **Team**, press **Add machine** and name it. Copy the install line. It works once and
   expires.
2. On the new computer, **on the same network**, open **Terminal (Admin)** and paste the line.

*Check:* it ends with `trellis install: joined: this machine is connected to <main machine>`. Then do steps 5.3 and 5.4.
No auth key and no Tailscale are needed on that computer.

If it ends differently:

| It says | What to do |
|---|---|
| `cannot reach the main machine at <address> (<name>).` | Check that the main machine is on, that both computers are on the same network (a guest Wi-Fi does not count) and that the main machine's firewall lets this one in. Kheira keeps trying. If the main machine has a new address, see 8.10. |
| `the main machine <name> (<address>) did not let this machine in (...)` | The line was used before or is too old. Make a new one on the Team page. |

A Linux machine cannot join in this version: Team says `A Linux machine cannot join a group on a local network in this
version of Kheira.`

A minion's own page stays on that computer: sit at it and open `http://127.0.0.1:4480`. From your other devices use
**Operate**.

### 8.8 Add a device (a second PC or a phone)

1. On a device that is signed in: **Team > Your devices > Add a device**. It shows a code of 8 letters and digits.
2. On the new device, on the same network, open `https://<computer name>.local:4443` (or the address by number).
3. At the warning, compare the fingerprint (8.6), then continue.
4. Type the code and press **Sign in**.

A code works once and for 10 minutes, and stops after 5 wrong tries. For a new one press **New code**.

**Your devices** lists every browser that may open Kheira. **Remove** signs that one out at once, also the pages it has
open. A device that is not used for 90 days is signed out by itself. At most 20 are kept; a new one then replaces the one
used longest ago.

### 8.9 Stop the warning: the certificate steps

Do this once on each device except the main machine. On the sign-in page press **Stop the browser's warning on this
device**; on a device that is already signed in: **Team > Connection > Details > Stop the browser's warning on a device**.
Then press **Get the certificate**; a file called `kheira-certificate.crt` is saved.

You can skip this: Kheira works, but the warning comes back from time to time, and **Talk** (the microphone) may not work
on a phone. A device that trusts this certificate trusts it only for web pages at this main machine's names and at
addresses of your own network.

**These steps are as the makers describe them. None has been tried on a real device yet.** Menu names differ between
versions and phone makers.

**Windows**

1. Open the file. Press **Install Certificate**, then **Current User**, then *Next*.
2. Choose **Place all certificates in the following store**, press *Browse* and pick **Trusted Root Certification
   Authorities**. *Next*, *Finish*.
3. Windows asks once more and shows a **thumbprint**. It must be the same as the one on the Kheira page. Press **Yes**
   only if it is. (This is a second, different number: it belongs to the file, not to the browser's warning.)
4. Close the browser and open Kheira again. Edge and Chrome show no warning now. Firefox may need its own step:
   *Settings > Privacy & Security > Certificates > View Certificates… > Authorities > Import…*, pick the file, tick
   *Trust this CA to identify websites*.

**iPhone, iPad** (use Safari; there are two places to confirm, and the second is easy to miss)

1. Press **Get the certificate**, then **Allow**. Go on within 8 minutes, or the phone forgets the download.
2. **Settings**: press **Profile Downloaded** at the top, then **Install**, type your passcode, press **Install** again,
   then **Done**.
3. Still in Settings: **General > About > Certificate Trust Settings**. Switch on the line that starts with **Kheira**.
4. Open Kheira again in Safari.

To undo: *Settings > General > VPN & Device Management > Kheira > Remove Profile*.

**Android** (your phone needs a screen lock)

1. Press **Get the certificate**. The file is saved in Downloads. Opening it from the browser does not install it.
2. **Settings > Security & privacy > More security settings > Encryption & credentials > Install a certificate > CA
   certificate**. If you do not find it, search Settings for *certificate*.
3. Press **Install anyway** and pick `kheira-certificate.crt`.
4. Open Kheira again in Chrome. Android may keep a note *Network may be monitored*: that is this certificate.

To undo: the same menu *> Trusted credentials > User > Kheira > Remove*.

### 8.10 When the main machine's address changes

Your router may give the main machine a new number. **Inside the same range** (for example, still `192.168.1.…`):

- Kheira makes a new page certificate by itself. Devices that trust Kheira's certificate notice nothing.
- A device that opens Kheira **by name** stays signed in. A device that used the old number signs in again with a new code.
- Machines look the main machine up by name, usually within a minute. Team shows **Connection: local network · the address
  changed**.
- A machine whose own page says **Cannot reach the main machine** needs one line, on that machine, as Administrator:

  ```powershell
  & 'C:\Program Files\Trellis\bin\trellisd.exe' realm set-address 192.168.1.25
  ```

  It answers `main machine address set to 192.168.1.25 (no restart is needed; Kheira tries it within a minute)`.

A **different range** (a new router that gives `192.168.2.…` numbers) is 8.11.

### 8.11 When you rename the main machine or change its network range

Kheira's own certificate is made **once**, for the computer name and the network range of that day. It does not make a new
one by itself after a rename or a new range:

- after a **rename**, the new name does not match it. The number may go on working for a while: once Kheira renews its
  page certificate (a new address, or close to its end date) the number is refused too;
- after a **new range**, it may not vouch for the new addresses, so both the name and the number are refused.

You make a new one, and **every device must trust the new certificate**.

**These steps were not tried on a real computer or in a browser.** A test of the certificate code showed that the new name,
and the addresses of a new range, are refused, and that all four files of step 2 must go. The rest is read from the
program. All on the main machine, in **Terminal (Admin)**:

1. Only for a new range: open the settings and write the new range in the `[fleet]` part, for example
   `local_subnets = ["192.168.2.0/24"]`.

   ```powershell
   notepad C:\ProgramData\Trellis\config\core.toml
   ```

2. Delete these four files, and **no other file** (`link.key` in the same folder is how your machines know this main
   machine):

   ```powershell
   Remove-Item C:\ProgramData\Trellis\core\lan\ca.key, C:\ProgramData\Trellis\core\lan\ca.crt, C:\ProgramData\Trellis\core\lan\page.key, C:\ProgramData\Trellis\core\lan\page.crt
   ```

3. Run the installer again, with the line from 8.3. It asks no question. It starts Kheira again, sets the firewall rules to
   the range and makes this computer trust the new certificate.
4. Get a new owner link and the new fingerprint: `& 'C:\Program Files\Trellis\bin\trellisd.exe' setup`. After a rename the
   address by name is new, so sign in again here, and give your other devices new codes (8.8).
5. On every other device, remove the old certificate (the *To undo* lines in 8.9; on Windows: press Start, type
   `certmgr.msc`, open *Trusted Root Certification Authorities > Certificates*, delete **Kheira (old name)**), then do 8.9
   again.
6. On the main machine the old certificate stays in the list of trusted ones: press Start, type `certlm.msc` and delete
   the old **Kheira (…)** line in the same place. After a rename, `-Uninstall` does not find the old one.

Machines that are already joined keep working through the number. After a rename they still have the old name, so if
the number changes later they need `realm set-address` (8.10). After a new range they need it too, if they cannot find
the main machine by name.

### 8.12 The way back in

If no signed-in device is left, go to the main machine and run in **Terminal (Admin)**:

```powershell
& 'C:\Program Files\Trellis\bin\trellisd.exe' setup
```

It prints a new owner link (the block of 8.4, from *Open this link*). Missions, machines and settings stay as they are.

Lost a phone or a PC and want every device out? Add `--sign-out-all`. It says `Every device is signed out now.` and then
prints the new link.

If it says `Kheira is not running on this machine. Start it or restart the computer, then run trellisd setup again.`,
restart the computer and repeat.

### 8.13 When the installer stops

It stops before it changes anything.

| It says | What to do |
|---|---|
| `a main machine on a local network needs an Administrator window. Nothing was installed.` | Close the window, open PowerShell with *Run as administrator* and run the installer again. |
| `a main machine on a local network needs the system install.` | Run it again without `-Mode user`. |
| `Windows treats this network (...) as Public, so other devices cannot reach Kheira here.` | If it is your home or office network, mark it as private (8.2) and run the installer again. |
| `this machine has no address on a private network` | Connect the computer to your own network, or choose Tailscale. |
| `port 4443 on this machine is used by another program` (or 4222) | Stop that program and run the installer again. |
| `this group already uses Tailscale. A group cannot change to a local network in this version.` | Keep the group (run without `-Network`), or set up a local group on a computer that is in no group. |
| `this group already uses a local network. A group cannot change to Tailscale in this version.` | The same, the other way round. |

### 8.14 Remove Kheira

On a machine first, then on the main machine, open **Terminal (Admin)** and run the installer with `-Uninstall` (add
`-Purge` to delete what Kheira stored there too). In a normal window it leaves the service, the firewall rules and the
certificate in place:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\kheira\release-v1.5.0\get\install.ps1 -Uninstall -Purge
```

On the main machine this also removes the two firewall rules and the trusted certificate; `-Check` in place of
`-Uninstall -Purge` names what is left. To take one machine out of a group that goes on, first run on the main machine
`& 'C:\Program Files\Trellis\bin\trellisd.exe' node revoke <id>` (the id is in `node list`). On your phones and other
PCs, remove the certificate yourself (8.9, *To undo*).
