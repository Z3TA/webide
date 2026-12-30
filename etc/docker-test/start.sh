#!/bin/bash
#
# Starts everything the tests need inside the test container (see Dockerfile), then the editor server.
#
#   docker run -it --privileged -v ~/repo/webide:/srv/webide -v /srv/webide/node_modules -p 80:80 -p 443:443 cloudide
#
# --privileged is only needed for Docker in Docker (the docker tests), the rest works without it.
# Logs from the services goes to /var/log/webide-test/
#
# Arguments are passed on to server/server.js
# The domain defaults to 127.0.0.1 so that URLs made by the server (eg. by the serve API) can be reached from the host,
# where the headless client runs. Run with -e WEBIDE_DOMAIN=d80.johan.webide.se to use a real domain.
#
# Nginx is in front of server.js (which listens on 127.0.0.1:8099), using the configs in etc/nginx:
#  * http://localhost/ and http://127.0.0.1/ always work (etc/nginx/webide-dev.se.nginx), the headless client uses them
#  * With WEBIDE_DOMAIN, the domain gets etc/nginx/webide.se.nginx (installed by etc/nginx/install.sh)
#    If /srv/webide/secrets/ssl-config.json (made by get-ssl-domain.js, or the file in WEBIDE_SSL_CONFIG) has a certificate for the domain, it's installed in
#    /etc/letsencrypt/live/ and the domain is served over https. Otherwise over http.
#    server.js then also makes nginx configs for each user (username.domain)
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

# The image makes a new ssh key for ltest1 on every build, and the key has to be added to the Github test account (for cloneFromGithubAndPush).
# Keep the first key with the other secrets in the mounted repo (git ignores it), so it survives rebuilds
SAVED_SSH=/srv/webide/secrets/docker-test-ssh/ltest1
if [ -f $SAVED_SSH/id_rsa ]; then
	cp $SAVED_SSH/id_rsa $SAVED_SSH/id_rsa.pub /home/ltest1/.ssh/
	chown ltest1:ltest1 /home/ltest1/.ssh/id_rsa /home/ltest1/.ssh/id_rsa.pub
	chmod 600 /home/ltest1/.ssh/id_rsa
else
	mkdir -p $SAVED_SSH && chmod 700 /srv/webide/secrets /srv/webide/secrets/docker-test-ssh $SAVED_SSH
	cp /home/ltest1/.ssh/id_rsa /home/ltest1/.ssh/id_rsa.pub $SAVED_SSH/ && chmod 600 $SAVED_SSH/id_rsa
	echo "#docker-test: Saved ltest1's ssh key in secrets/docker-test-ssh/ltest1/ (it's kept between rebuilds). Add it to the Github test account:"
	cat $SAVED_SSH/id_rsa.pub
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

echo "#docker-test: Configuring nginx ..."
SERVER_ARGS="-nonginx"
PUBLIC_PORT=80
# Start clean, server.js makes the user sites again when the users log in
rm -f /etc/nginx/sites-enabled/*

# Plain http on localhost and 127.0.0.1
sed "s/server_name webide-dev.se;/server_name localhost 127.0.0.1;/" etc/nginx/webide-dev.se.nginx > /etc/nginx/sites-available/localhost.nginx
ln -sf /etc/nginx/sites-available/localhost.nginx /etc/nginx/sites-enabled/localhost

if [ -n "$WEBIDE_DOMAIN" ]; then
	# Let server.js make nginx configs for the users
	SERVER_ARGS=""
	
	# server.js makes the user sites again when the users log in, and only enables SSL if there's a certificate for them,
	# so remove what an earlier start (maybe with another certificate) left behind
	for USERHOME in /home/*/; do
		if [ -d "$USERHOME.webide" ]; then
			rm -f /etc/nginx/sites-available/$(basename $USERHOME).$DOMAIN.nginx
			rm -f /etc/letsencrypt/live/$(basename $USERHOME).$DOMAIN
		fi
	done
	
	CERT_TYPE=$(node etc/docker-test/install_cert.js ${WEBIDE_SSL_CONFIG:-/srv/webide/secrets/ssl-config.json} $DOMAIN)
	if [ -n "$CERT_TYPE" ]; then
		echo "#docker-test: Installed the certificate ($CERT_TYPE) for $DOMAIN in /etc/letsencrypt/live/$DOMAIN/"
		PUBLIC_PORT=443
		bash etc/nginx/install.sh $DOMAIN -dev > $LOG/nginx_install.log 2>&1
		
		if [ "$CERT_TYPE" == "wildcard" ]; then
			# The signup site and user sites (username.domain) look for their own certificates, the wildcard covers them all
			mkdir -p /etc/ssl/certs/letsencrypt /etc/ssl/private
			cp /etc/letsencrypt/live/$DOMAIN/fullchain.pem /etc/ssl/certs/letsencrypt/signup.$DOMAIN.crt
			cp /etc/letsencrypt/live/$DOMAIN/privkey.pem /etc/ssl/private/signup.$DOMAIN.key
			for USERHOME in /home/*/; do
				if [ -d "$USERHOME.webide" ]; then
					ln -sfn /etc/letsencrypt/live/$DOMAIN /etc/letsencrypt/live/$(basename $USERHOME).$DOMAIN
				fi
			done
		else
			echo "#docker-test: The certificate does not cover subdomains, disabling signup.$DOMAIN (run get-ssl-domain.js --force on the host to get a wildcard certificate)"
			rm -f /etc/nginx/sites-enabled/signup.$DOMAIN
		fi
	else
		echo "#docker-test: No certificate for $DOMAIN, serving it over http"
		bash etc/nginx/install.sh $DOMAIN -dev -nossl > $LOG/nginx_install.log 2>&1
	fi
fi

if nginx -t > $LOG/nginx_test.log 2>&1; then
	if isRunning "nginx: master"; then service nginx reload; else service nginx start; fi
else
	echo "#docker-test: WARNING: nginx config has errors, nginx not started:"
	cat $LOG/nginx_test.log
fi

echo "#docker-test: Starting server.js ... (Ctrl+C to stop it, then run \"bash $0\" to start it again)"
node server/server.js --trace-deprecation -noguest -insidedocker $SERVER_ARGS -pp $PUBLIC_PORT --port=8099 -ip 127.0.0.1 -domain $DOMAIN "$@"

echo "#docker-test: server.js exited. Starting a shell so you can look around (exit to stop the container)"
exec bash
