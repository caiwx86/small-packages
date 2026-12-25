#!/bin/sh
# Keep manual device names across OpenWrt sysupgrade.
#
# UCI (/etc/config/ros_hosts -> general.extra_hosts) is the live data source,
# but it is a single point of failure: a "do not keep configuration" upgrade,
# a firmware switch or an ipk reinstall that overwrites the config can wipe it.
# This script mirrors it into a plain backup file that is registered in both
# sysupgrade keep mechanisms, and restores UCI from that backup when the
# extra_hosts option has disappeared.
#
# Usage:
#   ros_hosts_persist.sh --check       # reconcile UCI <-> backup (default)
#   ros_hosts_persist.sh --install     # register keep entries, then --check
#   ros_hosts_persist.sh --uninstall   # unregister keep entries (keep backup)
#   ros_hosts_persist.sh --status      # report protection state

CONFIG=ros_hosts
BACKUP=${BACKUP_FILE:-/etc/ros_hosts.backup}
KEEP=${KEEP_FILE:-/lib/upgrade/keep.d/luci-app-ros-hosts}
SYSUP=${SYSUPGRADE_CONF:-/etc/sysupgrade.conf}
LOG=${LOG_FILE:-/tmp/ros_hosts.log}
TAG=ros_hosts
MARK='# luci-app-ros-hosts: keep manual device names across sysupgrade'
ENTRY_CONFIG='/etc/config/ros_hosts'
ENTRY_BACKUP='/etc/ros_hosts.backup'

say() { echo "$*"; }
log_line() {
	local ts
	ts=$(date '+%Y-%m-%d %H:%M:%S')
	printf '%s [INFO] %s\n' "$ts" "$*" >> "$LOG" 2>/dev/null
	logger -t "$TAG" "$*" 2>/dev/null
}

# Normalize UCI values or backup lines into "MAC NAME" (one per line).
normalize() {
	awk '
	function clean(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
	{
		line = clean($0)
		if (line == "") next
		mac = toupper(clean($1))
		name = line
		sub(/^[^ \t]+[ \t]+/, "", name)
		name = clean(name)
		gsub(/[|\r\t]/, " ", name)
		if (mac ~ /^[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]:[0-9A-F][0-9A-F]$/ && name != "")
			print mac, name
	}'
}

# BusyBox uci drops an option entirely when it is set to an empty value, so
# "no extra_hosts" is ambiguous: the user removed every name, or the whole
# config was lost. extra_hosts_seen is a sentinel written whenever this plugin
# manages the names; it lives in /etc/config/ros_hosts, so it survives a
# config-preserving upgrade but disappears with a wiped config.
uci_has_extra() {
	uci -q get "$CONFIG.general.extra_hosts" >/dev/null 2>&1
}

has_seen() {
	[ "$(uci -q get "$CONFIG.general.extra_hosts_seen" 2>/dev/null)" = "1" ]
}

ensure_seen() {
	has_seen && return 0
	uci -q set "$CONFIG.general.extra_hosts_seen=1" 2>/dev/null
	uci commit "$CONFIG" 2>/dev/null
}

read_uci() {
	uci -q get "$CONFIG.general.extra_hosts" 2>/dev/null | normalize
}

count_lines() {
	local n
	n=$(grep -c . "$1" 2>/dev/null) || n=0
	case "$n" in ''|*[!0-9]*) n=0 ;; esac
	printf '%s' "$n"
}

# Atomic, no-op-if-unchanged write. Never truncates the backup with a partial
# value: the temp file is fully written before it is moved into place.
write_backup() {
	local content="$1" tmp="${BACKUP}.tmp.$$"
	if [ -n "$content" ]; then
		printf '%s\n' "$content" > "$tmp" 2>/dev/null || { rm -f "$tmp"; return 1; }
	else
		: > "$tmp" 2>/dev/null || { rm -f "$tmp"; return 1; }
	fi
	if [ -f "$BACKUP" ] && cmp -s "$tmp" "$BACKUP"; then
		rm -f "$tmp"
		return 0
	fi
	mv -f "$tmp" "$BACKUP" 2>/dev/null || { rm -f "$tmp"; return 1; }
	return 0
}

