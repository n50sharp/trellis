#!/bin/sh
# Trellis minion installer for Linux (Debian and Ubuntu, amd64 and arm64). T080, spec 007:
# design decisions 4 (where the line comes from), 5 (join argument), 15 (packaging); scenario 1; story E24-S01;
# docs/spec/03-architecture.md 6.1 (Minion join).
#
# Usage:
#   sh install.sh <join-arg>                 install for YOUR user (no sudo), configure, pin the realm, start, wait for the join
#   sudo sh install.sh --mode system <join-arg>   today's root install (systemd system unit, per-agent OS users: isolation)
#   sh install.sh --from <dir> <join-arg>    same, from an offline bundle dir (SHA256SUMS + .deb); same checks
#   sh install.sh --uninstall [--purge]      remove the service, binaries, agent users/homes; --purge removes state
#   sh install.sh --check                    exit 0 when no service, binary, user or state is left, else 1
#   --allow-downgrade                        install even when the installed Kheira is newer (D11: refused by default)
#   --isolation                              add the optional admin helper to a user install (one sudo step): agents get their own OS accounts
#   --mode user|system                       user (default, R33): `systemd --user` unit, files under ~/.local/share/trellis and
#                                            ~/.config/trellis, no root. system: the root install above. Not both at once: a user
#                                            install refuses (exit 3) while the system unit is running.
#                                            To start a user install at boot, not at login, run once: sudo loginctl enable-linger $USER
#
# <join-arg> is t7.<base64url(JSON)> printed by `trellisd node invite --os linux`, JSON keys:
#   v (1), get_url, overlord_host, overlord_node_key, realm_id, realm_pub, epoch, sums_sha256, invite, authkey, os.
# Trust: the pasted line pins the SHA-256 of this script; the join argument pins the SHA-256 of SHA256SUMS,
# which pins the .deb. Nothing outside a private temp dir is written before both checks pass.
# The auth key and the invite are never printed.
#
# Exit codes:
#   0  joined (link up), uninstall done, or --check found nothing left
#   1  --check (or --uninstall --purge) found leftovers
#   2  usage: bad, missing or unknown-version join argument
#   3  environment: root in user mode or not root in system mode, a system install is running (user mode), unsupported OS or architecture, a needed tool is missing
#   4  download failed (SHA256SUMS or the .deb)
#   5  checksum mismatch (SHA256SUMS against sums_sha256, or the .deb against SHA256SUMS)
#   6  install failed (package, config, key files or `trellisd realm pin`)
#   7  the core did not report the link up within 60 s
#   8  quarantined: installed and running, waiting for `trellisd node approve <id>` on the overlord
#   9  refused: the installed version is newer than this one (a downgrade); nothing changed
#
# Test-only hooks (never set them on a real install):
#   TRELLIS_ROOT=<dir>     prefix for every installed path; also skips the root check
#   TRELLIS_DPKG=<cmd>     package command, called as `<cmd> <file.deb>` and `<cmd> --remove|--purge trellis`
#   TRELLIS_PASSWD=<file>  passwd file (default $TRELLIS_ROOT/etc/passwd when TRELLIS_ROOT is set, else /etc/passwd)
#   TRELLIS_GROUP=<file>   group file (default $TRELLIS_ROOT/etc/group when TRELLIS_ROOT is set, else /etc/group)
#   TRELLIS_USERDEL=<cmd>  userdel command (default userdel)
#   TRELLIS_GROUPDEL=<cmd> groupdel command (default groupdel)
#   --no-service           do not call systemctl (no unit is enabled, started or stopped)
set -eu
umask 077

ROOT="${TRELLIS_ROOT:-}"
BIN="$ROOT/opt/trellis/bin"
ETC="$ROOT/etc/trellis"
STATE="$ROOT/var/lib/trellis/core"
HOMES="$ROOT/var/lib/trellis/agents"
WORKSPACES="$ROOT/srv/trellis/ws"
ARCHIVE="$ROOT/var/lib/trellis/archive"
RUN_DIR="$ROOT/run/trellis"
UNIT=trellis-boot.service
UNIT_FILE="$ROOT/lib/systemd/system/$UNIT"
PKG=trellis
WAIT_S=60

die() { code=$1; shift; echo "trellis install: $*" >&2; exit "$code"; }
say() { echo "trellis install: $*"; }
matches() { printf '%s' "$1" | grep -Eq "$2"; }

