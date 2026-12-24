#!/usr/bin/env python3
"""Card ax10, docs/v1.5.0/ax13-linux-folders.md 5.3/5.6: no-root tests of docs/install/linux-agent-part.sh, plus the text of
windows-agent-part.ps1 and of what scripts/regress-page-chat/remote.sh sends. Temp root and stand-in programs, no network."""

import base64
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "docs/install/linux-agent-part.sh"
PS1 = REPO / "docs/install/windows-agent-part.ps1"
REMOTE = REPO / "scripts/regress-page-chat/remote.sh"

# Stand-ins write every call into $T/ops.log, in order.
TRELLISD = """#!/bin/sh
echo "trellisd $*" >>"$T/ops.log"
case "$*" in
"ctl slot-dir --sh") [ -f "$T/answer" ] || { echo "no active slot" >&2; exit 1; }; cat "$T/answer" ;;
"ctl slot-dir --starter") cat "$T/starter" ;;
"ctl agent list "*) cat "$T/agents" ;;
"ctl agent create "*) ;;
*) echo "unknown: $*" >&2; exit 64 ;;
esac
"""
# At stop and at start it also writes which of the folders in $T/watch are there at that moment.
SYSTEMCTL = """#!/bin/sh
echo "systemctl $*" >>"$T/ops.log"
had() { while read -r p; do if [ -e "$p" ]; then echo "$1 $p" >>"$T/ops.log"; fi; done <"$T/watch"; }
case "$*" in
show*ExecStart*trellis-aux.service) cat "$T/execstart" ;;
stop*) had at-stop ;;
start*trellis-boot.service) had at-start ;;
"enable --now trellis-aux.service") [ -f "$T/not-ready" ] || echo '{"msg":"aux-node ready"}' >>"$TRELLIS_ROOT/var/log/trellis/aux.log" ;;
esac
exit 0
"""
SLEEP = '#!/bin/sh\necho "sleep $*" >>"$T/ops.log"\n'
CURL = '#!/bin/sh\necho "curl $*" >>"$T/ops.log"\nexit 7\n'
SSH = '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done >"$T/ssh-args"\n'

# LinuxStarter and linuxStarter14 of core/internal/release/starter.go.
STARTER2 = r"""#!/bin/sh
# kheira-starter 2
B=/opt/trellis/bin
if P=$("$B/trellisd" ctl slot-dir --sh 2>/dev/null); then
	eval "$P"
	export TRELLIS_PANE_SOCKET TRELLIS_CANVAS_SOCKET
else
	S=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
	SLOTDIR=/var/lib/trellis/aux/$S AGENT_STATE=/var/lib/trellis/aux/state
	AGENT_CONF=/etc/trellis/aux AGENT_RUN=/run/trellis/aux
fi
export TRELLIS_AUX_STATE="$AGENT_STATE" TRELLIS_AUX_CONFIG="$AGENT_CONF"
exec "$B/node" "$SLOTDIR/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket "$AGENT_RUN/aux.sock" \
	--aux-config "$AGENT_CONF" --aux-state "$AGENT_STATE" --interval-ms 1000
"""
STARTER14 = r"""#!/bin/sh
%s
SLOT=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
exec /opt/trellis/bin/node "/var/lib/trellis/aux/$SLOT/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket /run/trellis/aux/aux.sock \
	%s --interval-ms 1000
"""
PLAIN = "--aux-config {c} --aux-state {s}"
IN_UNIT = "unit names node itself"
FORMS = {
    "plain": PLAIN,
    "double quotes": '--aux-config "{c}" --aux-state "{s}"',
    "equals sign": "--aux-config={c} --aux-state='{s}'",
    "value on the next line": "--aux-config \\\n\t{c} --aux-state \\\n\t{s}",
    IN_UNIT: PLAIN,
}
RUNS_ANOTHER, NO_FIRST_LINE = "start file only runs another one", "sh runs a file without #! line"
UNIT = """[Unit]
Description=Kheira agent part
After=trellis-boot.service
Requires=trellis-boot.service

[Service]
ExecStart=/usr/local/sbin/trellis-aux-run
StandardOutput=append:/var/log/trellis/aux.log
StandardError=append:/var/log/trellis/aux.log
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
"""