reconcile() {
	local cur n
	cur=$(read_uci)

	# Non-empty names: UCI is authoritative, mirror it into the backup.
	if [ -n "$cur" ]; then
		write_backup "$cur" || { say "ERROR: cannot write $BACKUP"; return 1; }
		ensure_seen
		n=$(count_lines "$BACKUP")
		say "backup OK: $n manual name(s) in $BACKUP"
		return 0
	fi

	# No names in UCI. The sentinel tells us whether this is an intact config
	# whose names the user removed, or a default config that replaced a lost
	# one (BusyBox uci also drops options set to empty, hence the sentinel).
	if has_seen; then
		write_backup ""
		say "no manual names (backup cleared)"
		return 0
	fi

	if [ ! -s "$BACKUP" ]; then
		ensure_seen
		say "no manual names and no backup; nothing to restore"
		return 0
	fi
	cur=$(normalize < "$BACKUP")
	if [ -z "$cur" ]; then
		ensure_seen
		say "backup contains no valid names; nothing to restore"
		return 0
	fi
	uci -q set "$CONFIG.general.extra_hosts=$cur" || {
		say "ERROR: cannot restore extra_hosts into UCI"
		return 1
	}
	uci commit "$CONFIG" || { say "ERROR: uci commit failed"; return 1; }
	ensure_seen
	n=$(printf '%s\n' "$cur" | grep -c .)
	log_line "restored $n manual name(s) from $BACKUP (config was lost)"
	say "restored $n manual name(s) from $BACKUP"
	return 0
}

add_keep_entries() {
	local tmp
	[ -f "$SYSUP" ] || : > "$SYSUP" 2>/dev/null || return 1
	tmp="${SYSUP}.ros_hosts.$$"
	cp "$SYSUP" "$tmp" 2>/dev/null || return 1
	grep -qxF "$ENTRY_CONFIG" "$tmp" || printf '%s\n' "$MARK" "$ENTRY_CONFIG" >> "$tmp"
	grep -qxF "$ENTRY_BACKUP" "$tmp" || printf '%s\n' "$ENTRY_BACKUP" >> "$tmp"
	if cmp -s "$tmp" "$SYSUP"; then
		rm -f "$tmp"
		say "sysupgrade keep entries already present in $SYSUP"
	else
		cat "$tmp" > "$SYSUP" 2>/dev/null || { rm -f "$tmp"; return 1; }
		rm -f "$tmp"
		say "added sysupgrade keep entries to $SYSUP"
	fi

	# keep.d is read by /sbin/sysupgrade independently of sysupgrade.conf.
	mkdir -p "$(dirname "$KEEP")" 2>/dev/null
	printf '%s\n%s\n' "$ENTRY_CONFIG" "$ENTRY_BACKUP" > "$KEEP" 2>/dev/null || return 1
	say "wrote $KEEP"
	return 0
}

remove_keep_entries() {
	local tmp
	[ -f "$SYSUP" ] || return 0
	grep -qxF "$ENTRY_BACKUP" "$SYSUP" 2>/dev/null || return 0
	tmp="${SYSUP}.ros_hosts.$$"
	grep -v -e "^$MARK\$" -e "^$ENTRY_CONFIG\$" -e "^$ENTRY_BACKUP\$" "$SYSUP" > "$tmp" 2>/dev/null || {
		rm -f "$tmp"; return 1
	}
	cat "$tmp" > "$SYSUP"
	rm -f "$tmp"
	say "removed sysupgrade keep entries from $SYSUP (backup file kept)"
	return 0
}

case "$1" in
	--install)
		add_keep_entries || exit 1
		reconcile || exit 1
		;;
	--uninstall)
		remove_keep_entries || exit 1
		;;
	--status)
		n=$(count_lines "$BACKUP")
		say "backup_count=$n"
		say "backup_file=$([ -f "$BACKUP" ] && echo yes || echo no)"
		say "uci_extra_hosts=$(uci_has_extra && echo yes || echo no)"
		say "uci_sentinel=$(has_seen && echo yes || echo no)"
		say "sysupgrade_conf=$(grep -qxF "$ENTRY_BACKUP" "$SYSUP" 2>/dev/null && echo yes || echo no)"
		say "keep_d=$([ -f "$KEEP" ] && echo yes || echo no)"
		;;
	--check|'')
		reconcile || exit 1
		;;
	*)
		echo "usage: $0 --check | --install | --uninstall | --status" >&2
		exit 1
		;;
esac
