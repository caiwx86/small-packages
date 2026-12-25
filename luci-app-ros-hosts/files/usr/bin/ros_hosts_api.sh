#!/bin/sh
# Pure POSIX shell RouterOS API client (plain API on port 8728, no MD5 challenge).
# Prints "MAC|ADDRESS|HOSTNAME|COMMENT" for every DHCP server lease.
# Needs only BusyBox applets (nc, hexdump, timeout, mktemp, mkfifo) - no Lua.

host=${1:-10.0.10.1}
port=${2:-8728}
user=${3:-admin}
pass=${4:-}

command -v nc >/dev/null 2>&1 || { echo "nc is required" >&2; exit 1; }
command -v hexdump >/dev/null 2>&1 || { echo "hexdump is required" >&2; exit 1; }

tdir=$(mktemp -d /tmp/ros_api.XXXXXX) || exit 1
fifo_in="$tdir/in"
resp="$tdir/resp"
mkfifo "$fifo_in" || { rm -rf "$tdir"; exit 1; }

timeout 12 nc "$host" "$port" < "$fifo_in" > "$resp" 2>/dev/null &
ncpid=$!
exec 3>"$fifo_in"
rm -f "$fifo_in"

cleanup() {
	exec 3>&- 2>/dev/null
	kill "$ncpid" 2>/dev/null
	wait "$ncpid" 2>/dev/null
	rm -rf "$tdir"
}
trap cleanup EXIT

# Emit length-prefixed RouterOS API words followed by the empty terminator word.
write_sentence() {
	for w in "$@"; do
		n=${#w}
		if [ "$n" -lt 128 ]; then
			printf "\\$(printf '%03o' "$n")"
		elif [ "$n" -lt 16384 ]; then
			printf "\\$(printf '%03o' "$((128 + n / 256))")\\$(printf '%03o' "$((n % 256))")"
		elif [ "$n" -lt 2097152 ]; then
			printf "\\$(printf '%03o' "$((192 + n / 65536))")\\$(printf '%03o' "$(((n / 256) % 256))")\\$(printf '%03o' "$((n % 256))")"
		else
			printf "\\$(printf '%03o' "$((224 + n / 16777216))")\\$(printf '%03o' "$(((n / 65536) % 256))")\\$(printf '%03o' "$(((n / 256) % 256))")\\$(printf '%03o' "$((n % 256))")"
		fi
		printf '%s' "$w"
	done
	printf '\000'
}

# Step 1: plain API login. Keep the write end open until !done arrives.
write_sentence "/login" "=name=$user" "=password=$pass" >&3
i=0
while [ "$i" -lt 8 ]; do
	if [ -s "$resp" ] && [ "$(wc -c < "$resp" | tr -d ' ')" -ge 6 ]; then
		break
	fi
	kill -0 "$ncpid" 2>/dev/null || break
	sleep 1
	i=$((i + 1))
done
if [ ! -s "$resp" ]; then
	echo "no login response from $host:$port" >&2
	exit 1
fi
case "$(cat "$resp")" in
	*'!done'*) ;;
	*) echo "ROS API login failed" >&2; exit 1 ;;
esac

# Step 2: request DHCP lease records. BusyBox nc closes the socket on stdin EOF,
# so keep the write end open until the final !done terminator arrives.
tail_is_done() {
	[ "$(tail -c 7 "$resp" | hexdump -v -e '1/1 "%u\n"' | tr '\n' ',')" = "5,33,100,111,110,101,0," ]
}

base=$(wc -c < "$resp" | tr -d ' ')
write_sentence "/ip/dhcp-server/lease/print" "=.proplist=mac-address,address,host-name,comment" >&3
i=0
while [ "$i" -lt 8 ]; do
	size=$(wc -c < "$resp" | tr -d ' ')
	if [ "$size" -gt "$base" ] && tail_is_done; then
		break
	fi
	kill -0 "$ncpid" 2>/dev/null || break
	sleep 1
	i=$((i + 1))
done
exec 3>&-
wait "$ncpid" 2>/dev/null

[ -s "$resp" ] || { echo "empty response from $host:$port (connection failed)" >&2; exit 1; }
if ! tail_is_done; then
	echo "incomplete response from $host:$port" >&2
	exit 1
fi

# Decode the RouterOS length-prefixed wire format from the raw byte stream.
# hexdump turns every byte into one decimal line; awk reassembles the words.
hexdump -v -e '1/1 "%u\n"' "$resp" | awk '
	{ b[NR] = $1 + 0 }
	function emit() {
		if (nw == 0) return
		if (w[1] == "!re") {
			mac = addr = name = comment = ""
			for (j = 2; j <= nw; j++) {
				if (index(w[j], "=mac-address=") == 1)  mac = substr(w[j], 14)
				else if (index(w[j], "=address=") == 1)    addr = substr(w[j], 10)
				else if (index(w[j], "=host-name=") == 1)  name = substr(w[j], 12)
				else if (index(w[j], "=comment=") == 1)    comment = substr(w[j], 10)
			}
			if (mac != "") out[++n] = mac "|" addr "|" name "|" comment
		}
		else if (w[1] == "!done") {
			done++
		}
		else if (w[1] == "!trap" || w[1] == "!fatal") {
			print "ROS API query failed: " w[1] > "/dev/stderr"
			bad = 1
		}
		nw = 0
	}
	END {
		pos = 1
		total = NR
		nw = 0
		n = 0
		done = 0
		bad = 0
		while (pos <= total) {
			c = b[pos++]
			if (c == 0) { emit(); continue }
			if (c < 128) len = c
			else if (c < 192) {
				if (pos > total) { bad = 1; break }
				len = (c - 128) * 256 + b[pos++]
			}
			else if (c < 224) {
				if (pos + 1 > total) { bad = 1; break }
				len = (c - 192) * 65536 + b[pos] * 256 + b[pos + 1]
				pos += 2
			}
			else {
				if (pos + 2 > total) { bad = 1; break }
				len = (c - 224) * 16777216 + b[pos] * 65536 + b[pos + 1] * 256 + b[pos + 2]
				pos += 3
			}
			if (len < 0 || pos + len - 1 > total) { bad = 1; break }
			s = ""
			for (k = 1; k <= len; k++) s = s sprintf("%c", b[pos++])
			w[++nw] = s
		}
		if (!bad) emit()
		if (bad || done < 2) {
			print "incomplete RouterOS API response" > "/dev/stderr"
			exit 1
		}
		for (i = 1; i <= n; i++) print out[i]
	}
'