class Box:
    """One temp machine. The core answers with folders called `layout` (auxiliary since 1.5.0, aux before)."""

    def __init__(self, test, layout="auxiliary"):
        self.tmp = Path(tempfile.mkdtemp(prefix="ax10-"))
        test.addCleanup(shutil.rmtree, self.tmp, True)
        self.root = self.tmp / "root"
        base = self.root / "var/lib/trellis" / layout
        self.slot, self.state, self.conf = base / "a", base / "state", self.root / "etc/trellis" / layout
        self.old = {"state": self.root / "srv/kheira/state", "conf": self.root / "srv/kheira/conf"}
        self.core = {"state": self.state, "conf": self.conf}
        self.bin = self.root / "opt/trellis/bin"
        self.starter = self.root / "usr/local/sbin/trellis-aux-run"
        self.unit = self.root / "etc/systemd/system/trellis-aux.service"
        self.toml = self.root / "etc/trellis/core.toml"
        self.auxlog = self.root / "var/log/trellis/aux.log"
        self.chrome = self.root / "opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell"
        for d in (self.starter.parent, self.unit.parent, self.root / "run/systemd/system"):
            d.mkdir(parents=True)
        self.put(self.bin / "trellisd", TRELLISD, 0o755)
        self.put(self.chrome, "#!/bin/sh\n", 0o755)
        self.put(self.slot / "node", "node of slot a\n", 0o755)
        self.put(self.toml, "[core]\nname = 1\n")
        for name, text in (("systemctl", SYSTEMCTL), ("sleep", SLEEP), ("curl", CURL), ("ssh", SSH)):
            self.put(self.tmp / "standins" / name, text, 0o755)
        run = f"/run/trellis/{layout}"
        self.put(self.tmp / "answer", f"SLOTDIR='{self.slot}'\nAGENT_STATE='{self.state}'\nAGENT_CONF='{self.conf}'\n"
                 f"AGENT_RUN='{run}'\nTRELLIS_PANE_SOCKET='{run}/pane.sock'\nTRELLIS_CANVAS_SOCKET='{run}/canvas.sock'\n")
        self.put(self.tmp / "starter", STARTER2)
        for name in ("agents", "execstart", "watch", "ops.log"):
            self.put(self.tmp / name, "")

    def put(self, path, text, mode=0o644):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        path.chmod(mode)

    def read(self, path):
        return path.read_text() if path.is_file() else None

    def running(self, state=None, conf=None, form="plain", args=None, text=None, shell="",
                head="# before: --aux-state /srv/x --aux-config /srv/y"):
        """The unit that is there already: it runs a 1.4 start file with these folders, or `text`, or node itself."""
        args = (args or FORMS[form]).format(s=state or self.state, c=conf or self.conf)
        cmd = f"{shell}{self.starter}"
        if form == IN_UNIT:
            self.put(self.bin / "node", "older node\n", 0o755)
            cmd = f"{self.bin}/node {self.slot}/node_modules/@trellis/aux-node/src/main.js --socket /run/x.sock {args} --interval-ms 1000"
        else:
            self.put(self.starter, text or STARTER14 % (head, args), 0o755)
        self.put(self.unit, UNIT.replace("/usr/local/sbin/trellis-aux-run", cmd))
        self.put(self.tmp / "execstart", f"{{ path={cmd.split()[0]} ; argv[]={cmd} ; ignore_errors=no ; start_time=[n/a] ; "
                 "stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n")

    def call(self, *cmd, **env):
        return subprocess.run([str(c) for c in cmd], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL, cwd=self.tmp,
                              env={"PATH": f"{self.tmp}/standins:/usr/bin:/bin", "HOME": str(self.tmp), "T": str(self.tmp),
                                   "TRELLIS_ROOT": str(self.root), **env})

    def run(self, agent="missioner", **env):
        if os.geteuid() == 0 and "TRELLIS_ROOT" not in SCRIPT.read_text():
            raise AssertionError("not run as root: the script does not know TRELLIS_ROOT and would change this machine")
        return self.call("sh", SCRIPT, agent, **env)

    def log(self):
        return (self.tmp / "ops.log").read_text().splitlines()

    def stops(self):
        return [line for line in self.log() if re.match(r"systemctl .*\bstop\b", line)]

    def snapshot(self):
        return {str(p.relative_to(self.root)): (p.lstat().st_mode, p.read_bytes() if p.is_file() else None)
                for p in self.root.rglob("*")}

    def folder_names(self):
        return {p.name for p in self.root.rglob("*") if p.is_dir()}