sha256_of() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print $1}'
	elif command -v openssl >/dev/null 2>&1; then
		openssl dgst -sha256 -r "$1" | awk '{print $1}'
	else
		die 3 "need sha256sum or openssl"
	fi
}

# fetch <name> <dest>: from --from <dir> or <get_url>/<name>.
fetch() {
	if [ -n "$FROM" ]; then
		cp "$FROM/$1" "$2" 2>/dev/null || die 4 "cannot read $1 from $FROM"
	elif command -v curl >/dev/null 2>&1; then
		curl -fsSL --proto '=http,https' -o "$2" "$GET_URL/$1" || die 4 "cannot download $GET_URL/$1"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -O "$2" "$GET_URL/$1" || die 4 "cannot download $GET_URL/$1"
	else
		die 3 "need curl or wget"
	fi
}

# jget <key> <json>: a string or integer value of a flat JSON object with no escapes.
jget() {
	printf '%s' "$2" | sed -n \
		-e "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" \
		-e "t" \
		-e "s/.*\"$1\"[[:space:]]*:[[:space:]]*\\(-\\{0,1\\}[0-9][0-9]*\\).*/\\1/p"
}

parse_join_arg() {
	case "$1" in
	t7.*) ;;
	t[0-9]*.*) die 2 "unknown join argument version '${1%%.*}' (this installer reads t7)" ;;
	*) die 2 "the join argument must start with t7." ;;
	esac
	b=$(printf '%s' "${1#t7.}" | tr '_-' '/+')
	matches "$b" '^[A-Za-z0-9+/]+=*$' || die 2 "join argument is not base64url"
	case $((${#b} % 4)) in 2) b="$b==" ;; 3) b="$b=" ;; 1) die 2 "join argument is not base64url" ;; esac
	json=$(printf '%s' "$b" | base64 -d 2>/dev/null | tr -d '\r\n') || die 2 "join argument is not base64url"
	case "$json" in *\\*) die 2 "join argument JSON must not contain escapes" ;; esac
	matches "$json" '^[[:space:]]*\{.*\}[[:space:]]*$' || die 2 "join argument is not a JSON object"
	V=$(jget v "$json")
	[ "$V" = 1 ] || die 2 "unknown join argument version v=${V:-none} (this installer reads v 1)"
	GET_URL=$(jget get_url "$json")
	OV_HOST=$(jget overlord_host "$json")
	OV_KEY=$(jget overlord_node_key "$json")
	REALM_ID=$(jget realm_id "$json")
	REALM_PUB=$(jget realm_pub "$json")
	EPOCH=$(jget epoch "$json")
	SUMS_SHA=$(jget sums_sha256 "$json" | tr 'A-F' 'a-f')
	INVITE=$(jget invite "$json")
	AUTHKEY=$(jget authkey "$json")
	JOS=$(jget os "$json")
	matches "$GET_URL" '^https?://[A-Za-z0-9._:/-]+$' || die 2 "join argument: bad get_url"
	GET_URL=${GET_URL%/}
	matches "$OV_HOST" '^[A-Za-z0-9._-]+$' || die 2 "join argument: bad overlord_host"
	matches "$OV_KEY" '^[A-Za-z0-9:._-]+$' || die 2 "join argument: bad overlord_node_key"
	matches "$REALM_ID" '^[A-Za-z0-9._:-]+$' || die 2 "join argument: bad realm_id"
	matches "$REALM_PUB" '^[0-9a-fA-F]{64}$' || die 2 "join argument: realm_pub is not a hex Ed25519 key"
	matches "$EPOCH" '^[1-9][0-9]*$' || die 2 "join argument: bad epoch"
	matches "$SUMS_SHA" '^[0-9a-f]{64}$' || die 2 "join argument: sums_sha256 is not a SHA-256"
	[ -z "$INVITE" ] || matches "$INVITE" '^[A-Za-z0-9_=-]+$' || die 2 "join argument: bad invite"
	matches "$AUTHKEY" '^[A-Za-z0-9_-]+$' || die 2 "join argument: bad authkey"
	[ "$JOS" = linux ] || die 2 "join argument is for os '${JOS:-none}'; use install.ps1 on Windows"
}

deb_arch() {
	case "$(uname -m)" in
	x86_64 | amd64) echo amd64 ;;
	aarch64 | arm64) echo arm64 ;;
	*) die 3 "unsupported architecture $(uname -m) (amd64 and arm64 only)" ;;
	esac
}

