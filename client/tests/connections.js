(function() {
	"use strict";
	
	// Not parallel: The remote tests all connect to 127.0.0.1, and the server only keeps one connection per server address
	EDITOR.addTest(false, function sftpConnection(callback) {
		
		var protocol = "sftp";
		var serverAddress = "127.0.0.1"; // The test container runs a sftp server (see etc/docker-test/setup.sh)
		var testFolder = protocol + "://" + serverAddress + "/uploads/deletemeuniquefolder/";
		var testFile = "testReadWrite.txt";
		var testText = "abc123\n";
		
		/*
			Setting up the sftp test server:
			1. Create sftpusers group.
			# sudo groupadd sftpusers
			
			2. Comment out setting disabling SFTP access from sshd config file.
			# sudo sed -i "s/Subsystem sftp \/usr\/lib\/openssh\/sftp-server/#Subsystem sftp \/usr\/lib\/openssh\/sftp-server/" /etc/ssh/sshd_config
			
			3. Open sshd config file sudo nano /etc/ssh/sshd_config, add below snippet
			# sudo nano /etc/ssh/sshd_config
			
			#enable sftp
			Subsystem sftp internal-sftp
			
			Match Group sftpusers
			ChrootDirectory %h #set the home directory
			ForceCommand internal-sftp
			X11Forwarding no
			AllowTCPForwarding no
			PasswordAuthentication yes
			
			4. Restart ssh.
			# service ssh restart
			
			5. Create a user
			# sudo adduser sftptest
			# sudo usermod -g sftpusers sftptest
			# sudo usermod -s /bin/nologin sftptest
			# sudo chown root:sftptest /home/sftptest
			# sudo chmod 755 /home/sftptest
			# sudo mkdir /home/sftptest/uploads
			# sudo chown sftptest:sftptest -R /home/sftptest/uploads
			# sudo chmod 755 -R /home/sftptest/uploads
			
			6. Test access
			sftp sftptest@testserver
			
			
		*/
		
		
		CLIENT.cmd("connect", {protocol: protocol, serverAddress: serverAddress, user: "sftptest", passw: "12345"}, function(err, json) {
			if(err) throw err
			else {
				
				//var workingDirectory = json.workingDirectory;
				
				EDITOR.createPath(testFolder, function folderCreated(err, path) {
					if(err) throw err;
					EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
				});
				
			}
			
			function fileCreated(err, path) {
				if(err) throw err;
				
				
				CLIENT.cmd("readFromDisk", {path: path, returnBuffer: false, encoding: "utf8"}, function(err, json) {
					if(err) throw err
					else {
						if(json.path.indexOf(testFile) == -1) throw new Error("path=" + path);
						if(json.data != testText) throw new Error("json.data=" + json.data + " is not testText=" + testText);
						
						// Cleanup
						CLIENT.cmd("deleteFile", {filePath: testFolder + testFile}, function(err, json) {
							if(err) throw err
							else {
								
								// Cleanup
								CLIENT.cmd("deleteDirectory", {directory: testFolder}, function(err, json) {
									if(err) throw err
									else {
										
										// Disconnect before calling back, or the working directory is left on the sftp server if the test run ends first
										CLIENT.cmd("disconnect", {protocol: protocol, serverAddress: serverAddress}, function disconnectedFromSftp(err, json) {
											if(err) throw err;
											
											setTimeout(function closeConnectionDialog() {
												EDITOR.closeAllDialogs("REMOTE_CONNECTION_CLOSE");
												callback(true);
											}, 1000);
										});
										
									}
								});
								
							}
						});
						
					}
				});
			}
			
		});
		
	});
	
	
	EDITOR.addTest(false, function testFtpConnection(callback) { // Not parallel, see sftpConnection
		var testFolder = "ftp://127.0.0.1/demo/editor-test/";
		var protocol = "ftp";
		var serverAddress = "127.0.0.1"; // The test container runs a ftp server (see etc/docker-test/setup.sh)

		CLIENT.cmd("connect", {
			protocol: protocol, 
			serverAddress: serverAddress,
			user: "ftptest", 
			passw: "12345"
		}, function(err, json) {
			if(err) throw err
			else {
				EDITOR.createPath(testFolder, function folderCreated(err, path) {
					if(err) throw err;
					EDITOR.saveToDisk(testFolder + "foo.txt", "foo bar", function fileCreated(err) {
						if(err) throw err;

						// Cleanup
						CLIENT.cmd("deleteDirectory", {directory: testFolder, recursive: true}, function(err, json) {
							if(err) throw err
							else {
								// Don't disconnect right away because other tests might depend on the connection
								// which tests!?

								// Cleanup
								setTimeout(function disconnectFromSftp() {
									CLIENT.cmd("disconnect", {protocol: protocol, serverAddress: serverAddress}, function(err, json) {
										
										setTimeout(function() {
											EDITOR.closeAllDialogs("REMOTE_CONNECTION_CLOSE");

											callback(true);

										}, 1000);

									});
								}, 1000);
							}
						});
					});
				});
			}
		});
		
	});
	
	
	EDITOR.addTest(function ftpFindInFiles(callback) {
		// todo!
		
		callback(true);
		
	});
	
	
})();