class AgentPartTest(unittest.TestCase):
    def assert_done(self, box, r):
        self.assertEqual(0, r.returncode, r.stderr)
        self.assertEqual(STARTER2, box.read(box.starter))
        self.assertEqual([], [line for line in box.log() if line.startswith("curl")])

    def assert_refused(self, box, before, r, *on_stderr):
        """Stopped for the folders it found: nothing changed and the agent part was never asked to stop."""
        self.assertNotEqual(0, r.returncode)
        self.assertTrue([line for line in box.log() if "ExecStart" in line], f"never asked what the unit runs: {r.stderr}")
        for text in on_stderr:
            self.assertIn(str(text), r.stderr)
        self.assertEqual([], box.stops())
        self.assertEqual(before, box.snapshot())

    def check_moved(self, kind, form="plain", prepare=None, stay=()):
        """An old folder with a file in it ends as the core's folder, renamed between the stops and the start."""
        box = Box(self)
        old, new = box.old[kind], box.core[kind]
        mine = "skills/lamp/SKILL.md" if kind == "state" else "agents/missioner.toml"
        box.put(old / mine, "mine\n")
        box.running(**{kind: old}, form=form)
        if prepare:
            prepare(box)
        watch = [str(old), *(str(new / s) for s in stay)]
        box.put(box.tmp / "watch", "\n".join(watch) + "\n")
        self.assert_done(box, box.run())
        self.assertEqual("mine\n", box.read(new / mine))
        self.assertFalse(old.exists(), "the old folder is still there")
        for unit in ("trellis-aux.service", "trellis-boot.service"):
            self.assertTrue([line for line in box.stops() if unit in line], f"{unit} was not stopped")
        for p in watch:
            self.assertEqual(len(box.stops()), box.log().count(f"at-stop {p}"), f"{p} was moved before both units were stopped")
        self.assertNotIn(f"at-start {old}", box.log())
        return box

    # a) the core names the new folders
    def test_new_machine_gets_settings_starter_unit_and_node(self):
        box = Box(self)
        self.assert_done(box, box.run())
        toml = box.read(box.conf / "agents/missioner.toml") or ""
        self.assertIn('role = "tester"\n', toml)
        self.assertIn("minion agent", toml)
        self.assertTrue(box.state.is_dir())
        self.assertEqual(0o755, box.starter.stat().st_mode & 0o7777)
        self.assertEqual(["trellis-aux-run"], os.listdir(box.starter.parent))
        self.assertEqual(UNIT, box.read(box.unit))
        self.assertEqual("node of slot a\n", box.read(box.bin / "node"))
        self.assertTrue(os.access(box.bin / "node", os.X_OK))
        self.assertIn(f'\n[pane]\nenabled = true\nchromium_path = "{box.chrome}"\nchromium_sha256 = "', box.read(box.toml))
        self.assertNotIn("aux", box.folder_names())

    def test_calls_come_in_order(self):
        box = Box(self)
        self.assert_done(box, box.run())
        core = box.root / "var/lib/trellis/core"
        # Between the stop and the start these two may come in either order.
        for between in (f"trellisd ctl agent create --state-dir {core} --ledger {core}/ledger.db missioner", "systemctl daemon-reload"):
            rest = iter(box.log())
            for want in ("trellisd ctl slot-dir --sh", "trellisd ctl slot-dir --starter", "systemctl stop trellis-boot.service", between,
                         "systemctl start trellis-boot.service", "systemctl enable --now trellis-aux.service"):
                self.assertTrue(any(line == want for line in rest), f"missing or too early: {want}\n" + "\n".join(box.log()))

    def test_bin_folder_can_be_elsewhere(self):
        box = Box(self)
        there = box.tmp / "otherbin"
        box.bin.rename(there)
        self.assert_done(box, box.run(TRELLIS_BIN=str(there)))
        self.assertEqual("node of slot a\n", box.read(there / "node"))
        self.assertFalse(box.bin.exists())

    # b) the core names the old folders
    def test_old_folders_are_used_when_the_core_names_them(self):
        box = Box(self, layout="aux")
        self.assert_done(box, box.run("overlord"))
        self.assertIn('role = "planner"\n', box.read(box.conf / "agents/overlord.toml") or "")
        self.assertTrue(box.state.is_dir())
        self.assertNotIn("auxiliary", box.folder_names())

    # c) an old start file with other folders
    def test_old_state_folder_is_renamed_to_the_core_path(self):
        for form in FORMS:
            with self.subTest(form):
                self.check_moved("state", form)

    def test_old_settings_folder_is_renamed_to_the_core_path(self):
        for form in FORMS:
            with self.subTest(form):
                self.check_moved("conf", form)

    def test_core_folder_without_files_is_replaced_not_filled(self):
        for kind in ("state", "conf"):
            with self.subTest(kind):
                box = self.check_moved(kind, prepare=lambda b: (b.core[kind] / "voice/empty").mkdir(parents=True))
                self.assertFalse((box.core[kind] / box.old[kind].name).exists())

    def test_both_folders_of_1_4_are_renamed(self):
        box, was = Box(self), Box(self, layout="aux")
        state, conf = (box.root / p.relative_to(was.root) for p in (was.state, was.conf))
        box.put(state / "memory.md", "s\n")
        box.put(conf / "agents/missioner.toml", "c\n")
        box.running(state, conf)
        self.assert_done(box, box.run())
        self.assertEqual(("s\n", "c\n"), (box.read(box.state / "memory.md"), box.read(box.conf / "agents/missioner.toml")))
        self.assertFalse(state.exists() or conf.exists())

    # d) and e) files on both sides
    def test_files_in_both_folders_stop_it_with_nothing_changed(self):
        cases = {  # name: (files in the old folders, files in the core's folders); the last one is where they clash
            "state": (["state/skills/a.md"], ["state/skills/b.md"]),
            "settings": (["conf/agents/missioner.toml"], ["conf/agents/missioner.toml"]),
            "state could move, settings clash": (["state/a.md", "conf/a.toml"], ["conf/b.toml"]),
            "core state has voice and more": (["state/a.md"], ["state/voice/b.wav", "state/b.md"]),
            "voice is nothing special in settings": (["conf/a.toml"], ["conf/voice/b.wav"]),
            "voice files in both": (["state/voice/a.wav"], ["state/voice/b.wav"]),
        }
        for name, (olds, cores) in cases.items():
            with self.subTest(name):
                box = Box(self)
                for folders, files in ((box.old, olds), (box.core, cores)):
                    for f in files:
                        kind, rest = f.split("/", 1)
                        box.put(folders[kind] / rest, f"{name} {f}\n")
                box.running(box.old["state"], box.old["conf"])
                before = box.snapshot()
                clash = cores[-1].split("/")[0]
                self.assert_refused(box, before, box.run(), box.old[clash], box.core[clash])

    def test_voice_alone_in_the_core_state_folder_is_kept(self):
        for name in ("no voice in the old folder", "empty voice in the old folder"):
            with self.subTest(name):
                def prepare(b):
                    b.put(b.state / "voice/model/v.onnx", "voice\n")
                    if name.startswith("empty"):
                        (b.old["state"] / "voice").mkdir()
                box = self.check_moved("state", prepare=prepare, stay=["voice"])
                self.assertEqual("voice\n", box.read(box.state / "voice/model/v.onnx"))

    # f) nothing installed
    def test_no_active_slot_stops_it_with_nothing_changed(self):
        box = Box(self)
        box.running(box.old["state"])
        (box.tmp / "answer").unlink()
        before, r = box.snapshot(), box.run()
        self.assertEqual(1, r.returncode)
        self.assertIn("no active agent bundle: install Kheira first, ", r.stderr)
        self.assertEqual([], box.stops())
        self.assertEqual(before, box.snapshot())
        self.assertIn("trellisd ctl slot-dir --sh", box.log(), "the core was not asked")

    def test_no_start_file_from_the_core_stops_nothing_and_moves_nothing(self):
        box = Box(self)
        box.running(box.old["state"], box.old["conf"])
        box.put(box.old["state"] / "a.md", "s\n")
        box.put(box.old["conf"] / "a.toml", "c\n")
        (box.tmp / "starter").unlink()
        before, r = box.snapshot(), box.run()
        self.assertNotEqual(0, r.returncode)
        self.assertIn("trellisd ctl slot-dir --starter", box.log(), r.stderr)
        self.assertEqual([], box.stops())
        self.assertEqual(["trellis-aux-run"], os.listdir(box.starter.parent))
        self.assertEqual(before, box.snapshot())

    @unittest.skipUnless(os.uname().machine == "x86_64", "the browser is for x86_64 only")
    def test_failed_browser_download_stops_nothing_and_moves_nothing(self):
        box = Box(self)
        box.running(box.old["state"], box.old["conf"])
        box.put(box.old["state"] / "a.md", "s\n")
        box.put(box.old["conf"] / "a.toml", "c\n")
        box.chrome.unlink()
        before, r = box.snapshot(), box.run(TMPDIR=str(box.tmp))
        self.assertNotEqual(0, r.returncode)
        self.assertTrue([line for line in box.log() if line.startswith("curl")], f"no download was tried: {r.stderr}")
        self.assertEqual([], box.stops())
        self.assertEqual(before, box.snapshot())

    # g) and h) nothing to move
    def test_starter_2_runs_to_the_end_and_keeps_everything(self):
        box = Box(self)
        box.running(text=STARTER2)
        box.put(box.state / "memory.md", "s\n")
        box.put(box.conf / "agents/missioner.toml", "c\n")
        box.put(box.toml, "[pane]\nenabled = false\n")
        box.put(box.tmp / "agents", "missioner\n")
        box.put(box.auxlog, "aux-node ready\n")
        self.assert_done(box, box.run())
        self.assertEqual(("s\n", "c\n"), (box.read(box.state / "memory.md"), box.read(box.conf / "agents/missioner.toml")))
        self.assertEqual("[pane]\nenabled = false\n", box.read(box.toml))
        self.assertEqual([], [line for line in box.log() if "agent create" in line])

    def test_starter_1_4_with_the_core_folders_runs_to_the_end(self):
        for name, args in (("same text", PLAIN), ("slash at the end", "--aux-config {c}/ --aux-state {s}/")):
            with self.subTest(name):
                box = Box(self, layout="aux")
                box.running(args=args)
                box.put(box.state / "memory.md", "s\n")
                box.put(box.conf / "agents/missioner.toml", "c\n")
                os.link(box.starter, box.tmp / "same-file")
                self.assert_done(box, box.run())
                self.assertEqual(("s\n", "c\n"), (box.read(box.state / "memory.md"), box.read(box.conf / "agents/missioner.toml")))
                self.assertNotEqual(STARTER2, box.read(box.tmp / "same-file"), "the start file was written over, not renamed")

    def test_old_folder_without_files_does_not_stop_it(self):
        for name in ("missing", "empty"):
            with self.subTest(name):
                box = Box(self)
                box.running(box.old["state"])
                if name == "empty":
                    (box.old["state"] / "skills").mkdir(parents=True)
                box.put(box.state / "memory.md", "s\n")
                self.assert_done(box, box.run())
                self.assertEqual("s\n", box.read(box.state / "memory.md"))

    def test_core_folder_that_is_a_link_to_the_old_one_runs_to_the_end(self):
        box = Box(self)
        box.running(box.old["state"])
        box.put(box.old["state"] / "skills/lamp/SKILL.md", "mine\n")
        box.state.symlink_to(box.old["state"])
        self.assert_done(box, box.run())
        self.assertEqual("mine\n", box.read(box.state / "skills/lamp/SKILL.md"))

    # i) folders and start files it cannot follow
    def test_core_folder_that_is_a_link_to_an_empty_folder_stops_it(self):
        box = Box(self)
        box.running(box.old["state"])
        box.put(box.old["state"] / "a.md", "s\n")
        empty = box.root / "srv/empty"
        empty.mkdir()
        box.state.symlink_to(empty)
        before = box.snapshot()
        self.assert_refused(box, before, box.run(), box.old["state"], box.state)
        self.assertEqual(str(empty), os.readlink(box.state))

    def test_old_folder_that_is_a_link_stops_it(self):
        box = Box(self)
        box.running(box.old["state"])
        box.put(box.old["state"].parent / "data/a.md", "s\n")
        box.old["state"].symlink_to("data")
        before = box.snapshot()
        self.assert_refused(box, before, box.run(), box.old["state"], box.state)
        self.assertEqual("data", os.readlink(box.old["state"]))

    def hidden(self, name):
        """A start file whose folders the script cannot see; the state folder it uses holds a file."""
        box = Box(self)
        text = f"exec /opt/trellis/bin/node main.js {PLAIN}\n".format(s=box.old["state"], c=box.old["conf"])
        if name == RUNS_ANOTHER:
            box.put(box.root / "srv/kheira/run", "#!/bin/sh\n" + text, 0o755)
            box.running(text=f"#!/bin/sh\nexec {box.root}/srv/kheira/run\n")
        else:
            box.running(text=text, shell="/bin/sh ")
        box.put(box.old["state"] / "a.md", "old\n")
        return box

    def test_start_file_it_cannot_follow_stops_it(self):
        for name in (RUNS_ANOTHER, NO_FIRST_LINE):
            with self.subTest(name):
                box = self.hidden(name)
                before = box.snapshot()
                self.assert_refused(box, before, box.run(), "--aux-state", box.state)

    def test_start_file_it_cannot_follow_is_fine_when_the_core_folders_hold_files(self):
        for name in (RUNS_ANOTHER, NO_FIRST_LINE):
            with self.subTest(name):
                box = self.hidden(name)
                box.put(box.state / "memory.md", "s\n")
                box.put(box.conf / "agents/missioner.toml", "c\n")
                self.assert_done(box, box.run())
                self.assertEqual(("s\n", "c\n", "old\n"), tuple(box.read(p) for p in (
                    box.state / "memory.md", box.conf / "agents/missioner.toml", box.old["state"] / "a.md")))

    def test_flag_in_quotes_stops_it(self):
        box = Box(self)
        box.running(text=f'#!/bin/sh\nset -- "--aux-state" "{box.old["state"]}"\nexec /opt/trellis/bin/node main.js "$@"\n')
        box.put(box.old["state"] / "a.md", "s\n")
        before = box.snapshot()
        self.assert_refused(box, before, box.run(), "--aux-state")

    def test_value_that_is_no_plain_path_stops_it(self):
        for flag, value in (("--aux-state", '"$STATE"'), ("--aux-state", '"/srv/$NAME/state"'), ("--aux-state", "$(cat /etc/where)"),
                            ("--aux-state", "kheira/state"), ("--aux-config", '"$CONF"')):
            with self.subTest(f"{flag} {value}"):
                box = Box(self)
                other = "--aux-config {c}" if flag == "--aux-state" else "--aux-state {s}"
                box.running(args=f"{other} {flag} {value}", head=f"STATE={box.old['state']} CONF={box.old['conf']} NAME=kheira")
                box.put(box.old["state"] / "a.md", "s\n")
                box.put(box.old["conf"] / "a.toml", "c\n")
                before = box.snapshot()
                self.assert_refused(box, before, box.run(), flag)

    def test_folder_around_another_agent_folder_stops_it(self):
        for name, state, conf, outer in (("one folder for both", "srv/k", "srv/k", "srv/k"),
                                         ("settings inside state", "srv/k", "srv/k/conf", "srv/k"),
                                         ("state inside settings", "srv/k/state", "srv/k", "srv/k"),
                                         ("the core's folder inside state", "var/lib/trellis", None, "var/lib/trellis")):
            with self.subTest(name):
                box = Box(self)
                box.put(box.root / state / "a.md", "s\n")
                if conf:
                    box.put(box.root / conf / "a.toml", "c\n")
                box.running(box.root / state, box.root / conf if conf else None)
                before = box.snapshot()
                self.assert_refused(box, before, box.run(), box.root / outer)

    # j) the wait
    def test_ready_line_from_before_does_not_count(self):
        box = Box(self)
        box.put(box.auxlog, "aux-node ready\n")
        box.put(box.tmp / "not-ready", "")
        r = box.run()
        self.assertEqual(1, r.returncode)
        self.assertIn("not ready", r.stderr)
        self.assertIn(box.log().count("sleep 2"), (59, 60))

    # k) the text
    def test_script_is_valid_sh(self):
        r = subprocess.run(["sh", "-n", str(SCRIPT)], capture_output=True, text=True)
        self.assertEqual((0, ""), (r.returncode, r.stderr))

    def test_script_has_no_old_folder_outside_comments(self):
        code = [line for line in SCRIPT.read_text().splitlines() if not line.lstrip().startswith("#")]
        self.assertEqual([], [line for line in code if "/var/lib/trellis/aux" in line or "/etc/trellis/aux" in line])