systemctl_() {
	[ "$NO_SERVICE" = 1 ] && return 0
	if [ "$IMODE" = user ]; then systemctl --user "$@"; else systemctl "$@"; fi
}

# R33: user mode keeps everything under the user's XDG dirs; no root, no agent OS users.
set_user_paths() {
	data="${XDG_DATA_HOME:-${HOME:?need HOME}/.local/share}/trellis"
	cfg="${XDG_CONFIG_HOME:-$HOME/.config}/trellis"
	BIN="$data/bin"
	ETC="$cfg"
	STATE="$data/core"
	HOMES="$data/agents"
	WORKSPACES="$data/ws"
	ARCHIVE="$data/archive"
	UNIT_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT"
}

# A second copy beside a running system install would fight it for the node, ports and socket.
refuse_beside_system_install() {
	[ "$NO_SERVICE" = 1 ] && return 0
	command -v systemctl >/dev/null 2>&1 || return 0
	if systemctl is-active --quiet "$UNIT" 2>/dev/null; then
		die 3 "a system-level Trellis ($UNIT) is already running on this machine; not installing a second copy beside it. Stop and remove it first, or keep it (--mode system). Moving it to your user is a separate migration step."
	fi
}

# user mode: the package is only a carrier; unpack it without root and copy binaries and policy.
unpack_user() {
	[ -n "${TRELLIS_DEBX:-}" ] || command -v dpkg-deb >/dev/null 2>&1 || die 3 "need dpkg-deb to unpack the package without root"
	x="$WORK/unpacked"
	mkdir -p "$x"
	${TRELLIS_DEBX:-dpkg-deb -x} "$1" "$x" || die 6 "cannot unpack the package"
	mkdir -p "$BIN" "$ETC/policy"
	for b in trellisd trellis-boot; do
		[ -f "$x/opt/trellis/bin/$b" ] || die 6 "package has no $b"
		cp -f "$x/opt/trellis/bin/$b" "$BIN/$b.new" && chmod 0755 "$BIN/$b.new" && mv -f "$BIN/$b.new" "$BIN/$b"
	done
	if [ "$ISOLATION" = 1 ]; then
		[ -f "$x/opt/trellis/bin/trellis-priv" ] || die 6 "package has no trellis-priv (needed for --isolation)"
		cp -f "$x/opt/trellis/bin/trellis-priv" "$BIN/trellis-priv.new" && chmod 0755 "$BIN/trellis-priv.new" && mv -f "$BIN/trellis-priv.new" "$BIN/trellis-priv"
	fi
	[ ! -d "$x/etc/trellis/policy" ] || cp -R "$x/etc/trellis/policy/." "$ETC/policy/"
}

# write_config: the [fleet] table of /etc/trellis/core.toml; other tables of an existing file are kept.
write_config() {
	mkdir -p "$ETC"
	new="$ETC/.core.toml.new"
	: >"$new"
	if [ -f "$ETC/core.toml" ]; then
		cp -p "$ETC/core.toml" "$ETC/core.toml.bak-$(date +%Y%m%d-%H%M%S)"
		awk '/^[[:space:]]*\[/ { s = ($0 ~ /^[[:space:]]*\[fleet\][[:space:]]*(#.*)?$/) } !s' "$ETC/core.toml" >"$new"
	fi
	printf '[fleet]\nenabled = true\nauthkey_file = "%s"\n' "$STATE/fleetd/authkey" >>"$new"
	chmod 0600 "$new"
	mv -f "$new" "$ETC/core.toml"
}

# write_secret <file> <value>: 0600, never echoed.
write_secret() {
	tmp="$1.new"
	printf '%s\n' "$2" >"$tmp"
	chmod 0600 "$tmp"
	mv -f "$tmp" "$1"
}

