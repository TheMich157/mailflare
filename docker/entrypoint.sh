#!/bin/sh
# Railway starts this image as root (RAILWAY_RUN_UID=0) so it can bind
# privileged ports. Inbound SMTP defaults to 25, IMAP to 993 and 143, and
# submission to 465 and 587. Any one of those below 1024 keeps the process
# root: Railway cannot grant CAP_NET_BIND_SERVICE. Move every one to 0 or
# 1024+ (and forward the public ports) before dropping RAILWAY_RUN_UID.
set -eu
privileged=0
check_port() {
	port="$1"
	case "$port" in
		""|*[!0-9]*) return ;;
	esac
	if [ "$port" -gt 0 ] && [ "$port" -lt 1024 ]; then privileged=1; fi
}
check_port "${SMTP_INBOUND_PORT:-25}"
check_port "${IMAP_PORT:-993}"
check_port "${IMAP_PORT_STARTTLS:-143}"
check_port "${SMTPS_PORT:-465}"
check_port "${SUBMISSION_PORT:-587}"
if [ "$(id -u)" = 0 ] && [ "$privileged" -eq 0 ]; then
	if [ -d /data ]; then
		chown -R node:node /data
	fi
	exec runuser -u node -- "$@"
fi
exec "$@"
