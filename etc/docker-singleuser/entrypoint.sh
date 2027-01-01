#!/bin/sh
# Starts the editor server for a single user (used by Dockerfile.singleuser)

# Run as the owner of /workspace so that new files don't end up owned by root.
# Docker Desktop and rootless Docker show the folder as owned by root, in which case we stay root.
if [ "$(id -u)" = "0" ]; then
	workspace_uid=$(stat -c %u /workspace)
	if [ "$workspace_uid" != "0" ]; then
		exec setpriv --reuid="$workspace_uid" --regid="$(stat -c %g /workspace)" --clear-groups "$0" "$@"
	fi
fi

user="$WEBIDE_USER" # Defaults to admin, set in Dockerfile.singleuser
password="${WEBIDE_PASSWORD:-$(node -p 'require("crypto").randomBytes(12).toString("hex")')}"

echo ""
if [ -z "$WEBIDE_PASSWORD" ]; then
	echo "Open the editor: http://localhost:8080/?user=$user&pw=$password"
else
	echo "Open the editor: http://localhost:8080/ and login as $user"
fi
echo ""

# -crazy: allow the user worker to run as root (when /workspace is owned by root)
cd /opt/webide/server && exec node server.js \
	--username="$user" --password="$password" --workspace=/workspace \
	--ip=0.0.0.0 --port=8080 --loglevel="${WEBIDE_LOGLEVEL:-4}" \
	-insidedocker -nonginx -noguest -nobroadcast -no-remote-files -crazy "$@"
