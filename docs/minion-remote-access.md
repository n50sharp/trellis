# Minion remote access over Tailscale (R52 + R53)

By default, each minion's Trellis page listens on `127.0.0.1:4480` and is published on your tailnet over HTTPS so you can open it from any device on the same tailnet.

## How it works

1. **Loopback server + tailnet host check**: `minion_pages` still binds only `127.0.0.1:4480`. It accepts `Host` headers for `127.0.0.1:4480`, `localhost:4480`, and this machine's own Tailscale MagicDNS name and tailnet IPs (read from `tailscale status --json` and cached). Same-origin checks still apply.
2. **Automatic `tailscale serve` at start**: When the `tailscale` CLI is installed and tailnet publishing is not turned off, the minion runs:
   ```sh
   tailscale serve --bg --https=4480 http://127.0.0.1:4480
   ```
   If `tailscale` is missing, this step is skipped. If `tailscale serve` fails (for example, not logged in or missing permission), one warning is logged and the minion continues with local-only access.
3. **Team page links**: The minion reports `https://<magicdns>:4480/mission/` to the overlord. On the overlord's **Team** page, each machine row shows an **Open \<name\>'s Trellis** link (opening in a new tab) when its address is known, and the overlord row shows its own link.

## Windows (SYSTEM and user mode)

- On Windows, Trellis looks for `C:\Program Files\Tailscale\tailscale.exe` (falling back to `tailscale.exe` on `PATH`).
- **System service (`TrellisBoot` as `SYSTEM`)**: `tailscale.exe serve` talks to the Tailscale service directly and works without extra setup.
- **User mode (`TrellisBoot-User` as your Windows user, R33)**: `tailscale.exe serve` works when your user is allowed to manage Tailscale (for example, `tailscale up --operator=%USERNAME%` run once as Administrator). Without operator permission, `tailscale.exe serve` fails with a permission warning and the minion page stays available on `127.0.0.1:4480` only.

## Turning it off

To keep a minion's page local-only (`127.0.0.1:4480`), set in `auxiliary.toml`:

```toml
[minion_pages]
tailnet = false
```

Or set `TRELLIS_MINION_TAILNET=0` in the service environment. An existing `aux.toml` is still read and is renamed to `auxiliary.toml` by Kheira.

## Minion in a container (LXD) or behind a host proxy: `page_url` (D30)

When Tailscale runs on the host and the minion runs in a container, `tailscale serve` fails inside the container, so no link reaches the Team page. Tell the minion the public URL instead:

```toml
[minion_pages]
page_url = "https://ngom-virtualbox.tail0abc12.ts.net:4480/mission/"
```

Or set `TRELLIS_MINION_PAGE_URL` (it wins over `auxiliary.toml`). The value must be an `http(s)` URL; an invalid value is ignored with a warning. When set, the minion does **not** run `tailscale serve`, logs `minion pages on tailnet (configured)`, and announces exactly that URL to the overlord (re-announced on a timer, so it survives an overlord restart; the overlord also keeps the last URL in `minion-page-urls.json`). If `tailscale serve` works but no DNS name can be read, the minion logs a warning that names this setting.

## In a group on a local network

A group on a local network (without Tailscale, from version 1.5.0) does not put a minion's page on the network. Nothing
above applies to it.

- The page stays on the machine: sit at it and open `http://127.0.0.1:4480`.
- From another device, open the main machine and use **Operate**: it shows that machine's screens and lets you take over,
  stop and approve.
- Kheira does not start the `tailscale` program there, also when Tailscale is installed, and `page_url` and
  `TRELLIS_MINION_PAGE_URL` are not used.

The reason: a minion's own page has no sign-in, so whoever reaches it is treated as the owner. Setting up a local group:
[INSTALL-WINDOWS.md, On a local network](INSTALL-WINDOWS.md#8-on-a-local-network-without-tailscale).