# T178: stage the signed aux bundle (aux-<os>-<arch>.tar + .sig.json, both checked against the pinned SHA256SUMS)
# while the core is stopped, before it starts; a missing bundle prints one line and the core-only install carries on.
stage_aux() {
	for f in aux-linux-$ARCH.tar aux-linux-$ARCH.sig.json owner-keys.json; do
		want=$(awk -v f="$f" '{ n = $2; sub(/^\*/, "", n); if (n == f) print tolower($1) }' "$WORK/SHA256SUMS")
		if [ -z "$want" ]; then
			say "no aux bundle in SHA256SUMS; core-only install"
			return 0
		fi
		if [ -n "$FROM" ]; then cp "$FROM/$f" "$WORK/$f" 2>/dev/null || want=
		elif command -v curl >/dev/null 2>&1; then curl -fsSL --proto '=http,https' -o "$WORK/$f" "$GET_URL/$f" || want=
		elif command -v wget >/dev/null 2>&1; then wget -q -O "$WORK/$f" "$GET_URL/$f" || want=
		else want=; fi
		if [ -z "$want" ]; then
			say "cannot fetch $f; core-only install"
			return 0
		fi
		[ "$(sha256_of "$WORK/$f")" = "$want" ] || die 5 "$f does not match SHA256SUMS; aux not staged"
	done
	if "$BIN/trellisd" ctl stage "$WORK/aux-linux-$ARCH.tar" "$WORK/aux-linux-$ARCH.sig.json" --activate --state-dir "$STATE" --owner-keys "$WORK/owner-keys.json"; then
		# The staged slot starts in probation; `trellisd serve` ends it by reading the SYSTEM owner keys (/etc/trellis/owner-keys.json),
		# so install the checked key set there or probation never clears (live defect 26 Nov).
		mkdir -p "$ETC" && cp "$WORK/owner-keys.json" "$ETC/owner-keys.json" && chmod 0644 "$ETC/owner-keys.json" ||
			say "could not install $ETC/owner-keys.json; aux probation will not end by itself"
	else
		say "aux bundle not staged (trellisd ctl stage failed); core-only install"
	fi
}

# D11 (v1.1.1): never put an older Kheira over a newer one by accident (a re-run of an old install line).
# Port of VAOS vaos_upgrade.py check_path / vkey: compare dot parts as numbers (1.1.10 > 1.1.9).
# installed_version: what `trellisd version` prints ("trellisd 1.1.2 (commit) linux/amd64"); empty when none is installed.
installed_version() {
	[ -x "$BIN/trellisd" ] || return 0
	"$BIN/trellisd" version 2>/dev/null | awk 'NR == 1 && $1 == "trellisd" { v = $2; sub(/^v/, "", v); print v }'
}

# ver_lt A B: true when A is older than B. A part counts by its leading digits, so 1.1.1~rc1 and 1.1.1-1 read as 1.1.1.
ver_lt() {
	awk -v a="$1" -v b="$2" 'function lead(s) { if (match(s, /^[0-9]+/)) return substr(s, 1, RLENGTH) + 0; return 0 }
	BEGIN { na = split(a, x, "."); nb = split(b, y, "."); n = (na > nb) ? na : nb
		for (i = 1; i <= n; i++) { p = lead(x[i]); q = lead(y[i]); if (p < q) exit 0; if (p > q) exit 1 }
		exit 1 }'
}

# check_downgrade <new>: stop before anything is installed when the installed version is newer. A version that does not
# start with a digit (a dev build, or none installed) is not compared.
check_downgrade() {
	old=$(installed_version) || old=
	case "$old" in [0-9]*) ;; *) return 0 ;; esac
	case "$1" in [0-9]*) ;; *) return 0 ;; esac
	ver_lt "$1" "$old" || return 0
	if [ "$ALLOW_DOWNGRADE" = 1 ]; then
		say "installing $1 over $old (downgrade, --allow-downgrade)"
		return 0
	fi
	die 9 "Kheira $old is installed; this is $1. Not installed (downgrade). Use --allow-downgrade to do it anyway."
}

