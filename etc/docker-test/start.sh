#!/bin/bash
#
# Starts everything the tests need inside the test container (see Dockerfile), then the editor server.
#
#   docker run -it --privileged -v ~/repo/webide:/srv/webide -v /srv/webide/node_modules -p 80:80 cloudide
#
# --privileged is only needed for Docker in Docker (the docker tests), the rest works without it.
# Logs from the services goes to /var/log/webide-test/
#
# Arguments are passed on to server/server.js
# The domain defaults to 127.0.0.1 so that URLs made by the server (eg. by the serve API) can be reached from the host,
# where the headless client runs. Run with -e WEBIDE_DOMAIN=d80.johan.webide.se to use a real domain.
#

cd /srv/webide || { echo "#docker-test: /srv/webide is missing, did you forget to mount the repo? (-v ~/repo/webide:/srv/webide)"; exit 1; }

DOMAIN=${WEBIDE_DOMAIN:-127.0.0.1}
LOG=/var/log/webide-test
mkdir -p $LOG

# So the script can be run again (eg. after stopping server.js) without starting the services twice
function isRunning() {
	pgrep -f "^$1" > /dev/null
}

if [ ! -d node_modules/sockjs ]; then
	echo "#docker-test: Installing node modules (first run only) ..."
	npm ci || exit 1
fi

echo "#docker-test: Starting MariaDB ..."
service mariadb start

echo "#docker-test: Starting SSH/SFTP server ..."
mkdir -p /run/sshd
service ssh start

echo "#docker-test: Starting FTP server ..."
mkdir -p /var/run/vsftpd/empty
service vsftpd start

echo "#docker-test: Starting Mercurial server on 127.0.0.1:8010 ..."
isRunning "hg serve" || hg serve --daemon --address 127.0.0.1 --port 8010 --cwd /srv/hgtest/test --pid-file /run/hgserve.pid --errorlog $LOG/hgserve.log --config web.push_ssl=false --config "web.allow-push=*"

echo "#docker-test: Starting Docker daemon on 127.0.0.1:2376 ..."
# Plain TCP without TLS gives every user in the container root access to the Docker daemon, which is fine in a test container
if ! isRunning dockerd; then
	# A restarted container still has the pid files, and dockerd refuses to start if they exist
	rm -f /var/run/docker.pid /var/run/docker/containerd/containerd.pid
	dockerd -H unix:///var/run/docker.sock -H tcp://127.0.0.1:2376 > $LOG/dockerd.log 2>&1 &
	sleep 2
	isRunning dockerd || echo "#docker-test: WARNING: dockerd did not start (run the container with --privileged to get Docker in Docker). See $LOG/dockerd.log"
fi

echo "#docker-test: Starting nodejs_init.js ..."
# nodejs_init.js and server.js need the same domain, or the env variables of scripts in prod and dev will differ
isRunning "node nodejs_init.js" || node nodejs_init.js --trace-deprecation -insidedocker -domain $DOMAIN > $LOG/nodejs_init.log 2>&1 &

echo "#docker-test: Starting server.js ... (Ctrl+C to stop it, then run \"bash $0\" to start it again)"
node server/server.js --trace-deprecation -noguest -insidedocker -nonginx -pp 80 --port=80 -ip 0.0.0.0 -domain $DOMAIN "$@"

echo "#docker-test: server.js exited. Starting a shell so you can look around (exit to stop the container)"
exec bash
