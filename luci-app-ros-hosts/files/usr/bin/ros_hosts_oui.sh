#!/bin/sh
# Local OUI/vendor dictionary loader for MAC-based device identification.
#
# All lookups are offline. Three sources are merged into a normalized cache;
# later sources override earlier ones for the same OUI:
#   /usr/share/ros_hosts/oui.db     built-in dictionary shipped with the package
#   /etc/ros_hosts.oui.txt          optional full IEEE oui.txt dump
#   /etc/ros_hosts.oui              user dictionary, editable from LuCI
#
# Cache format: OUI|Vendor (OUI = 6 uppercase hex digits).
#
# Usage:
#   ros_hosts_oui.sh --load            rebuild the normalized cache
#   ros_hosts_oui.sh --status          report entry counts per source
#   ros_hosts_oui.sh --lookup          read MACs on stdin, print MAC|Vendor
#   ros_hosts_oui.sh --get             print the user dictionary
#   ros_hosts_oui.sh --set             read new user dictionary from stdin
#   ros_hosts_oui.sh --vendors         print OUI|Vendor cache contents

BUILTIN=${OUI_BUILTIN:-/usr/share/ros_hosts/oui.db}
IEEE=${OUI_IEEE:-/etc/ros_hosts.oui.txt}
CUSTOM=${OUI_CUSTOM:-/etc/ros_hosts.oui}
CACHE=${OUI_CACHE:-/tmp/ros_hosts.oui.cache}
STAMP=${OUI_STAMP:-/tmp/ros_hosts.oui.stamp}

# "OUI|Vendor" style files (built-in and user dictionary).
norm_pairs() {
	awk -F'|' '
	function clean(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
	/^[ \t]*#/ { next }
	{
		oui = toupper(clean($1)); vendor = clean($2)
		gsub(/[-:.]/, "", oui)
		if (length(oui) != 6 || oui !~ /^[0-9A-F]+$/ || vendor == "") next
		gsub(/[|\t\r]/, " ", vendor)
		print oui "|" vendor
	}' "$1" 2>/dev/null
}

# Official IEEE oui.txt: "00-00-00   (hex)  Xerox Corporation"
norm_ieee() {
	awk '
	{
		oui = toupper($1)
		gsub(/-/, "", oui)
		if (length(oui) != 6 || oui !~ /^[0-9A-F]+$/) next
		if ($2 != "(hex)" && $2 != "(base") next
		start = ($2 == "(base" ? 4 : 3)
		vendor = ""
		for (i = start; i <= NF; i++) vendor = vendor (i > start ? " " : "") $i
		gsub(/^[ \t]+|[ \t]+$|[|\t\r]/, "", vendor)
		if (vendor != "") print oui "|" vendor
	}' "$1" 2>/dev/null
}

# Rebuild the cache only when one of the source files changed. Re-sorting tens
# of thousands of OUI lines on every 5-minute sync would waste router CPU.
sources_stamp() {
	local f s=""
	for f in "$BUILTIN" "$IEEE" "$CUSTOM"; do
		if [ -f "$f" ]; then
			s="$s $(stat -c '%Y:%s' "$f" 2>/dev/null || printf '?')"
		else
			s="$s missing"
		fi
	done
	printf '%s' "$s"
}

load_dict() {
	local tmp="${CACHE}.tmp.$$" stamp
	stamp=$(sources_stamp)
	if [ -f "$CACHE" ] && [ -f "$STAMP" ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$stamp" ]; then
		return 0
	fi
	{
		[ -f "$BUILTIN" ] && norm_pairs "$BUILTIN"
		[ -f "$IEEE" ] && norm_ieee "$IEEE"
		[ -f "$CUSTOM" ] && norm_pairs "$CUSTOM"
	} | awk -F'|' '{ d[$1] = $2 } END { for (k in d) print k "|" d[k] }' | sort > "$tmp" || {
		rm -f "$tmp"
		return 1
	}
	mv -f "$tmp" "$CACHE" || { rm -f "$tmp"; return 1; }
	printf '%s' "$stamp" > "$STAMP"
	return 0
}

count_source() {
	local f="$1" kind="$2" n=0
	[ -f "$f" ] || { echo 0; return; }
	if [ "$kind" = "ieee" ]; then
		n=$(norm_ieee "$f" | wc -l)
	else
		n=$(grep -cv '^[ \t]*#' "$f" 2>/dev/null)
		[ -n "$n" ] || n=0
	fi
	printf '%s' "$n" | tr -d ' '
}

# A locally administered MAC has bit 1 of the first byte set; IEEE never
# assigns an OUI for those, so lookups return an explicit "Local" tag.

case "$1" in
	--load)
		load_dict || { echo "cannot build OUI dictionary cache" >&2; exit 1; }
		echo "loaded $(wc -l < "$CACHE" | tr -d ' ') OUI entries into $CACHE"
		;;
	--status)
		[ -f "$CACHE" ] || load_dict >/dev/null 2>&1
		echo "builtin=$(count_source "$BUILTIN" pairs)"
		echo "ieee=$(count_source "$IEEE" ieee)"
		echo "custom=$(count_source "$CUSTOM" pairs)"
		echo "total=$([ -f "$CACHE" ] && wc -l < "$CACHE" | tr -d ' ' || echo 0)"
		;;
	--vendors)
		[ -f "$CACHE" ] || load_dict >/dev/null 2>&1
		[ -f "$CACHE" ] && cat "$CACHE"
		;;
	--lookup)
		[ -f "$CACHE" ] || load_dict >/dev/null 2>&1
		if [ -f "$CACHE" ]; then
			awk -F'|' '
			function local_mac(s, c) {
				c = toupper(substr(s, 2, 1))
				return (c == "2" || c == "3" || c == "6" || c == "7" ||
				        c == "A" || c == "B" || c == "E" || c == "F")
			}
			NR==FNR { d[$1] = $2; next }
			{
				mac = toupper($1)
				gsub(/[-:.]/, "", mac)
				oui = substr(mac, 1, 6)
				if (d[oui] != "") print $1 "|" d[oui]
				else if (local_mac(mac)) print $1 "|Local"
			}' "$CACHE" -
		fi
		;;
	--get)
		[ -f "$CUSTOM" ] && cat "$CUSTOM"
		;;
	--set)
		tmp="${CUSTOM}.tmp.$$"
		awk -F'|' '
		function clean(s) { gsub(/^[ \t]+|[ \t]+$/, "", s); return s }
		/^[ \t]*#/ { print; next }
		{
			oui = toupper(clean($1)); vendor = clean($2)
			gsub(/[-:.]/, "", oui)
			if (length(oui) != 6 || oui !~ /^[0-9A-F]+$/ || vendor == "") next
			gsub(/[|\t\r]/, " ", vendor)
			print oui "|" vendor
		}' > "$tmp" || { rm -f "$tmp"; exit 1; }
		mv -f "$tmp" "$CUSTOM" || { rm -f "$tmp"; exit 1; }
		load_dict || exit 1
		echo "saved $(norm_pairs "$CUSTOM" | wc -l | tr -d ' ') custom OUI entries"
		;;
	*)
		echo "usage: $0 --load | --status | --lookup | --get | --set | --vendors" >&2
		exit 1
		;;
esac
