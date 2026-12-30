#
# Used for testing the editor within the cloud IDE itself
# Not intended for production use. (the production needs to be able to create new virutal machines, create ZFS file-systems etc)
#
# docker build -t cloudide --build-arg DOMAIN=d80.$(whoami).webide.se --build-arg EMAIL=editor@webtigerteam.com .
# 
# if we got Nginx to work: (would need dedicated IP inside cloud ide, todo: give each user their own IPv6 and allow tcp/udp)
# docker run -v /home/$(whoami)/repo/jzedit/:/srv/webide/ -v /srv/webide/node_modules -p 80:80 cloudide
# Without Nginx (jush a bash shell)
# docker run -it -v /home/$(whoami)/repo/jzedit/:/srv/webide/ -v /srv/webide/node_modules -p 80:80 cloudide
#
# NOTE: always add "-v /srv/webide/node_modules" (anonymous volume) so npm install
# inside the container uses Linux-native modules and never writes over the host's
# macOS node_modules (native modules like posix/node-pty are platform-specific).
# docker run -itd --name cloudide-test -v /Users/johan/repo/webide:/srv/webide -v /srv/webide/node_modules -p 80:80 cloudide bash
# docker exec -it cloudide-test bash
# .dockerignore keeps host node_modules/.git/ssl-config.json out of the image.
# 
# Easiest is to let etc/docker-test/start.sh start everything the tests need (it's the default CMD):
# docker run -it --privileged -v /Users/johan/repo/webide:/srv/webide -v /srv/webide/node_modules -p 80:80 -p 443:443 cloudide
# Add -e WEBIDE_DOMAIN=sunny-gecko.dynv6.net to use a domain (nginx serves it over https if ssl-config.json from get-ssl-domain.js has a certificate for it)
#
# Or do it manually inside the container:
# cd /srv/webide
# npm ci   (first run only; needs the anonymous volume from above, not the host's node_modules)
# service mariadb start
# ip a
# (take note of the ip and change it below)
# node server/server.js --trace-deprecation --hostname=d80.johan.webide.se -noguest -insidedocker -nonginx -pp 80 --port=80 -ip 172.17.0.2 &
# node nodejs_init.js --trace-deprecation -insidedocker -domain d80.johan.webide.se &
#
# Access from: https://d80.johan.webide.se/
#
# Before running tests: Add the ssh public key of ltest1 to the Github test account. start.sh prints it on the first start and keeps it in secrets/docker-test-ssh/ltest1/ so it survives rebuilds
# 
# hint: EDITOR.changeWorkingDir("/home/ltest1/wwwpub/");
#
# Get another shell in a docker container: 
# docker ps
# docker exec -it 1c3bf57cf46b /bin/bash
#
#


# FROM must be the first instruction!
#FROM ubuntu:bionic
#FROM debian:11.6
FROM debian:12

ENV DEBIAN_FRONTEND=noninteractive

ARG DOMAIN=d80.johan.webide.se
ENV DOMAIN=${DOMAIN}

ARG EMAIL=editor@webtigerteam.com
ENV EMAIL=${EMAIL}

RUN apt-get update
RUN apt-get upgrade -y
RUN apt-get install curl gcc g++ make -y
RUN apt-get install nano -y
RUN apt-get install git -y

# Node.js will be installed by ./cloudide_install.sh
#RUN curl -fsSL https://deb.nodesource.com/setup_18.x | bash -
#RUN apt-get update
#RUN apt-get install -y nodejs

ADD . /srv/webide/

WORKDIR /srv/webide/

RUN ./cloudide_install.sh ${DOMAIN} ${EMAIL} -test

RUN ./adduser.js ltest1 123 -nozfs

RUN echo -n true > /home/ltest1/.webide/storage/jsx

# Services the tests expect: sftp, ftp, Mercurial server, MariaDB user, Docker daemon, testfile.txt
RUN ./etc/docker-test/setup.sh

RUN rm -rf /srv/webide
# Will be mounted when running the container

RUN ssh-keygen -t rsa -q -f "/home/ltest1/.ssh/id_rsa" -N "" 
RUN chown ltest1:ltest1 /home/ltest1/.ssh/id_rsa
RUN chown ltest1:ltest1 /home/ltest1/.ssh/id_rsa.pub
# Add the public key to Github so we can test cloning from Github!

EXPOSE 80

# Starts the test services, nodejs_init.js and server.js (the repo must be mounted at /srv/webide)
# docker run -it --privileged -v ~/repo/webide:/srv/webide -v /srv/webide/node_modules -p 80:80 -p 443:443 cloudide
# (--privileged is needed for Docker in Docker. Add "bash" at the end to get a shell instead. See start.sh for -e WEBIDE_DOMAIN=...)
CMD ["/bin/bash", "/srv/webide/etc/docker-test/start.sh"]

#CMD ["nginx", "-g", "daemon off;"]

# docker exec -it cloudide bash
# or without Nginx:
# docker run -it -v /home/$(whoami)/repo/jzedit/:/srv/webide/ -v /srv/webide/node_modules -p 80:80 cloudide

