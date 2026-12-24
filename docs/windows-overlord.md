# Windows as the overlord

> **Older page, kept for reference.** For version 1.4.7 read [INSTALL.md](INSTALL.md).

The same signed Windows artifact that runs a minion can run as the overlord: the broker, the machine registry and the
dashboard on the tailnet. The overlord host here is whichever Windows machine you pick (the demo one is `ryzen`).

## Install

1. Copy the release folder (the dist: `get/` files, the `windows-amd64` exes and their signatures, the `.deb` files,
   `install.sh`, `install.ps1`, the aux bundles, `SHA256SUMS` and its signature) to the machine.
2. Do the certificate step first, exactly as in `docs/windows-permanent.md` (the self-signed Authenticode certificate
   the owner chose; import it into Trusted Publishers and Trusted Root on this machine).
3. In an Administrator PowerShell:

   ```
   .\install.ps1 -Overlord -From C:\path\to\dist [-AuthKeyFile C:\path\to\authkey]
   ```

   No join argument is needed. The script installs the binaries and the `TrellisBoot` service (LocalSystem, the same
   code as the minion path), writes `C:\ProgramData\Trellis\config\core.toml`, runs `trellisd role set overlord`,
   copies the dist into `C:\ProgramData\Trellis\get` (what minions download), stages this host's aux bundle with
   `trellisd ctl stage`, runs `trellisd setup` and prints a one-time link.
4. Open the link. It is good for 15 minutes. `trellisd setup --status` shows what is still missing; if the Windows
   data folder is the problem it names `C:\ProgramData\Trellis`.

`.\install.ps1 -Uninstall [-Purge]` works the same for an overlord.

## Add machines

On the first-run page, copy the install line for each machine (Linux gets `install.sh`, Windows gets `install.ps1`).
Approve each new machine on the Machines page.

## Backups on this host

Create the owner key once, from an Administrator PowerShell:

```
trellisd backup init-key
```

Backups and restore then work as on any overlord (see `docs/setup.md`).

## What the live lane proves

T188 runs this on the real Windows host: install with `-Overlord`, open the setup link, add a Linux minion, back up
and restore. Until it passes, treat Windows as overlord as untested on real hardware.
