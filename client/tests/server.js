(function() {
	"use strict";
	
	EDITOR.setTestPriority(2000);

	/*
		// rename on sftp works fine, dunno why we get this error: Error: Failure\n    at 101 
		// need to make an isolated test with just ssh2 rename via sftp and debug from there...


	EDITOR.addTest(1, function createAndRenameSftpFolder(callback) {
		// sftp "sftptest"@"127.0.0.1"
		var protocol = "sftp";
		var serverAddress = "127.0.0.1"; // The test container runs a sftp server (see etc/docker-test/setup.sh)
		var testFolder = protocol + "://" + serverAddress + "/uploads/testRenameFolder/";
		var renameTo =   protocol + "://" + serverAddress + "/uploads/renameFolderTo/";
		var connJson = {protocol: protocol, serverAddress: serverAddress,  user: "sftptest", passw: "12345"};
		
		CLIENT.cmd("connect", connJson, function(err, json) {
			if(err) throw err;
		
			EDITOR.createPath(testFolder, function folderCreated(err, path) {
				if(err) throw err;
		
				EDITOR.move(testFolder, renameTo, function fileRenamed(err, newPath) {
					if(err) throw err;
		
					if(newPath != renameTo) throw new Error("Expected renameTo=" + renameTo + " == newPath=" + newPath);
		
					// Cleaup
					CLIENT.cmd("deleteDirectory", {directory: renameTo, recursive: false}, function(err, json) {
						if(err) throw err
		
						CLIENT.cmd("disconnect", connJson, function(err, json) {
							if(err) throw err;
		
							setTimeout(function() {
								var dialogCodes = EDITOR.openDialogs.map(function(dialog) { return dialog.code });
								if(dialogCodes.indexOf("REMOTE_CONNECTION_CLOSE") != -1) EDITOR.closeAllDialogs("REMOTE_CONNECTION_CLOSE");
							}, 1000);
		
							callback(true);
						});
					});
				});
			});
		});
	});
	*/
	
	EDITOR.addTest(false, function sftp_enoent(callback) { // Not parallel, see sftpConnection in connections.js
		// bug: SFTP does not give proper ENOENT error code when file doesn't exist
		
		var protocol = "sftp";
		var serverAddress = "127.0.0.1"; // The test container runs a sftp server (see etc/docker-test/setup.sh)
		var testFile =  protocol + "://" + serverAddress + "/uploads/nonexistingfile.txt";
		var connJson = {protocol: protocol, serverAddress: serverAddress,  user: "sftptest", passw: "12345"};
		
		CLIENT.cmd("connect", connJson, function(err, json) {
			if(err) throw err;
			
			EDITOR.readFromDisk(testFile, function(err) {
				if(err.code != "ENOENT") throw new Error("Unexpected error code=" + err.code + " err.message=" + err.message);
				
				CLIENT.cmd("disconnect", connJson, function(err, json) {
					if(err) console.warn("Failed to disconnect from " + protocol + "! err=" + (err ? err.msg : err) + " json=" + JSON.stringify(json));
					
					setTimeout(function() {
						closeDialogs();

						callback(true);
						
					}, 1000);
				});
			});
		});
	});
	
	EDITOR.addTest(function renameFolder(callback) {
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/tryToRenameMe/");
		var renameTo = UTIL.joinPaths(EDITOR.user.homeDir, "/renameFolderTo/")
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			
			EDITOR.move(testFolder, renameTo, function fileRenamed(err, newPath) {
				if(err) throw err;
				
				if(newPath != renameTo) throw new Error("Expected renameTo=" + renameTo + " == newPath=" + newPath);
				
				// Cleaup
				CLIENT.cmd("deleteDirectory", {directory: renameTo, recursive: false}, function(err, json) {
					if(err) throw err
					
					callback(true);
				});
			});
		});
	});
	
	EDITOR.addTest(function installNodejsModule(callback) {
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/testInstallNodejsModule/");
		var moduleName = "iconv";
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			CLIENT.cmd("install_nodejs_module", {name: moduleName, filePath: testFolder}, 250000, function(err, resp) {
				if(err) throw err;
				
				if(resp.name != moduleName) throw new Error("Unexpected module name=" + resp.name);
				
				// Cleaup
				CLIENT.cmd("deleteDirectory", {directory: testFolder, recursive: true}, function(err, json) {
					if(err) throw err
					
					// stdout file opens async, so wait to make sure it has opened
					setTimeout(function() {
						EDITOR.closeFile(UTIL.joinPaths(EDITOR.user.homeDir, "/testInstallNodejsModule/.stdout"));
						callback(true);
					}, 200);
					
				});
			});
		});
	});
	
	EDITOR.addTest(function testReadFromDisk(callback) {
		
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/testReadFromDiskUniqueName/");
		var testFile = "testReadFromDisk.txt";
		var testText = "abc123\n";
		
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
		});
		
		function fileCreated(err, path) {
			if(err) throw err;
			
			var json = {path: path, returnBuffer: false, encoding: "utf8"};
			
			CLIENT.cmd("readFromDisk", json, function(err, json) {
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
									
									callback(true);
									
								}
							});
							
						}
					});
					
				}
			});
		}
	});
	
	EDITOR.addTest(function testGetFileSizeOnDisk(callback) {
		
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/testGetFileSizeOnDiskUniqueName/");
		var testFile = "testGetFileSizeOnDisk.txt";
		var testText = "abc123\n";
		
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
		});
		
		function fileCreated(err, path) {
			if(err) throw err;
			
			var json = {path: path};
		
			CLIENT.cmd("getFileSizeOnDisk", json, function(err, json) {
				if(err) throw err
				else {
					console.log("size=" + json.size);
					if(json.size != testText.length) throw new Error("json.size=" + json.size + " testText=" + testText);
				
					// Cleanup
					CLIENT.cmd("deleteFile", {filePath: testFolder + testFile}, function(err, json) {
						if(err) throw err
						else {
							
							// Cleanup
							CLIENT.cmd("deleteDirectory", {directory: testFolder}, function(err, json) {
								if(err) throw err
								else {
									
									callback(true);
									
								}
							});
							
						}
					});
					
				}
			});
		}
		
	});
	
	
	EDITOR.addTest(function testListFiles(callback) {
		
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/testListFilesUniqueName/");
		var testFile = "testListFiles.txt";
		var testText = "abc123\n";
		
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
		});
		
		function fileCreated(err, path) {
		
			var json = {pathToFolder: testFolder};
		
			CLIENT.cmd("listFiles", json, function(err, list) {
				if(err) throw err
				else {
				
					// Make sure testfile is in the list
					var hasFile = false;
					var lookForFileName = testFile;
				
					//console.log("list=" + JSON.stringify(list, null, 2));
				
					for(var i=0, file; i<list.length; i++) {
						file = list[i];
						if(file.name == lookForFileName) hasFile = true;
					}
				
					if(!hasFile) throw new Error("Did not find lookForFileName=" + lookForFileName + " in list: " + JSON.stringify(list, null, 2));

					// Cleanup
					CLIENT.cmd("deleteFile", {filePath: testFolder + testFile}, function(err, json) {
						if(err) throw err
						else {
							
							// Cleanup
							CLIENT.cmd("deleteDirectory", {directory: testFolder}, function(err, json) {
								if(err) throw err
								else {
									
									callback(true);
									
								}
							});
							
						}
					});
					
				}
			});
		}
		
	});
	
	EDITOR.addTest(function testCreatePath(callback) {
		
		var tempPath = UTIL.joinPaths(EDITOR.user.homeDir, "/testCreatePathUniqueName/foo/bar/");
		var pathToCreate = UTIL.toSystemPathDelimiters(tempPath);
		var json = {pathToCreate: pathToCreate};
		
		CLIENT.cmd("createPath", json, 30000, function(err, json) {
			if(err) throw err
			else {
				
				var fullPath = json.path;
				
				if(fullPath.indexOf("foo") == -1) throw new Error("Full path=" + fullPath + " does not include foo! pathToCreate=" + pathToCreate);
				
				// Cleanup
				CLIENT.cmd("deleteDirectory", {directory: UTIL.joinPaths(EDITOR.user.homeDir, "/testCreatePathUniqueName/foo/bar/")}, 30000, function(err, json) {
					if(err) throw err
					else {
						
						// Cleanup
						CLIENT.cmd("deleteDirectory", {directory: UTIL.joinPaths(EDITOR.user.homeDir, "/testCreatePathUniqueName/foo/")}, 30000, function(err, json) {
							if(err) throw err
							else {
								
								// Cleanup
								CLIENT.cmd("deleteDirectory", {directory: UTIL.joinPaths(EDITOR.user.homeDir, "/testCreatePathUniqueName/")}, 30000, function(err, json) {
									if(err) throw err
									else {
										
										callback(true);
										
									}
								});
								
							}
						});
						
					}
				});
				
			}
		});
		
	});
	
	EDITOR.addTest(function testFtpConnect(callback) {
		
		var connJson = {protocol: "ftp", serverAddress: "ftp.sunet.se", user: "anonymous", passw: ""};
		
		CLIENT.cmd("connect", connJson, 30000, function(err, json) {
			if(err) throw err;
			
			var url = connJson.protocol + "://" + connJson.serverAddress + "/";
			var workingDirectory = json.workingDirectory;
			
			if(workingDirectory != url) throw new Error("Expected workingDirectory=" + workingDirectory + " to be url=" + url);
			
			CLIENT.cmd("disconnect", connJson, function(err, json) {
				if(err) throw new Error("Failed to disconnect from ftp! err=" + (err.msg ? err.msg : err) + " json=" + JSON.stringify(json));
				
				setTimeout(function() {
					closeDialogs();
					
					callback(true);
				}, 1000);
				
			});
			
		});
		
	});
	
	
	EDITOR.addTest(function testServe(callback) {
		
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/testServeUniqueName/");
		var testFile = "testfile.txt";
		var testText = "Hello World!\n";
		
		
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
		});
		
		
		function fileCreated(err, path) {
			if(err) throw err;
			var json = {folder: testFolder};
			CLIENT.cmd("serve", json, function(err, json) {
				if(err) throw err
				
				var url = document.location.protocol + "//" + UTIL.useLocalhostInServeUrl(json.url, document.location);
				
				if(!url) throw new Error("url expected!");
				
				var fileUrl = url + testFile;
				
				
				// Launch http request
				
				UTIL.httpGet(fileUrl, {timeout: 25000}, function httpGetResult(err, text) {
					
					if(err) throw new Error(err.message + " fileUrl=" + fileUrl);
					
					if(text.length == 0) throw new Error("No text retrieved");
					
					console.log("text=" + text);
					
					// Cleanup
					CLIENT.cmd("stop_serve", {folder: testFolder}, function(err, json) {
						if(err) throw err
						else {
					
							// Cleanup
							CLIENT.cmd("deleteFile", {filePath: testFolder + testFile}, function(err, json) {
								if(err) throw err
								else {
							
									// Cleanup
									CLIENT.cmd("deleteDirectory", {directory: testFolder}, function(err, json) {
										if(err) throw err
										else {
									
											callback(true);
									
										}
										
									});
								}
							});
							
						}
					});
					
				});
			});
		}
		
		
	});
	
	EDITOR.addTest(function testHash(callback) {
		
		var testFolder = UTIL.joinPaths(EDITOR.user.homeDir, "/testHash/");
		var testFile = "testHash.txt";
		var testText = "";
		var testRow = "ABCDEFGHIJKLMNOPQRSTUVWXYZÅÄÖabcdefghijklmnopqrstuvwxyzåäö0123456789\n";
		
		
		var didReadString = false;
		var didReadBuffer = false;
		var didHash = false;

		for (var i=0; i<1000; i++) testText = testText + i + ". " + testRow;
		var correctHash = "91f8cbc3be52354a9387d2e32348e529c71d2b8aa77656f63d7815d3959a9de0"; // sha256
		
		EDITOR.createPath(testFolder, function folderCreated(err, path) {
			if(err) throw err;
			EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
		});
		
		function fileCreated(err, path) {
			if(err) throw err;
			
			CLIENT.cmd("readFromDisk", {path: path, returnBuffer: true}, 30000, readBuffer);
			CLIENT.cmd("readFromDisk", {path: path, returnBuffer: false, encoding: "utf8"}, 30000, readString);
			CLIENT.cmd("hash", {path: path}, 30000, readHash);
		}
		
		function readBuffer(err, json) {
			didReadBuffer = true;
			if(err) throw err
			
			console.log("readBuffer hash=" + json.hash);
			
			if(json.hash != correctHash) throw new Error("json.hash=" + json.hash + " correctHash=" + correctHash);
			
			checkDone();
		}
		
		function readString(err, json) {
			didReadString = true;
			if(err) throw err
			
			console.log("readString hash=" + json.hash);
			
			if(json.hash != correctHash) throw new Error("json.hash=" + json.hash + " correctHash=" + correctHash);
			
			checkDone();
			
		}
		
		function readHash(err, hash) {
			didHash = true;
			if(err) throw err
			
			console.log("readHash hash=" + hash);
			
			if(hash != correctHash) throw new Error("hash=" + hash + " correctHash=" + correctHash);
			
			checkDone();
		}
		
		function checkDone() {
			if(didReadBuffer && didReadString && didHash) cleanup();
			else console.log("didReadBuffer=" + didReadBuffer + " didReadString=" + didReadString + " didHash=" + didHash);
		}
		
		function cleanup() {
			// Cleanup
			CLIENT.cmd("deleteFile", {filePath: testFolder + testFile}, function(err, json) {
				if(err) throw err
				else {
					
					// Cleanup
					CLIENT.cmd("deleteDirectory", {directory: testFolder}, function(err, json) {
						if(err) throw err
						else {
							
							callback(true);
							callback = null;
							
						}
					});
					
				}
			});
		}
		
	});
	
	EDITOR.addTest(false, function testHashOnSftp(callback) { // Not parallel, see sftpConnection in connections.js
		
		// Todo: Also test on FTP!
		
		var protocol = "sftp";
		var serverAddress = "127.0.0.1"; // The test container runs a sftp server (see etc/docker-test/setup.sh)
		var testFolder = protocol + "://" + serverAddress + "/uploads/testHashOnSftp/";
		var testFile = "testHash.txt";
		var testText = "";
		var testRow = "ABCDEFGHIJKLMNOPQRSTUVWXYZÅÄÖabcdefghijklmnopqrstuvwxyzåäö0123456789\n";
		var connJson = {protocol: protocol, serverAddress: serverAddress,  user: "sftptest", passw: "12345"};

		var didReadString = false;
		var didHash = false;

		for (var i=0; i<1000; i++) testText = testText + i + ". " + testRow;
		var correctHash = "91f8cbc3be52354a9387d2e32348e529c71d2b8aa77656f63d7815d3959a9de0"; // sha256

		CLIENT.cmd("connect", connJson, 30000, function(err, json) {
			if(err) throw err;
			
			EDITOR.createPath(testFolder, function folderCreated(err, path) {
				if(err) throw err;
				EDITOR.saveToDisk(testFolder + testFile, testText, fileCreated);
			});

		});
		
		function fileCreated(err, path) {
			if(err) throw err;
			
			CLIENT.cmd("readFromDisk", {path: path, returnBuffer: false, encoding: "utf8"}, readString);
			CLIENT.cmd("hash", {path: path}, readHash);
		}
		
		function readString(err, json) {
			didReadString = true;
			if(err) throw err
			
			console.log("readString hash=" + json.hash);
			
			if(json.hash != correctHash) throw new Error("json.hash=" + json.hash + " correctHash=" + correctHash);
			
			checkDone();
			
		}
		
		function readHash(err, hash) {
			didHash = true;
			if(err) throw err
			
			console.log("readHash hash=" + hash);
			
			if(hash != correctHash) throw new Error("hash=" + hash + " correctHash=" + correctHash);
			
			checkDone();
		}
		
		function checkDone() {
			if(didReadString && didHash) cleanup();
			else console.log("didReadString=" + didReadString + " didHash=" + didHash);
		}
		
		function cleanup() {
			// Cleanup
			CLIENT.cmd("deleteFile", {filePath: testFolder + testFile}, function(err, json) {
				if(err) throw err
				else {
					
					// Cleanup
					CLIENT.cmd("deleteDirectory", {directory: testFolder}, function(err, json) {
						if(err) throw err
						else {
							
							// Disconnect before calling back, or the working directory is left on the sftp server if the test run ends first
							CLIENT.cmd("disconnect", connJson, function disconnectedFromSftp(err, json) {
								if(err) throw err;
								
								setTimeout(function closeConnectionDialog() {
									closeDialogs();
									callback(true);
								}, 1000);
							});
							
						}
					});
					
				}
			});
		}
		
	});
	
	EDITOR.addTest(false, function cloudDep(callback) {
		
		// Test to make sure we can run the cloud bin's
		
		var commandsToRun = 0;
		var commandsFinished = 0;
		var ready = false;
		var platform;
		
		CLIENT.cmd("platform", function(err, plat) {
			if(err) throw err;
			
			platform = plat;
			
			test("python3 --version");
			test("hg --version");
			test("node --version");
			test("npm --version");
			//test("nvm --version");
			
			if(platform != "win32") {
				test("bash --version");
				test("tar --version");
				test("echo test > testzip && gzip testzip && gunzip testzip && rm testzip");
				test('ssh-keygen -b 2048 -t rsa -f ./testkey -q -N "" && rm testkey testkey.pub');
				test('sh -c "echo hi"');
			}
			
		});
		
		function test(cmd) {
			commandsToRun++;
			CLIENT.cmd("run", {command: cmd}, function(err, resp) {
				commandsFinished++;
				
				console.log( "cmd=" + cmd + " stdout=" + (resp && resp.stdout) + " stderr=" + (resp && resp.stderr) + " error=" + (err && err.message) );
				if(err) return error(err);
				
				var stderr = resp && resp.stderr.trim();
				
				// Python gives version in stderr ...
				stderr = stderr.trim().replace(/^Python 2\..*/, "");
				
				// npm in Windows will go nuts (complaining about how it can't replace env variables)
				if(cmd == "npm --version" && platform == "win32" && resp.stdout) {
					console.warn("NPM stdout=" + resp.stdout + " stderr=" + resp.stderr);
					stderr = "";
				}
				
				if(stderr) return error(new Error(resp.stderr));
				
				
				
				doneMaybe();
			});
		}
		
		function doneMaybe() {
			console.log("test cloudDep: commandsToRun=" + commandsToRun + " commandsFinished=" + commandsFinished + " ready=" + ready);
			if(commandsToRun == commandsFinished && !ready) {
				ready = true;
				return callback(true);
			}
		}
		
		function error(err) {
			ready = true;
			throw err;
		}
	});
	
	function closeDialogs() {
		var dialogCodes = EDITOR.openDialogs.map(function(dialog) { return dialog.code });
		if(dialogCodes.indexOf("REMOTE_CONNECTION_CLOSE") != -1) EDITOR.closeAllDialogs("REMOTE_CONNECTION_CLOSE");
	}

	EDITOR.addTest(false, function closingDuringLoginLeavesNoGhostClient(callback) {
		/*
			A connection that closed while the server was still logging it in was added to the list of logged in clients anyway,
			and another (still connected) client was removed from the list
		*/
		var clientsBefore = CLIENT.connectedClientIds.join(",");
		
		// Close at different moments, as we don't know how long the server takes to log in
		var closeDelays = [10, 100, 300, 600, 1200];
		var waitForServer = 6000;
		var GS = String.fromCharCode(29); // Separates the parts of a message to the server
		
		EDITOR.localStorage.getItem(["editorServerUser", "editorServerPw"], function gotLogin(err, login) {
			if(err) return callback(err);
			
			for(var i=0; i<closeDelays.length; i++) logInAndClose(closeDelays[i], login.editorServerUser, login.editorServerPw);
			
			setTimeout(checkClients, waitForServer);
		});
		
		function logInAndClose(closeDelay, username, password) {
			var socket = new SockJS(CLIENT.url);
			socket.onopen = function logIn() {
				var identify = {username: username, password: password, sessionId: "closeDuringLogin" + closeDelay + "_" + Date.now(), editorVersion: EDITOR.version};
				socket.send(1 + GS + "identify" + GS + JSON.stringify(identify));
				setTimeout(function closeSocket() { socket.close(); }, closeDelay);
			};
		}
		
		function checkClients() {
			var clientsAfter = CLIENT.connectedClientIds.join(",");
			EDITOR.closeAllDialogs("COLLABORATION_NOTICE", true);
			
			if(clientsAfter != clientsBefore) return callback(new Error("Expected the logged in clients to be " + clientsBefore + " but they are " + clientsAfter));
			
			callback(true);
		}
	});
	
		EDITOR.setTestPriority(0);

})();