install_main() {
	[ -n "$JOIN_ARG" ] || die 2 "usage: sh install.sh [--from <dir>] <join-arg> | --uninstall [--purge]"
	parse_join_arg "$JOIN_ARG"
	[ "$IMODE" != user ] || refuse_beside_system_install
	ARCH=$(deb_arch)
	command -v base64 >/dev/null 2>&1 || die 3 "need base64"
	WORK=$(mktemp -d "${TMPDIR:-/tmp}/trellis-install.XXXXXX")
	trap 'rm -rf "$WORK"' EXIT INT TERM

	# 1. SHA256SUMS must hash to the value pinned by the join argument before it is read.
	fetch SHA256SUMS "$WORK/SHA256SUMS"
	got=$(sha256_of "$WORK/SHA256SUMS")
	[ "$got" = "$SUMS_SHA" ] || die 5 "SHA256SUMS does not match the join argument (got $got); nothing installed"

	# 2. The .deb must hash to its SHA256SUMS line.
	debs=$(awk -v a="$ARCH" '{ n = $2; sub(/^\*/, "", n); if (n ~ ("^([A-Za-z0-9._-]+/)?trellis_[A-Za-z0-9.+~-]+_" a "\\.deb$")) print n }' "$WORK/SHA256SUMS")
	[ -n "$debs" ] || die 5 "SHA256SUMS lists no trellis .deb for $ARCH"
	[ "$(printf '%s\n' "$debs" | wc -l)" -eq 1 ] || die 5 "SHA256SUMS lists more than one trellis .deb for $ARCH"
	want=$(awk -v f="$debs" '{ n = $2; sub(/^\*/, "", n); if (n == f) print tolower($1) }' "$WORK/SHA256SUMS")
	deb="$WORK/${debs##*/}"
	fetch "$debs" "$deb"
	got=$(sha256_of "$deb")
	[ "$got" = "$want" ] || die 5 "$debs does not match SHA256SUMS (got $got); nothing installed"
	say "checksums ok: SHA256SUMS and $debs"
	new_ver=${debs##*/}
	new_ver=${new_ver#trellis_}
	check_downgrade "${new_ver%_"$ARCH".deb}"

	# 3. Install the package (postinst enables the unit; it starts only once core.toml exists).
	#    dpkg honours the caller's umask, and this script runs under 077 so secrets elsewhere stay private;
	#    the package's own paths must still be world-readable and executable: the agent user runs trellisd.
	if [ "$IMODE" = user ]; then
		unpack_user "$deb"
	else
		( umask 022; ${TRELLIS_DPKG:-dpkg -i} "$deb" ) || die 6 "package install failed"
		chmod 0755 "$ROOT/opt/trellis" "$BIN" 2>/dev/null || true
		for b in trellisd trellis-boot; do [ -f "$BIN/$b" ] && chmod 0755 "$BIN/$b"; done
		if [ -d "$ETC/policy" ]; then chmod -R a+rX "$ETC/policy"; fi
	fi
	[ -x "$BIN/trellisd" ] || die 6 "package did not install $BIN/trellisd"

	# 4. Config, auth key, invite, pin (0600, root), then `trellisd realm pin`.
	mkdir -p "$STATE/fleetd"
	chmod 0700 "$STATE" "$STATE/fleetd"
	write_config || die 6 "cannot write $ETC/core.toml"
	write_secret "$STATE/fleetd/authkey" "$AUTHKEY" || die 6 "cannot write the auth key file"
	if [ -n "$INVITE" ]; then
		write_secret "$STATE/fleetd/invite" "$INVITE" || die 6 "cannot write the invite file"
	fi
	printf '{"realm_id":"%s","realm_pub":"%s","epoch":%s,"overlord_node_key":"%s","overlord_host":"%s"}\n' \
		"$REALM_ID" "$REALM_PUB" "$EPOCH" "$OV_KEY" "$OV_HOST" >"$STATE/fleetd/pin.json"
	chmod 0600 "$STATE/fleetd/pin.json"
	"$BIN/trellisd" realm pin "$STATE/fleetd/pin.json" --state-dir "$STATE" ||
		die 6 "trellisd realm pin failed (pinned to another realm? run --uninstall --purge first)"

	# 5. Start the unit and wait for the join.
	if [ "$IMODE" = user ]; then
		# T178 order kept: stop, stage aux while the core is stopped, then (re)install and start the user unit.
		systemctl_ stop "$UNIT" >/dev/null 2>&1 || true
		stage_aux
		if [ "$NO_SERVICE" != 1 ]; then
			"$BIN/trellis-boot" install --mode user || die 6 "cannot install the user unit $UNIT"
			systemctl_ restart "$UNIT" || die 6 "cannot start $UNIT"
		fi
		if [ "$ISOLATION" = 1 ]; then
			# R33 card 4a: the ONE admin step. trellis-priv copies itself to a root-owned path and enables a socket-activated
			# unit whose socket only your uid may open. It serves account.create/delete and acl.apply under your Trellis folder.
			DATA_ROOT=$(dirname "$STATE")
			if [ "$(id -u)" = 0 ]; then SUDO=; else SUDO=sudo; fi
			$SUDO "$BIN/trellis-priv" install --owner-uid "$(id -u)" --root "$DATA_ROOT" --homes-dir "$DATA_ROOT/agents" --src "$BIN/trellis-priv" ||
				die 6 "cannot install the admin helper (trellis-priv install failed); Trellis itself is installed and runs as your user"
			echo "trellis install: isolation on: admin helper installed (trellis-priv-$(id -u).socket)"
		fi
	else
		systemctl_ daemon-reload || true
		systemctl_ enable "$UNIT" || die 6 "cannot enable $UNIT"
		# T178: stage aux while the core is stopped: ctl stage takes the ledger lock, and a second writer beside a running serve breaks its head.
		systemctl_ stop "$UNIT" >/dev/null 2>&1 || true
		stage_aux
		systemctl_ restart "$UNIT" || die 6 "cannot start $UNIT"
	fi
	say "installed; waiting up to ${WAIT_S}s for the link to $OV_HOST"
	i=0
	while :; do
		st=$("$BIN/trellisd" realm status --state-dir "$STATE" 2>/dev/null | tr -d '\r\n') || st=
		state=$(jget state "$st")
		node=$(jget node_id "$st")
		case "$state" in
		connected)
			say "joined realm $REALM_ID: link up, node ${node:-$("$BIN/trellisd" node pubkey --state-dir "$STATE" 2>/dev/null || echo unknown)}"
			exit 0
			;;
		quarantined)
			say "quarantined: $(jget reason "$st")"
			say "approve on the overlord console ($OV_HOST): sudo trellisd node approve ${node:-<node-id>}"
			exit 8
			;;
		esac
		i=$((i + 1))
		[ "$i" -lt "$WAIT_S" ] || die 7 "the link is not up after ${WAIT_S}s (last state ${state:-unknown}); see journalctl$([ "$IMODE" = user ] && echo " --user") -u $UNIT"
		sleep 1
	done
}

