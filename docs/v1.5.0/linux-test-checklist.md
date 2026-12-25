# Kheira v1.5.0 Linux test checklist

Source: [ax13-linux-folders.md](ax13-linux-folders.md) section 5.12. Run only on Cheng's word (the demo container on the Linux box). Write the outcome in the **Result** column.

## Checklist L: the first Linux upgrade

| | Do | Expect | Result |
|---|---|---|---|
| L1 | Before: `ls /var/lib/trellis/aux/state/skills \| wc -l`, `sha256sum /etc/trellis/aux/agents/*.toml`, `trellisd ctl status`, `systemctl cat trellis-aux.service`, the file its `ExecStart` names, `ls /opt/trellis/bin` | Kept for the comparison. If the starter is not the 1.4.x text (a machine set up by hand): count the skills in the folder its `--aux-state` names instead, and expect step L3a. | |
| L2 | The guide's five upgrade lines with the 1.5.0 package | If `/opt/trellis/bin/trellisd.lkg` existed, `postinst` prints `trellis: removed the kept older core (/opt/trellis/bin/trellisd.lkg); this package takes its place`. Ends with both `trellis-boot.service` and `trellis-aux.service` active. | |
| L3 | `journalctl -u trellis-boot \| grep 'agent folders'` | Prints `agent folders: moved` (or on a hand-made starter: `agent folders: not moved: trellis-aux.service starts <file>, which Kheira did not write: run linux-agent-part.sh once`, or `agent folders: not moved: trellis-aux.service names no single start file: run linux-agent-part.sh once`). The core starts twice in the guide's five lines, so the log also shows `agent folders: not moved: no old folder is in use` after the `moved` line; that is expected, not a failure. | |
| L3a | Only for a machine set up by hand: L3 says `agent folders: not moved` and names `linux-agent-part.sh`. Run `sudo sh linux-agent-part.sh <overlord\|missioner>` from the 1.5.0 release, then L3 again | If a custom `--aux-state` or `--aux-config` folder was moved into place, prints `<old> is now <new>`. Ends with `Kheira agent part is running (<overlord\|missioner>)`; then L3 prints `agent folders: moved`. | |
| L4 | `ls -d /var/lib/trellis/aux /etc/trellis/aux /run/trellis/aux` | All three: no such file or directory. | |
| L5 | The skill count and the hashes of L1, at the new paths (`/var/lib/trellis/auxiliary/state/skills` and `/etc/trellis/auxiliary/agents/*.toml`) | The same numbers. | |
| L6 | Only if Cheng wants the rehearsal: make the new agent part fail in its first 10 minutes | The 1.4.7 agent part runs again from `/var/lib/trellis/auxiliary`; the page opens; Talk still works. | |
| L7 | After 12 minutes: `ls /etc/trellis/auxiliary` and `journalctl -u trellis-boot \| grep 'settings file'` | `auxiliary.toml` if there was an `aux.toml`; none called `aux.toml`. Log shows `settings file: aux.toml is now called auxiliary.toml, in /etc/trellis/auxiliary`. | |
| L8 | Restart the machine | Both units active; L4 still holds. | |
| L9 | A second machine, updated from the Overlord instead | Old names (`/var/lib/trellis/aux`, `/etc/trellis/aux`, `/run/trellis/aux`) stay; `journalctl -u trellis-boot \| grep 'agent folders'` logs `agent folders: not moved: the kept core /opt/trellis/bin/trellisd.lkg is 1.4.7 and knows only the old names`; everything works. | |
