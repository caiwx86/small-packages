#!/bin/sh
# Boot-time health check and self-healing for umdns on OpenWrt.
# Checks three things, from weakest to strongest:
#   1. package installed and enabled at boot
#   2. uci umdns.@umdns[-1].network contains lan
#   3. ubus object "umdns" is registered (the real sign it is serving)
#
# Usage:
#   umdns-boot-check.sh              # check and repair
#   umdns-boot-check.sh --check      # report only, never modify
#   umdns-boot-check.sh --wait=60    # wait up to 60s for lan to come up
#   umdns-boot-check.sh --install    # add boot hook to /etc/rc.local (idempotent)
#   umdns-boot-check.sh --uninstall  # remove boot hook from /etc/rc.local

TAG=umdns-boot-check
RC=${RC_FILE:-/etc/rc.local}
RC_LINE='/usr/bin/umdns-boot-check.sh --wait=60 >/dev/null 2>&1 &'
WAIT=30
MODE=fix

say() {
	logger -t "$TAG" "$*"
	echo "$*"
}

umdns_up() {
	ubus list 2>/dev/null | grep -qw umdns
}
case "$1" in
	--install)
		[ -f "$RC" ] || printf '#!/bin/sh\n\nexit 0\n' > "$RC"
		if grep -q 'umdns-boot-check.sh' "$RC"; then
			say "boot hook already present in $RC"
			exit 0
		fi
		tmp="${RC}.ros_hosts.$$"
		awk -v line="$RC_LINE" '
			/^exit 0/ && !done { print line; print ""; done = 1 }
			{ print }
			END { if (!done) print line }
		' "$RC" > "$tmp" || { rm -f "$tmp"; exit 1; }
		cat "$tmp" > "$RC"
		rm -f "$tmp"
		say "added boot hook to $RC"
		exit 0
		;;
	--uninstall)
		[ -f "$RC" ] || exit 0
		grep -q 'umdns-boot-check.sh' "$RC" || exit 0
		tmp="${RC}.ros_hosts.$$"
		grep -v 'umdns-boot-check.sh' "$RC" > "$tmp"
		cat "$tmp" > "$RC"
		rm -f "$tmp"
		say "removed boot hook from $RC"
		exit 0
		;;
	--check|--status) MODE=check ;;
	--wait=*)
		WAIT=${1#--wait=}
		case "$WAIT" in ''|*[!0-9]*) WAIT=30;; esac
		;;
esac

# Wait for the lan interface so umdns binds the right device even when Wi-Fi
# comes up later than boot.
i=0
while [ "$i" -lt "$WAIT" ]; do
	ifstatus lan 2>/dev/null | grep -q '"l3_device"' && break
	i=$((i + 1))
	sleep 1
done

if [ ! -x /etc/init.d/umdns ]; then
	say "ERROR: umdns is not installed"
	exit 1
fi

if ! /etc/init.d/umdns enabled; then
	if [ "$MODE" = "check" ]; then
		say "umdns is NOT enabled at boot"
	else
		/etc/init.d/umdns enable
		say "enabled umdns at boot"
	fi
fi

network=$(uci -q get 'umdns.@umdns[-1].network')
case " $network " in
	*" lan "*) ;;
	*)
		if [ "$MODE" = "check" ]; then
			say "umdns network='$network' does not include lan"
		else
			uci add_list 'umdns.@umdns[-1].network'='lan'
			uci commit umdns
			say "added lan to umdns.network"
		fi
		;;
esac

if umdns_up; then
	say "umdns OK (ubus registered, network='$network')"
	exit 0
fi

if [ "$MODE" = "check" ]; then
	say "umdns is NOT running"
	exit 1
fi

say "umdns not responding, restarting..."
/etc/init.d/umdns restart >/dev/null 2>&1
sleep 2
if umdns_up; then
	say "umdns recovered"
	exit 0
fi

say "ERROR: umdns failed to start"
exit 1
