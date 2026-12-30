#!/bin/bash
#
# Run by the Dockerfile (at build time) to set up the services that the tests expect.
# Everything here is for the test container only, never run this on a production server!
#
# Services (started by etc/docker-test/start.sh):
#   sftp   127.0.0.1:22    user: sftptest  pw: 12345  (chrooted to /home/sftptest, writable folder: /uploads/)
#   ftp    127.0.0.1:21    user: ftptest   pw: 12345  (chrooted to /home/ftptest, writable folder: /demo/)
#   hg     http://127.0.0.1:8010/test  (Mercurial repo served by "hg serve", used by the clone tests)
#   mysql  /var/run/mysqld/mysqld.sock (MariaDB, ltest1 logs in via unix_socket)
#   docker tcp://127.0.0.1:2376 (only when the container is run with --privileged)
#

set -e

TEST_USER=ltest1

apt-get update
apt-get install -y openssh-server vsftpd docker.io


echo "#docker-test: Giving $TEST_USER the big testfile.txt (used by readLines and editBigFile tests)"
cp ./testfile.txt /home/$TEST_USER/testfile.txt
chown $TEST_USER:$TEST_USER /home/$TEST_USER/testfile.txt


echo "#docker-test: Setting up SFTP user sftptest"
groupadd -f sftpusers
id sftptest >/dev/null 2>&1 || useradd --home-dir /home/sftptest --create-home --gid sftpusers --shell /usr/sbin/nologin sftptest
echo "sftptest:12345" | chpasswd
# ChrootDirectory must be owned by root and not writable by anyone else
chown root:root /home/sftptest
chmod 755 /home/sftptest
mkdir -p /home/sftptest/uploads
chown sftptest:sftpusers /home/sftptest/uploads
chmod 755 /home/sftptest/uploads

sed -i "s/^Subsystem\s\+sftp.*/Subsystem sftp internal-sftp/" /etc/ssh/sshd_config
cat >> /etc/ssh/sshd_config <<'SSHDCONF'

# Added by etc/docker-test/setup.sh
Match Group sftpusers
	ChrootDirectory %h
	ForceCommand internal-sftp
	X11Forwarding no
	AllowTCPForwarding no
	PasswordAuthentication yes
SSHDCONF
mkdir -p /run/sshd
sshd -t


echo "#docker-test: Setting up FTP user ftptest"
id ftptest >/dev/null 2>&1 || useradd --home-dir /home/ftptest --create-home --shell /bin/bash ftptest
echo "ftptest:12345" | chpasswd
mkdir -p /home/ftptest/demo
chown ftptest:ftptest /home/ftptest/demo
cat > /etc/vsftpd.conf <<'FTPCONF'
# Written by etc/docker-test/setup.sh
listen=YES
listen_ipv6=NO
listen_address=127.0.0.1
anonymous_enable=NO
local_enable=YES
write_enable=YES
local_umask=022
chroot_local_user=YES
allow_writeable_chroot=YES
pasv_enable=YES
pasv_min_port=40000
pasv_max_port=40100
# The seccomp sandbox makes vsftpd crash inside Docker
seccomp_sandbox=NO
secure_chroot_dir=/var/run/vsftpd/empty
pam_service_name=vsftpd
utf8_filesystem=YES
FTPCONF
mkdir -p /var/run/vsftpd/empty


echo "#docker-test: Creating a Mercurial repo to clone from"
mkdir -p /srv/hgtest
if [ ! -d /srv/hgtest/test/.hg ]; then
	hg init /srv/hgtest/test
	echo "This repo is cloned by the Mercurial tests" > /srv/hgtest/test/README.txt
	hg --cwd /srv/hgtest/test add README.txt
	hg --cwd /srv/hgtest/test commit -m "First commit" -u test
fi


echo "#docker-test: Letting $TEST_USER use MariaDB"
service mariadb start
mysql -e "CREATE USER IF NOT EXISTS '$TEST_USER'@'localhost' IDENTIFIED VIA unix_socket"
mysql -e "CREATE DATABASE IF NOT EXISTS ${TEST_USER}_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
mysql -e "GRANT ALL PRIVILEGES ON ${TEST_USER}_test.* TO '$TEST_USER'@'localhost'"
service mariadb stop


# Keep the image smaller
apt-get clean
rm -rf /var/lib/apt/lists/*

echo "#docker-test: Done"