class WindowsTextTest(unittest.TestCase):
    CALLS = (("audit", "2026-12-01T00:00:00Z"), ("session", "s1", "5"))

    def sent(self, call, **env):
        box = Box(self)
        r = box.call("bash", REMOTE, *call, **env)
        args = (box.read(box.tmp / "ssh-args") or "").split()
        self.assertIn("-EncodedCommand", args, r.stderr)
        return base64.b64decode(args[args.index("-EncodedCommand") + 1]).decode("utf-16-le")

    def test_remote_asks_the_core_for_the_slot(self):
        for call in self.CALLS:
            with self.subTest(call[0]):
                text = self.sent(call)
                self.assertRegex(text, r"(?s)trellisd\.exe.*ctl slot-dir")
                self.assertNotRegex(text, r"(?i)\\aux(iliary)?\\[ab]\\")
                self.assertIn(call[1], text)

    def test_remote_uses_the_given_cli_and_does_not_ask(self):
        for call in self.CALLS:
            with self.subTest(call[0]):
                text = self.sent(call, REGRESS_CLI_JS=r"D:\my\cli\main.js")
                self.assertIn(r"D:\my\cli\main.js", text)
                self.assertNotIn("trellisd", text)

    def test_windows_script_is_only_a_notice(self):
        text = PS1.read_text(encoding="utf-8-sig")
        self.assertRegex(text, r"(?i)(not|no longer) needed")
        self.assertIn("1.5.0", text)
        self.assertEqual("exit 0", text.rstrip().splitlines()[-1].strip())
        self.assertLessEqual(len(text.splitlines()), 25)
        self.assertNotRegex(text, r"(?i)ScheduledTask|schtasks|WriteAll|Set-Content|Add-Content|Out-File|New-Item|Copy|CreateDirectory")


if __name__ == "__main__":
    unittest.main()
