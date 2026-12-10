#!/bin/sh
# Railway starts this image as root (RAILWAY_RUN_UID=0) so it can bind port 25.
# When inbound SMTP is on an unprivileged port, or turned off, hand the
# process to the node user. Port 25 stays root: Railway cannot grant
# CAP_NET_BIND_SERVICE. The Node process logs that, and the docs say how to
# move SMTP off port 25.
set -eu
port="${SMTP_INBOUND_PORT:-25}"
case "$port" in
	""|*[!0-9]*) port=25 ;;
esac
if [ "$(id -u)" = 0 ] && { [ "$port" -eq 0 ] || [ "$port" -ge 1024 ]; }; then
	if [ -d /data ]; then
		chown -R node:node /data
	fi
	exec runuser -u node -- "$@"
fi
exec "$@"