passwd_file() {
	if [ -n "${TRELLIS_PASSWD:-}" ]; then
		printf '%s\n' "$TRELLIS_PASSWD"
	elif [ -n "$ROOT" ]; then
		printf '%s\n' "$ROOT/etc/passwd"
	else
		printf '/etc/passwd\n'
	fi
}

group_file() {
	if [ -n "${TRELLIS_GROUP:-}" ]; then
		printf '%s\n' "$TRELLIS_GROUP"
	elif [ -n "$ROOT" ]; then
		printf '%s\n' "$ROOT/etc/group"
	else
		printf '/etc/group\n'
	fi
}

trellis_users() {
	pf=$(passwd_file)
	[ -r "$pf" ] || return 0
	awk -F: '$1 ~ /^trellis-a-/ { print $1 "\t" $6 }' "$pf"
}

trellis_groups() {
	gf=$(group_file)
	[ -r "$gf" ] || return 0
	awk -F: '$1 ~ /^trellis-a-/ { print $1 }' "$gf"
}

run_userdel() {
	if [ -n "${TRELLIS_USERDEL:-}" ]; then
		$TRELLIS_USERDEL "$1" >/dev/null 2>&1 || true
	elif command -v userdel >/dev/null 2>&1; then
		userdel "$1" >/dev/null 2>&1 || true
	elif [ -x /usr/sbin/userdel ]; then
		/usr/sbin/userdel "$1" >/dev/null 2>&1 || true
	fi
}

run_groupdel() {
	if [ -n "${TRELLIS_GROUPDEL:-}" ]; then
		$TRELLIS_GROUPDEL "$1" >/dev/null 2>&1 || true
	elif command -v groupdel >/dev/null 2>&1; then
		groupdel "$1" >/dev/null 2>&1 || true
	elif [ -x /usr/sbin/groupdel ]; then
		/usr/sbin/groupdel "$1" >/dev/null 2>&1 || true
	fi
}

remove_agent_users() {
	users=$(trellis_users)
	if [ -n "$users" ]; then
		printf '%s\n' "$users" | while IFS='	' read -r u h; do
			[ -n "$u" ] || continue
			if [ -z "$ROOT" ] && command -v pkill >/dev/null 2>&1; then
				pkill -KILL -u "$u" >/dev/null 2>&1 || true
			fi
			run_userdel "$u"
			run_groupdel "$u"
			agent=${u#trellis-a-}
			if [ -n "$h" ] && [ "$h" != "/" ]; then
				if [ -n "$ROOT" ]; then
					case "$h" in
					"$ROOT"/*) rm -rf "$h" ;;
					/*) rm -rf "$ROOT$h" ;;
					esac
				else
					rm -rf "$h"
				fi
			fi
			rm -rf "$HOMES/$agent" "$WORKSPACES/$agent"
		done
	fi
	groups=$(trellis_groups)
	if [ -n "$groups" ]; then
		printf '%s\n' "$groups" | while read -r g; do
			[ -n "$g" ] || continue
			run_groupdel "$g"
		done
	fi
	rm -rf "$HOMES" "$WORKSPACES"
	rmdir "$ROOT/srv/trellis" 2>/dev/null || true
}

check_leftovers() {
	left=0
	CHECK_NON_STATE=0
	if [ -e "$UNIT_FILE" ]; then
		echo "leftover service: $UNIT_FILE"
		left=$((left + 1))
		CHECK_NON_STATE=1
	fi
	if [ "$NO_SERVICE" != 1 ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
		if systemctl is-active --quiet "$UNIT" 2>/dev/null || systemctl is-enabled --quiet "$UNIT" 2>/dev/null; then
			echo "leftover service: $UNIT"
			left=$((left + 1))
			CHECK_NON_STATE=1
		fi
	fi
	bin_hit=0
	for b in "$BIN/trellisd" "$BIN/trellis-boot"; do
		if [ -e "$b" ]; then
			echo "leftover binary: $b"
			left=$((left + 1))
			CHECK_NON_STATE=1
			bin_hit=1
		fi
	done
	if [ "$bin_hit" = 0 ] && [ -e "$ROOT/opt/trellis" ]; then
		echo "leftover binary: $ROOT/opt/trellis"
		left=$((left + 1))
		CHECK_NON_STATE=1
	fi
	users=$(trellis_users)
	if [ -n "$users" ]; then
		for u in $(printf '%s\n' "$users" | awk -F'\t' '{print $1}'); do
			echo "leftover user: $u"
			left=$((left + 1))
			CHECK_NON_STATE=1
		done
	fi
	groups=$(trellis_groups)
	if [ -n "$groups" ]; then
		for g in $groups; do
			echo "leftover group: $g"
			left=$((left + 1))
			CHECK_NON_STATE=1
		done
	fi
	if [ -e "$HOMES" ]; then
		echo "leftover home: $HOMES"
		left=$((left + 1))
		CHECK_NON_STATE=1
	fi
	if [ -e "$WORKSPACES" ]; then
		echo "leftover workspace: $WORKSPACES"
		left=$((left + 1))
		CHECK_NON_STATE=1
	fi
	if [ -e "$ETC" ]; then
		echo "leftover config: $ETC"
		left=$((left + 1))
		CHECK_NON_STATE=1
	fi
	if [ -e "$STATE" ]; then
		echo "leftover state: $STATE"
		left=$((left + 1))
	fi
	if [ -e "$ARCHIVE" ]; then
		echo "leftover state: $ARCHIVE"
		left=$((left + 1))
	fi
	if [ "$left" -eq 0 ]; then
		say "check ok: nothing left"
		return 0
	fi
	return 1
}

# R33 user mode: leftovers are only this user's own files and unit (never /opt, /etc or agent OS users).
check_leftovers_user() {
	left=0
	for f in "$UNIT_FILE" "$BIN/trellisd" "$BIN/trellis-boot" "$HOMES" "$WORKSPACES" "$ETC" "$STATE" "$ARCHIVE"; do
		if [ -e "$f" ]; then
			echo "leftover: $f"
			left=$((left + 1))
		fi
	done
	if [ "$NO_SERVICE" != 1 ] && command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled --quiet "$UNIT" 2>/dev/null; then
		echo "leftover service: $UNIT (user)"
		left=$((left + 1))
	fi
	if [ "$left" -eq 0 ]; then
		say "check ok: nothing left"
		return 0
	fi
	return 1
}

uninstall_user() {
	systemctl_ disable --now "$UNIT" >/dev/null 2>&1 || true
	rm -f "$UNIT_FILE"
	systemctl_ daemon-reload >/dev/null 2>&1 || true
	rm -rf "$BIN"
	rm -f "$ETC/core.toml" "$ETC"/core.toml.bak-* "$ETC/.core.toml.new"
	if [ "$PURGE" = 1 ]; then
		rm -rf "$STATE" "$HOMES" "$WORKSPACES" "$ARCHIVE" "$ETC" "$(dirname "$BIN")/logs" "$(dirname "$BIN")/run"
		rmdir "$(dirname "$BIN")" 2>/dev/null || true
		say "removed the user unit, binaries, config and state"
		check_leftovers_user
	else
		say "removed the user unit and binaries; state kept in $STATE (--purge removes it)"
		return 0
	fi
}

uninstall_main() {
	systemctl_ disable --now "$UNIT" >/dev/null 2>&1 || true
	remove_agent_users
	if [ "$PURGE" = 1 ]; then op=--purge; else op=--remove; fi
	if [ -n "${TRELLIS_DPKG:-}" ]; then
		$TRELLIS_DPKG "$op" "$PKG" || true
	elif command -v dpkg >/dev/null 2>&1; then
		dpkg "$op" "$PKG" >/dev/null 2>&1 || true
	fi
	rm -rf "$ROOT/opt/trellis" "$RUN_DIR"
	rm -f "$UNIT_FILE" "$ETC/core.toml" "$ETC"/core.toml.bak-* "$ETC/.core.toml.new"
	systemctl_ daemon-reload >/dev/null 2>&1 || true
	if [ "$PURGE" = 1 ]; then
		rm -rf "$STATE" "$ARCHIVE" "$ETC"
		rmdir "$ROOT/var/lib/trellis" 2>/dev/null || true
		say "removed the service, binaries, config, agent users and state"
	else
		rmdir "$ETC" 2>/dev/null || true
		say "removed the service, binaries and agent users; state kept in $STATE (--purge removes it)"
	fi
	if check_leftovers; then
		return 0
	fi
	if [ "$PURGE" = 1 ] || [ "$CHECK_NON_STATE" -ne 0 ]; then
		return 1
	fi
	return 0
}

MODE=install FROM= JOIN_ARG= PURGE=0 NO_SERVICE=0 IMODE=user IMODE_SET=0 ISOLATION=0 ALLOW_DOWNGRADE=0
# The test-only TRELLIS_ROOT prefix predates user mode and means a rooted fake system tree: keep it on system mode unless --mode says otherwise.
[ -z "$ROOT" ] || IMODE=system
while [ $# -gt 0 ]; do
	case "$1" in
	--uninstall) MODE=uninstall ;;
	--check) MODE=check ;;
	--purge) PURGE=1 ;;
	--no-service) NO_SERVICE=1 ;;
	--isolation) ISOLATION=1 ;;
	--allow-downgrade) ALLOW_DOWNGRADE=1 ;;
	--mode)
		[ $# -ge 2 ] || die 2 "--mode needs user or system"
		case "$2" in user | system) IMODE=$2 IMODE_SET=1 ;; *) die 2 "--mode must be user (default, no root) or system (isolation, needs root), not $2" ;; esac
		shift
		;;
	--from)
		[ $# -ge 2 ] || die 2 "--from needs a directory"
		FROM=$2
		shift
		[ -d "$FROM" ] || die 2 "--from $FROM is not a directory"
		;;
	-h | --help)
		sed -n '2,47p' "$0"
		exit 0
		;;
	-*) die 2 "unknown option $1" ;;
	*)
		[ -z "$JOIN_ARG" ] || die 2 "only one join argument"
		JOIN_ARG=$1
		;;
	esac
	shift
done
[ "$PURGE" = 0 ] || [ "$MODE" = uninstall ] || die 2 "--purge goes with --uninstall"
[ "$ISOLATION" = 0 ] || [ "$IMODE" = user ] || die 2 "--isolation adds the admin helper to a user install; --mode system already has isolation"
[ "$MODE" != check ] || [ -z "$JOIN_ARG" ] || die 2 "--check takes no join argument"
[ "$(uname -s)" = Linux ] || die 3 "install.sh is for Linux; use install.ps1 on Windows"
# Run as root with no --mode (the install line printed by `trellisd node invite` is `sudo sh install.sh <join-arg>`): keep today's system install.
[ "$IMODE_SET" = 1 ] || [ "$(id -u)" != 0 ] || IMODE=system
if [ "$IMODE" = user ]; then
	[ "$(id -u)" != 0 ] || [ -n "${TRELLIS_ALLOW_ROOT_USER_MODE:-}" ] || die 3 "this is the user-level install; run it as your normal user, not root (for the root install use: sudo sh install.sh --mode system ...)"
	set_user_paths
else
	[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || die 3 "run as root (sudo sh install.sh --mode system ...)"
fi

if [ "$MODE" = uninstall ] && [ "$IMODE" = user ]; then
	uninstall_user
elif [ "$MODE" = check ] && [ "$IMODE" = user ]; then
	check_leftovers_user
elif [ "$MODE" = uninstall ]; then
	uninstall_main
elif [ "$MODE" = check ]; then
	check_leftovers
else
	install_main
fi
