/*
	
	Note: Always use execPath (/usr/bin/node) when forking under chroot!
	
*/

"use strict";


// Need to require non native modules here before we are chrooted

var UTIL = require("../client/UTIL.js");
var DEFAULT = require("./default_settings.js");
var API = require("./server_api.js");

// Server plugin API's
//API.test = require("./plugin/test.js"); // Make sure the files have read persmission!
API.SSG = require("./plugin/static_site_generator/ssg-api.js");
API.mercurial = require("./plugin/mercurial.js");
API.spellcheck = require("./plugin/spellcheck/spellcheck.js");
API.terminal = require("./plugin/terminal.js");
API.mysql = require("./plugin/mysql.js");
API.nodejsautocomplete = require("./plugin/nodejsautocomplete.js");
API.nodejsrepl = require("./plugin/nodejsrepl.js");
API.LSP = require("./plugin/lsp.js");
API.display = require("./plugin/display.js");
API.android = require("./plugin/android.js");
API.git = require("./plugin/git.js");
API.chatgpt = require("./plugin/openai/chatgpt_completion.js");

var REMOTE_PROTOCOLS = ["ftp", "ftps", "sftp"]; // Supported remote connections

var copyFolderRecursively = require('ncp').ncp;

var logModule = require("../shared/log.js");
var log = logModule.log;

var getArg = require("../shared/getArg.js");


var module_child_process = require('child_process');

try {
	var module_Websocket = require("ws"); // Issues in Node v4.2.6
}
catch(err) {
	console.log("Unable to load optional module(s): " + err.message);
}
if(!module_Websocket) console.log("Unable to load module: ws");


var nodejsDeamonManagerPort = DEFAULT.nodejs_deamon_manager_port;
var TLD = getArg(["domain", "domain", "tld"]) || process.env.TLD || DEFAULT.domain;

var LOGLEVEL = getArg(["ll", "loglevel"]) || 7; // Will show log messages lower then or equal to this number
logModule.setLogLevel(LOGLEVEL);
//logModule.setLogFile("./user_worker.log");
// console.log messages from here is visible on the parent!

// Log levels
var WARN = 4;
var NOTICE = 5;
var INFO = 6;
var DEBUG = 7;



//log("process.env.uid=" + process.env.uid, 7);
//log("process.env=" + JSON.stringify(process.env));

var VIRTUAL_ROOT = !!(getArg(["virtualroot", "virtualroot"]) || false);

var USERNAME = getArg(["user", "username"]) || process.env.USER;
var HOME = getArg(["home", "home"]) || '/home/' + USERNAME;

HOME = UTIL.trailingSlash(HOME);

var USER_PROD_FOLDER = UTIL.joinPaths(HOME, "/.webide/prod/");

var module_os = require("os");

var module_pwHash = require("./pwHash.js");
var module_fs = require("fs"); // todo: Replace all var fs = require("fs");

console.log("================================== user_worker.js ==================================");

var username = USERNAME;
var uid = parseInt(process.env.UID);
var gid = parseInt(process.env.GID);

console.log("username=" + username + " uid=" + uid + " gid=" + gid + " process.env=" + JSON.stringify(process.env));

/* 
	
	posix seem to need node module version 48? 46? See: https://nodejs.org/en/download/releases/
	nvm install or nvm use (the version you want)
	npm rebuild
		
	The posix module is needed because user_worker.js needs to be started as root
	- in order for ip netns exec to work
	
*/
	
// If we are in a network namespace with a uniqie /etc/passwd module_os.userInfo() will throw because it wont fint root in the local/namespace /etc/passwd 
try {
	var info = module_os.userInfo ? module_os.userInfo() : {username: "ROOT", uid: process.geteuid()};
}
catch(err) {
	log(err.message);
	var info = {username: "ROOT", uid: process.geteuid()}
}


if(info.uid==0) {
	
	// note: In order to use network namespaces we neet to start as root!

	if( isNaN(uid) ) {
		console.warn("User worker is running as root, but no uid given!");
	}
	else {
		var posix = require("posix");
	
		log("Before: egid=" + posix.getegid() + " euid=" + posix.geteuid() + " pgid=" + posix.getpgid(gid) + "  ", DEBUG);
	
	
		log("setegid to " + gid, DEBUG);
		posix.setegid(gid);
		//process.setgid(gid);
	
		//posix.setegid(gid); // Doesn't seem to do anything
		posix.setregid(gid, gid); // Doesn't seem to do anything
	
	
		// We must init groups or the user will be member of the root group!!
		posix.initgroups(username, gid);
	
		log("process.env.GROUPS=" + process.env.GROUPS);
		if(process.env.GROUPS) {
			try {
				var groups = JSON.parse(process.env.GROUPS);
			}
			catch(err) {
				throw new Error("Unable to parse process.env.GROUPS=" + process.env.GROUPS + " Error: " + err.message);
			}
		
			for(var group in groups) {
				log("initgroups(" + username + ", " + groups[group] + ") name=" + group, INFO);
				try {
					posix.initgroups(username, parseInt(groups[group])); // Group needs to be an integer (number)
				}
				catch(err) {
					log("initgroups(" + username + ", " + groups[group] + ") name=" + group + " failed: " + err.message, INFO);
				}
			}
		}
	
	log("seteuid to " + uid, DEBUG);
	//posix.seteuid(uid); // Wrapper for process.setuid
	process.setuid(uid);
	//posix.seteuid(uid); // Doesn't seem to do anything
	
	posix.setreuid(uid, uid); // Doesn't seem to do anything
	
	//log(username + " worker process uid=" + uid + " gid=" + gid);
	
	log("After: egid=" + posix.getegid() + " euid=" + posix.geteuid() + " pgid=" + posix.getpgid(gid) + "  ", DEBUG);
	
	if(uid === 0) log(username + " RUNNING AS ROOT!!!", WARN);
	
	if(process.getuid && process.getuid() === 0) throw new Error("Failed to change user! Worker process is still root! process.getuid()=" + process.getuid());
	
	//var chroot = require("chroot");
	//chroot("/home/" + username + "/", username);
	
	// Unshare network namespace
	/*
		var CLONE_NEWNET = 0x40000000;
		var unshare = require("unshare");
		unshare(CLONE_NEWNET);
	*/
	
	//if(gid) process.setgid(gid);
	//if(uid) process.setuid(uid);
	
	}
}

var npmOptions = {
	env: {
		HOME: HOME,
		PATH: "/usr/bin:/bin:/" + UTIL.joinPaths(HOME, ".npm-packages/bin"), // npm want node to be inside PATH
		NPM_CONFIG_PREFIX: UTIL.joinPaths(HOME, ".npm-packages"), // Help npm figure out where to put global packages
		dev: true // So that scripts know we're in "development"
	}
}

var NPM_PATH; // We need the full path to npm-cli.js in order to fork

var isRoot = process.getuid && process.getuid() === 0;
// note: If the user is testing inside a container or VM the user is likely to be root!
if(isRoot) {
	log("It's strongly adviced not to run worker process as superuser!", WARN);
	if(getArg(["crazy", "crazy"]) !== true) throw new Error("Start the server with -crazy to run user worker as root");
}

//if(isRoot) throw new Error("Can not run worker process as superuser!");

var processUser = process.env.SUDO_USER || process.env.LOGNAME || process.env.USER || process.env.LNAME || process.env.USERNAME;

if(process.getuid) log("User worker process is running with uid=" + process.getuid() + " (" + processUser + ") and gid=" +  process.getgid());
else log("Unable to get process uid!", logModule.WARN);

// Set default file permissions
//var newmask = parseInt("0022", 8); // four digits, last three mask, ex: 0o027 ==> 750 file permissions
/*
	Group wwww-data needs needs to have write permission to files in /sock/
	If we need another default umask we could reset the umask after the script has forked!
*/
var newmask = parseInt("0002", 8); // four digits, last three mask, ex: 0o027 ==> 750 file permissions
var oldmask = process.umask(newmask);
//log("Changed umask from " + oldmask.toString(8) + " to " + newmask.toString(8), DEBUG);

// Changed umask from 22 to 77


var parentRequestCallback = {}; // id: callback function
var parentRequestId = 0; // Counter (id) for parentRequestCallback


//console.log(JSON.stringify(process.env, null, 2));
//process.exit();

var user = {};
user.id = 0;
user.name = "";
user.remoteConnections = {};
user.storage = null;
user.connectionId = 0;
user.isSavingStorage = [];
user.rootPath = undefined;
user.runningNodeJsScripts = {};

user.identify = function identify(info) {
	
	//console.log("user.identify: info=" + JSON.stringify(info));
	
	user.id = info.id;
	user.name = info.name;
	user.rootPath = info.rootPath;
	user.defaultWorkingDirectory = info.homeDir;
	user.homeDir = info.homeDir;
	user.cloud = info.cloud;
	user.ip = info.ip;
	user.version = info.version;

	npmOptions.cwd = info.homeDir;

	//console.log("user.defaultWorkingDirectory=" + user.defaultWorkingDirectory);
	
	var module_path = require("path");
	
	if(user.rootPath) { // Use "true" path
		user.rootPath = module_path.resolve(user.rootPath);
		user.rootPath = UTIL.trailingSlash(user.rootPath);
		user.defaultWorkingDirectory = "/";
		//console.log("user.defaultWorkingDirectory=" + user.defaultWorkingDirectory + " (because user.rootPath=" + user.rootPath + ")");
	}
	else if(!user.defaultWorkingDirectory) {
		var editorDir = module_path.resolve("./../");
		user.defaultWorkingDirectory = UTIL.trailingSlash(editorDir);
		//console.log("user.defaultWorkingDirectory=" + user.defaultWorkingDirectory + " (because user had no defaultWorkingDirectory)");
	}
	
	if(VIRTUAL_ROOT) {
		user.defaultWorkingDirectory = "/";
		user.homeDir = "/";
		//console.log("user.defaultWorkingDirectory=" + user.defaultWorkingDirectory + " (because VIRTUAL_ROOT=" + VIRTUAL_ROOT + "  )");
	}
	
	if(info.workspaceDir) user.defaultWorkingDirectory = UTIL.trailingSlash(info.workspaceDir);
	
	var lastCharOfDir = user.defaultWorkingDirectory.substr(user.defaultWorkingDirectory.length-1);
	if(lastCharOfDir != "/" && lastCharOfDir != "\\") throw new Error("user.defaultWorkingDirectory=" + user.defaultWorkingDirectory + " does not end with a slash! info=" + JSON.stringify(info));
	
	
	user.workingDirectory = user.defaultWorkingDirectory;
	
	user.storageDir = user.translatePath( module_path.join(user.homeDir, ".webide/",  "storage/") ) ;
	
	
	console.log("Identified as user.name=" + user.name + " VIRTUAL_ROOT=" + VIRTUAL_ROOT + " rootPath=" + user.rootPath + " homeDir=" + user.homeDir + " storageDir=" + user.storageDir + " workingDirectory=" + user.workingDirectory);
	
}

user.teardown = function teardown(msg, terddownComplete) {
	// Cleanup and then exit!
	
	console.log("Recived teardown request from parent process!");
	
	var scriptsToStop = 0;
	
	scriptsToStop++;API.android.stopEmulator(user, {}, function(err) {
		scriptsToStop--;
		if(err) console.error(err);
		doneMaybe();
	});
	
	scriptsToStop++;API.display.stop(user, {}, function(err) {
		scriptsToStop--;
		if(err) console.error(err);
		doneMaybe();
	});
	
	scriptsToStop++;API.mysql.disconnect(user, {}, function(err) {
		scriptsToStop--;
		if(err) console.error(err);
		doneMaybe();
	});
	
	// Stop running NodeJS scrips
	for(var filePath in user.runningNodeJsScripts) {
		scriptsToStop++;
		stopNodeJsScript(filePath, nodeJsScriptStopped);
	}
	
	
	// Kill all processes started by the worker !?
	// This would also kill scripts in production...
	if(user.id && 1==2) {
		scriptsToStop++;
		setTimeout(function killProcesses() {
			log("Killing all processes spawned by " + user.name + " uid=" + user.id + " ...", DEBUG);
			module_child_process.exec("pkill -U " + user.id, function(err, stdout, stderr) {
				scriptsToStop--;
				if(err) console.error(err);
				if(stderr) log(stderr, NOTICE);
				if(stdout) log(stdout, DEBUG);
				doneMaybe();
			});
		}, 2000);
	}
	
	doneMaybe();
	
	// Disconnect from remote servers etc ...
	
	function nodeJsScriptStopped() {
		scriptsToStop--;
		doneMaybe();
	}
	
	function doneMaybe() {
		if(scriptsToStop === 0) {
			//process.send({done: "teardown"});
			// Give some time for child processes to exit
			setTimeout(function quit() { process.exit(); }, 2000);
			
		}
		else log("Waiting for " + scriptsToStop + " scripts to stop before closing user worker.");
	}
}

user.send = function send(msg, code) {
	
	if(msg !== Object(msg)) {
		msg = {msg: msg};
		if(code) msg.code = code;
	}
	
	process.send({message: msg})
	
}


user.changeWorkingDir = function changeWorkingDir(path) {
	
	//console.trace("Changed working directory to: path=" + path);

	user.workingDirectory = path;
	
	return user.workingDirectory;
}

user.remoteConnectionClosed = function remoteConnectionClosed(protocol, serverAddress) {
	
	// Notify the client about closed connection
	user.send({
		connectionClosed: {protocol: protocol, serverAddress: serverAddress}
	});
	
	delete user.remoteConnections[serverAddress]; // Remove the connection

	// Don't leave the user in a folder on a server we are no longer connected to (the worker outlives the browser session)
	// Match on the address only, because protocol is "ftp" for ftps and "ssh" for sftp connections
	var workingDir = user.workingDirectory ? user.workingDirectory.toLowerCase() : "";
	var afterProtocol = workingDir.indexOf("://");
	var workingDirHost = afterProtocol == -1 ? "" : workingDir.slice(afterProtocol + 3).split("/")[0];
	if(workingDirHost == serverAddress.toLowerCase()) {
		user.changeWorkingDir(user.defaultWorkingDirectory);
	}

}

user.translatePath = function translatePath(pathToFileOrDir) {
	
	// Translates a virtual path to a real file-system path
	
	if(pathToFileOrDir == undefined) throw new Error("pathToFileOrDir=" + pathToFileOrDir);
	
	pathToFileOrDir = UTIL.removeFileColonSlashSlash(pathToFileOrDir);
	
	if(pathToFileOrDir[0] == "~") {
		pathToFileOrDir = pathToFileOrDir.replace("~", user.homeDir);
	}
	
	if(user.rootPath && VIRTUAL_ROOT) {
		var urlModule = require("url");
		var pathModule = require("path");
		
		var parsedUrl = urlModule.parse(pathToFileOrDir);
		
		//console.log("parsedUrl=" + JSON.stringify(parsedUrl));
		
		var protocol = parsedUrl.protocol ? parsedUrl.protocol.toLowerCase() : "LOCAL:";
		protocol = protocol.substring(0, protocol.length-1); // Remove colon: 
		
		//console.log("protocol=" + protocol + " indexOf [" + REMOTE_PROTOCOLS.join(",") + "] = " + REMOTE_PROTOCOLS.indexOf(protocol));
		
		if(REMOTE_PROTOCOLS.indexOf(protocol) != -1) return pathToFileOrDir;
		
		// else: The protocol is not allowed or its a local path
		//console.log("Not a URL (at least not a supported url) pathToFileOrDir=" + pathToFileOrDir);
		
		var lastCharOfPath = pathToFileOrDir.charAt(pathToFileOrDir.length-1);
		
		var isDirectory = (lastCharOfPath == "/" || lastCharOfPath == "\\");
		
		// Problem: //foo/bar/baz will be parsed as root=//foo/bar
		// Solution: Remove double delimiters at start of path
		//var delimiter = UTIL.getPathDelimiter(pathToFileOrDir);
		var delimiter = "/"; // \\[server]\[sharename]\ is a valid (root) path
		while(pathToFileOrDir.charAt(0) == delimiter && pathToFileOrDir.charAt(1) == delimiter) pathToFileOrDir = pathToFileOrDir.substr(1);
		
		var parsedPath = pathModule.parse(pathToFileOrDir);
		
		//console.log("parsedPath=" + JSON.stringify(parsedPath));
		
		var pathToFileOrDirWithoutRoot = pathToFileOrDir.replace(parsedPath.root, "");
		//console.log("pathToFileOrDirWithoutRoot=" + pathToFileOrDirWithoutRoot);
		
		
		// Convert path delimiters to FS delimiters
		//pathToFileOrDirWithoutRoot = UTIL.toSystemPathDelimiters(pathToFileOrDirWithoutRoot);
		
		var translatedPath = pathModule.join(user.rootPath, pathToFileOrDirWithoutRoot);
		//console.log("(after join) translatedPath=" + translatedPath);
		
		translatedPath = pathModule.resolve(translatedPath);
		//console.log("(after resolve) translatedPath=" + translatedPath);
		
		if(translatedPath == "/etc/passwd") {
			console.warn("User name=" + user.name + " is accessing /etc/passwd");
		}
		
		if(isDirectory) translatedPath = UTIL.trailingSlash(translatedPath);
		
		//console.log("translatedPath=" + translatedPath);
		
		// Make sure virutal path is in user.rootPath
		if(translatedPath.indexOf(user.rootPath) != 0) {
			//console.warn("translatedPath=" + translatedPath + " does not contain user.rootPath=" + user.rootPath);
			return new Error("Unable to access path=" + pathToFileOrDir);
		}
		else return translatedPath;
		
	}
	else {
		//console.log("No need to translate (no rootPath)");
		return pathToFileOrDir;
	}
}

user.toVirtualPath = function toVirtualPath(realPath) {
	
	//console.log(user.name + " toVirtualPath realPath=" + realPath);
	
	if(!user.rootPath) {
		//console.log("No need to translate (no rootPath)");
		return realPath;
	}
	
	// Only translate paths that link to the local file system
	var urlModule = require("url");
	var pathModule = require("path");
	var parsedUrl = urlModule.parse(realPath);
	var protocol = parsedUrl.protocol ? parsedUrl.protocol.toLowerCase() : "LOCAL:";
	protocol = protocol.substring(0, protocol.length-1); // Remove colon:
	if(REMOTE_PROTOCOLS.indexOf(protocol) != -1) return realPath;
	
	
	if(  realPath.indexOf(user.rootPath) != 0) {
		throw new Error("realPath=" + realPath + " does not contain user.rootPath=" + user.rootPath);
	}
	
	var virtualPath = realPath.replace(user.rootPath, "");
	
	// Always use slashes for virtual paths
	virtualPath = virtualPath.replace(/\\/g, "/");
	
	// Add a root slash if it doesn't start with a slash
	if(virtualPath.charAt(0) != "/" ) virtualPath = "/" + virtualPath;
	
	
	//console.log("virtualPath=" + virtualPath);
	
	return virtualPath;
	
}


user.loadStorage = function loadStorage(callback) {
	
	// callback storage as a object
	
	var filesRead = 0;
	
	//console.log("Reading storage files for user=" + user.name + " in directory: " + user.storageDir);
	
	if(!user.storageDir.match(/\/|\\$/)) throw new Error("Does not end with a slash: user.storageDir=" + user.storageDir);
	
	if(user.isSavingStorage.length > 0) {
		callback(new Error("Can not retrieve the storage while " + JSON.stringify(user.isSavingStorage) + " is being saved!"));
		throw new Error("Can not read the storage when it's being saved! user.isSavingStorage=" + JSON.stringify(user.isSavingStorage));
	}
	
	var fs = require("fs");
	fs.readdir(user.storageDir, function readingStorageDir(err, files) {
		
		if(err) {
			
			if(err.code == "ENOENT") {
				
				console.log("Creating directory: " + user.storageDir);
				
				API.createPath(user, {pathToCreate:  user.storageDir}, function createdStorageDir(err) {
					if(err) {
						callback(err);
						throw err;
					}
					
					user.storage = {};
					callback(null, user.storage);
					
					console.log("Directory created: " + user.storageDir)
					
				});
			}
			else {
				log("user.name=" + user.name + " uid=" + process.getuid() + " gid=" + process.getgid() + " euid=" + process.geteuid() + " egid=" + process.getegid() + "   ");
				log("readdir err code=" + err.code, WARN);
				callback(err);
				//throw err;
			}
		}
		else {
			
			if(Object.prototype.toString.call( files ) !== '[object Array]') throw new Error("Expected files to be an Array! typeof=" + (typeof files) + " files=" + JSON.stringify(files));
			
			user.storage = {};
			
			if(files.length > 0)  {
				for(var i=0; i<files.length; i++) loadItem(files[i]);
			}
			else {
				callback(null, user.storage);
			}
		}
		
		function loadItem(fileItemName) {
			
			var itemName = decodeURIComponent(fileItemName);
			
			//console.log("Loading item=" + itemName);
			fs.readFile(user.storageDir + fileItemName, "utf8", function readStorageFileItem(err, data) {
				if(err) {
					if(err.code == "EACCES") {
						console.warn("Do not have access to read " + user.storageDir + fileItemName);
						//return callback(err);
					}
					else throw err;
				}
				
				user.storage[itemName] = data;
				
				filesRead++;
				
				//console.log("Done loading item=" + itemName + " (" + filesRead + " or " + files.length + ")");
				
				if(filesRead == files.length) callback(null, user.storage);
				
			});
		}
		
	});
	
	
}

user.saveStorageItem = function saveStorage(itemName, callback) {
	
	console.log("Saving storage item=" + itemName + " for user=" + user.name + " ...");
	
	var fs = require("fs");
	
	var storageString = user.storage[itemName];
	
	// The storage might change while waiting for the file system!!!
	
	if(user.isSavingStorage.indexOf(itemName) != -1) {
		console.warn("USER " + user.name + " IS CURRENTLY SAVING itemName=" + itemName);
		return callback(new Error("Please wait until " + itemName + " has been saved!"));
	}
	
	user.isSavingStorage.push(itemName);
	
	var filePath = user.storageDir + encodeURIComponent(itemName);
	
	//console.log("Creating backup of filePath=" + filePath);
	fs.rename(filePath, filePath + ".backup", function backedUpStorage(err) {
		
		if(err) {
			
			if(err.code != "ENOENT") {
				log("user.name=" + user.name + " uid=" + process.getuid() + " gid=" + process.getgid() + " euid=" + process.geteuid() + " egid=" + process.getegid() + "   ");
				callback(new Error("Not possible to backup " + itemName + " when saving! Error: " + err.message));
				throw err;
			}
			// else: Just create the file if it doesn't exist
		}
		
		//console.log("Saving data to filePath=" + filePath);
		var fs = require("fs");
		fs.writeFile(filePath, storageString, function writeStorage(err) {
			if(err) {
				callback(new Error("Unable to save storage item=" + itemName + " ! Error: " + err.message));
				throw err;
			}
			
			// Some times the file gets corrupt! No idea why. Check if it's corrupt ...
			//console.log("Reading to check for errors: filePath=" + filePath);
			fs.readFile(filePath, "utf8", function checkCorrupt(err, data) {
				if(err) throw err;
				
				if(data != storageString) {
					
					user.send({storageCorrupt: {data: data, storageString: storageString}});
					
					callback(new Error("The storage got corrupt when saving!"));
					
					throw new Error("Storage got corrupt when saving data for user=" + user.name + "\n\
					user.storageDir: " + user.storageDir + "\n\
					itemName: " + itemName + "\n\
					filePath: " + filePath + "\n\
					data: " + data + "\n\
					storageString:" + storageString);
					
					// Attempt to save it again ??
					
				}
				
				var json = {};
				json[itemName] = storageString;
				
				callback(null, json);
				
				while(user.isSavingStorage.indexOf(itemName) != -1) user.isSavingStorage.splice(user.isSavingStorage.indexOf(itemName), 1);
				console.log("Done saving storage item=" + itemName + " for user=" + user.name, 7);
				
			});
			
		});
	});
}


user.removeStorageItem = function removeStorageItem(itemName, callback) {
	
	var fs = require("fs");
	
	var filePath = user.storageDir + encodeURIComponent(itemName);
	
	fs.unlink(filePath, function storageItemFileDeleted(err) {
		if(err) {
			
			callback(err);
			
			console.error(err);
			
			console.log("err.code=" + err.code + " filePath=" + filePath + " itemName=" + itemName + " user.isSavingStorage=" + JSON.stringify(user.isSavingStorage));

			// Error most likely ENOENT due to a bug in the client, so don't crash the user worker because of it

		}
		else {
			
			callback(null);
		}
	});
	
}

process.on('message', function commandMessage(message) {
	// # Process Message
	
	// We can not recive sockJS connection handles!
	
	if(message == undefined) throw new Error("User worker message=" + message);
	
	if(message.identify) {
		user.identify(message.identify);
	}
	else if(message.teardown) {
		user.teardown();
	}
	else if(message.id) {
		var id = message.id;
		var resp = message.parentResponse;
		var err = message.err;
		
		//log( "Got parent response: id=" + id + " resp=" + UTIL.shortString(JSON.stringify(resp)) + " err=" + UTIL.shortString(JSON.stringify(resp)) , DEBUG);
		
		if(parentRequestCallback.hasOwnProperty(id)) {
			parentRequestCallback[id](err, resp);
			delete parentRequestCallback[id];
		}
		else {
			// It might be a response from an earlier life (because we crashed)
			log("No callback saved for parentRequestCallback id=" + id + " resp=" + UTIL.shortString(JSON.stringify(resp)) + " err=" + UTIL.shortString(JSON.stringify(resp)) , DEBUG);
		}
	}
	else if(message.commands) {
		
		var command = message.commands.command;
		var commands = command.split(".");
		var json = message.commands.json;
		var id = message.commands.id;
		
		var funToRun;
		
		if(commands.length > 1) {
			// foo.bar.baz
			funToRun = API;
			for(var i=0; i<commands.length; i++) {
				//log("command=" + command + " i=" + i + " commands=" + JSON.stringify(commands) + " keys=" + Object.keys(funToRun), DEBUG);
				if(funToRun.hasOwnProperty(commands[i])) funToRun = funToRun[commands[i]];
				else return send({error: "Known commands in " + JSON.stringify(commands) + " are: " + JSON.stringify(Object.keys(funToRun)) + " Unknown command=" + command + ": " + UTIL.shortString(message)});
			}
		}
		else {
			if( !API.hasOwnProperty(command) ) return send({error: "Known commands are: " + JSON.stringify(Object.keys(API)) + " Unknown command=" + command + ": " + UTIL.shortString(message)});
			
			funToRun = API[command];
			
		}
		
		if (typeof funToRun !== "function") {
			send({error: "API error: Unknown command: " + command + " (" + typeof funToRun + " in " + commands[0] + " is not a function)", resp: 1});
		}
		else {

			var msgResp = {};
			if(message.internal) msgResp.internal = true;

			console.log("Running funToRun.name=" + funToRun.name + " ...");

			funToRun(user, json, function ranApi(err, answer) {
				if(err) {
					
					if(typeof err.stack != "string" || err.stack.indexOf("\n") == -1) {
						console.trace("Did not get a proper stack for err=" + JSON.stringify(err, null, 2));
					}
					else {
						log("command=" + command + " err.stack=" + JSON.stringify(err.stack));
					}
					
					msgResp.error = "API error: " + (err.message ? err.message : err) + "";

					if(err.code) {
						console.log("err.code=" + err.code);
						msgResp.errorCode = err.code;
					}
					
					if(answer) msgResp.resp = answer;
					else msgResp.resp = 1; // Always send a resp prop so the server.js know what to do

				}
				else {
					if(!answer) {
						log("No data in answer from command=" + command + " json=" + JSON.stringify(json), WARN);
						answer = {};
					}

					msgResp.resp = answer;
				}

				send(msgResp);
			});
		}
	}
	else throw new Error("Unable to handle: message=" + JSON.stringify(message));
	
	function send(answer) {
		
		if(id) answer.id = id;
		
		process.send(answer);
		
	}
	
});

process.on('disconnect', function ipcChannelClosed(message) {
	log("IPC channel is closed!");
	
	/*
		What to do now ?
		We can no longer communicate with the parent process (server.js)
		so there is not much we can do
	*/
	
	process.exit();
	
});

API.showRunningProcesses = function showRunningProcesses(user, json, callback) {
	// In the future use something that works for all platforms!

	module_child_process.exec("ps aux", function(err, stdout, stderr) {
		if(err) return callback(err);
		if(stderr) return callback(new Error(stderr));

		var reSpace = /\s+/;

		//console.log("showRunningProcesses: stdout=" + stdout);

		var rows = stdout.trim().split("\n");
		var th = rows[0].split(reSpace).map(function (name) {
			return name.replace("%", "");
		});

		//console.log("showRunningProcesses: th=" + JSON.stringify(th));

		var runningProcesses = [];
		/*
			USER       PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND
			johan      724  0.0  0.0  18644  2928 pts/0    Ss   20:52   0:00 /bin/bash
			johan     1358  0.0  0.2 1808100 35752 pts/0   Sl+  20:52   0:01 docker run -it -v /home/johan/repo/jzedit/:/srv/webide/ -p 80:80 cloudide
			johan     6694  0.0  0.1 638532 16720 ?        Sl   21:22   0:00 /home/johan/.local/bin/node --inspect-brk=1024 /home/johan/repo/myoroface/woocommerce/order_webhook.js
			johan     7209  0.0  0.0  18604  2892 pts/1    Ss   21:25   0:00 /bin/bash
			johan    25398  0.0  0.0  34412  2216 pts/1    R+   22:03   0:00 ps aux
		*/

		for (var row=1, col, obj; row<rows.length; row++) {
			col = rows[row].split(reSpace);
			col[th.length-1] = col.splice(th.length-1).join(" "); // Last col contains 

			//console.log("showRunningProcesses: col=" + JSON.stringify(col));

			obj={};

			for (var i=0; i<col.length; i++) {
				obj[th[i]] = col[i].trim();
			}
			runningProcesses.push(obj);
		}

		//console.log("showRunningProcesses: runningProcesses=" + JSON.stringify(runningProcesses, null, 2));

		callback(null, JSON.stringify(runningProcesses));
		
	});

}

API.run_nodejs = function run_nodejs(user, json, callback) {
	
	var filePath = user.translatePath(json.filePath);
	if(filePath instanceof Error) return callback(filePath);
	
	var debugit = json.debug || false;
	var nodePath = json.nodePath;
	
	if(nodePath == undefined) whichNode();
	else run();
	
	function whichNode() {
		module_child_process.exec("which node", function(err, stdout, stderr) {
			
			var node = stdout.trim();
			
			log("which node: " + node, DEBUG);
			
			nodePath = node || process.argv[0]; // First argument is the path to the nodejs executable!
			
			run();
		});
	}
	
	function run() {
		if(user.runningNodeJsScripts.hasOwnProperty(filePath)) {
			// Stop the current running script before starting the same script again
			stopNodeJsScript(filePath, function nodeJsScriptKilled() {
				runNodeJsScript(filePath, json.args, json.installAllModules, debugit, nodePath, callback);
			});
		}
		else runNodeJsScript(filePath, json.args, json.installAllModules, debugit, nodePath, callback);
	}
}

API.stop_nodejs = function stop_nodejs(user, json, callback) {
	
	var filePath = user.translatePath(json.filePath);
	if(filePath instanceof Error) return callback(filePath);
	
	stopNodeJsScript(filePath, function nodeJsScriptKilled(err) {
		callback(err, {filePath: filePath});
	});
	
}

API.install_nodejs_module = function install_nodejs_module(user, json, callback) {
	
	if(json.name == undefined) return callback(new Error("Need name of module!"));
	if(json.filePath == undefined) return callback(new Error("Need filePath for where it should be installed!"));
	
	var moduleName = json.name;
	var filePath = user.translatePath(json.filePath);
	if(filePath instanceof Error) return callback(filePath);
	
	var directory = UTIL.getDirectoryFromPath(filePath);
	npmOptions.cwd = directory;
	
	var saveType = "--save"; // Package will appear in your dependencies.
	if(json.saveDev) saveType = "--save-dev"; // Package will appear in your devDependencies
	else if(json.saveOptional) saveType = "--save-optional"; // Package will appear in your optionalDependencies.
	
	installNodejsModule(filePath, moduleName, saveType, function nodejsModuleInstalled(err) {
		callback(err, {name: moduleName});
	});
	
}

API.nodejs_init_list = function nodejs_init_list(user, json, callback) {
	nodejs_init_action("list", USER_PROD_FOLDER, json.pw, callback);
}

API.nodejs_init_stop = function nodejs_init_stop(user, json, callback) {
	var folder = json.folder;
	var pw = json.pw;
	
	if(!folder.match(/(\/|\\)$/)) return callback(new Error("Folder path need to end with a folder delimiter (slash)!"));
	if(pw == undefined) return callback(new Error("User password is needed to stop Node.JS script!"));
	
	var folderName = UTIL.getFolderName(folder);
	
	var prodFolder = USER_PROD_FOLDER + folderName + "/";
	
	nodejs_init_action("stop", prodFolder, pw, callback);
}

API.nodejs_init_restart = function nodejs_init_restart(user, json, callback) {
	var folder = json.folder;
	var pw = json.pw;
	var folderName = UTIL.getFolderName(folder);
	var prodFolder = USER_PROD_FOLDER + folderName + "/";
	
	if(!folder.match(/(\/|\\)$/)) return callback(new Error("Folder path need to end with a folder delimiter (slash)!"));
	if(pw == undefined) return callback(new Error("User password needed to restart " + prodFolder + " !"));
	
	nodejs_init_action("restart", prodFolder, pw, callback);
}

API.nodejs_init_remove = function nodejs_init_removet(user, json, callback) {
	var folder = json.folder;
	var pw = json.pw;
	var folderName = UTIL.getFolderName(folder);
	var prodFolder = USER_PROD_FOLDER + folderName + "/";
	
	if(!folder.match(/(\/|\\)$/)) return callback(new Error("Folder path need to end with a folder delimiter (slash)!"));
	if(pw == undefined) return callback(new Error("User password needed to remove " + prodFolder + " !"));
	
	// Stop before deleting files
	nodejs_init_action("stop", prodFolder, pw, function(stopErr, stopResp) {

		if(stopErr && stopErr.code == "IN_PROGRESS") stopErr = null; // Ignore error about the process already being stopped

		if(stopErr) log(stopErr.message, WARN);
		
		API.deleteDirectory(user, {directory: prodFolder, recursive: true}, function(delErr, delResp) {
			if(delErr) log(delErr.message, WARN);
			callback(stopErr || delErr, stopResp || delResp);
		});
	});
}

API.nodejs_init_deploy = function nodejs_init_deploy(user, json, callback) {
	var folder = json.folder;
	var pw = json.pw;
	
	if(folder == undefined) return callback(new Error("A folder need to be specified where to the find the source code to be deployed! folder=" + folder));
	
	if(!folder.match(/(\/|\\)$/)) return callback(new Error("Folder paths need to end with a folder delimiter (slash)!"));
	if(pw == undefined) return callback(new Error("User password is needed to deploy Node.JS script!"));
	
	
	var pjPath = folder + "package.json";
	
	var fs = require("fs");
	
	fs.readFile(pjPath, "utf-8", function(pjReadErr, pjContent) {
		if(pjReadErr) {
			if(pjReadErr.code == "ENOEND") return callback(new Error("There need to be a package.json the folder: " + folder));
			else return callback(new Error("Unable to read package.json: " + pjReadErr.message));
		}
		
		try {
			var pjParsed = JSON.parse(pjContent);
		}
		catch(pjParseErr) {
			return callback(new Error("Unable to parse package.json: " + pjParseErr.message));
		}
		
		var mainFile = pjParsed.main;
		var projectName = pjParsed.name;
		
		if(mainFile == undefined) {
			var pjMainErr = new Error("package.json needs to have a main entry file specified!");
			pjMainErr.code = "PJMAIN";
			return callback(pjMainErr);
		}
		
		var foldername = UTIL.getFolderName(folder);
		var prodFolder = USER_PROD_FOLDER + foldername;
		
		/*
			note: We could also fpt/sftp/rsync the files to another server!
			And talk to the nodejs_init.service on that server.
		*/
		
		var fs = require("fs");
		fs.mkdir(USER_PROD_FOLDER, function makeSureProdFolderExist(err) {
			if(err) {
				if(err.code != "EEXIST") return callback(err);
			}
			
			console.log("nodejs_init_deploy: Copying folder...");

			if(process.platform === "win32") {
				copyFolderRecursively(folder, prodFolder, {filter: filterPath}, function(copyFolderErr) {
					if(copyFolderErr) return callback(copyFolderErr);
					else {
						nodejs_init_action("restart", prodFolder, pw, callback);
					}
				});
			}
			else {
				/*
					copyFolderRecursively is too slow. tar is fast.
					could use rsync or pipe tar through ssh if remote
				*/
				fs.mkdir(prodFolder, function(err) {
					if(err) {
						if(err.code != "EEXIST") return callback(err);
					}
					var cmd = "tar cf - . | (cd " + prodFolder + " && tar xvf -)";
					var cwd = folder;
					API.run(user, {cwd: folder, command: cmd}, function(err, resp) {
						if(err) return callback("Unable to copy into prod: " + err.message);

						console.log("nodejs_init_deploy: copy stdout=" + resp.stdout);
						console.log("nodejs_init_deploy: copy stderr=" + resp.stderr);

						nodejs_init_action("restart", prodFolder, pw, callback);
					});
				});
			}

			function filterPath(path) {
				if(path.match(/data\/?$/)) return false;
				else return true;
			}
		});
	});
}

API.nodejs_init_ping = function nodejs_init_ping(user, json, callback) {
	// Check if the init server is alive
	
	var rnd = "";
	for (var i=0; i<6; i++) {
		rnd += Math.floor(Math.random() * 10).toString();
	}
	
	nodejs_init_action(rnd, "/ping", "", function(err, resp) {
		if(err) callback(null, {online: false, message: err.message, code: err.code});
		else {
			console.log(resp);
			var online = false;
			if(resp.pong == rnd) {
				online = true;
			}
			callback(null, {online: online});
		}
	});
}

// ## Special API's (that has to use parentRequest)...

API.identify = function identify(user, json, callback) {
	// Handle weird edge case when the user manages to login twice
	
	if(!user.name) throw new Error("Unexpected: user.name=" + user.name);
	
	callback(new Error("Already identified as " + user.name));
}

API.changePassword = function changePassword(user, json, callback) {
	var oldPw = module_pwHash(json.old_password);
	var newPw = module_pwHash(json.new_password);

	var passwordFile = UTIL.joinPaths([user.homeDir, ".webide/", "password"]);

	module_fs.readFile(passwordFile, "utf8", function readPw(err, pwstringFromFile) {
		if(err) throw err;

		if(pwstringFromFile.slice(-1) == "\n") {
			log("Ignoring line-feed in " + passwordFile + "", DEBUG);
			pwstringFromFile = pwstringFromFile.slice(0, -1);
		}

		if(oldPw != pwstringFromFile) {
			return callback(new Error("Old password did not match!"));
		}

		module_fs.writeFile(passwordFile, newPw, function(err) {
			if(err) throw err;
			callback(null);
		});
	});
}

API.serve = function serve(user, json, callback) {
	
	// Serve a folder via HTTP
	
	var folder = user.translatePath(json.folder);
	if(folder instanceof Error) return callback(folder);
	
	console.log("user.name=" + user.name + " serving folder=" + folder);
	
	parentRequest({createHttpEndpoint: {folder: folder}}, function(err, resp) {
		if(err) callback(err);
		else callback(err, {url: resp.url});
	});
}

API.stop_serve = function serve(user, json, callback) {
	
	// Stop serving a folder
	
	var folder = user.translatePath(json.folder);
	if(folder instanceof Error) return callback(folder);
	
	console.log("user.name=" + user.name + " wants to stop serving folder=" + folder);
	
	parentRequest({removeHttpEndpoint: {folder: folder}}, function(err, resp) {
		callback(err, {folder: resp.folder});
	});
}

API.proxy = function createProxy(user, json, callback) {
	// Proxy a URL so it can be accesses from http://currentDomain.com/proxy/name/
	parentRequest({proxy: {name: json.name, url: json.url}}, function(err, resp) {
		if(err) callback(err);
		else callback(err, {name: resp.name, url: resp.url});
	});
}

API.stopProxy = function serve(user, json, callback) {
	// Stop serving a folder
	parentRequest({stopProxy: {name: json.name}}, function(err, resp) {
		callback(err);
	});
}

API.debugInBrowserVnc = function serve(user, json, callback) {
	
	var url = json.url;
	var scriptUrl = json.scriptUrl;
	var breakPoints = json.breakPoints;
	var sourceFile = json.sourceFile;
	
	console.log("user.name=" + user.name + " requesting chromium-browser in VNC and node-inspect");
	
	parentRequest({debugInBrowserVnc: {url: url}}, function(err, resp) {
		console.log("parentRequest returned err=" + err + " resp=" + resp);
		
		if(err) return callback(err);
		
		//debugUsingChromeDebuggingProtocol(resp.chromiumDebuggerPort, url, breakPoints, sourceFile, function(err) {
		callback(err, resp);
		//});
		
	});
}

API.googleDrive = function googleDrive(user, options, callback) {
	/*
		Mount google drive
	*/
	
	parentRequest({googleDrive: options}, function(err, resp) {
		if(err) callback(err);
		else callback(err, resp);
	});
}

API.createMysqlDb = function createMysqlDb(user, options, callback) {
	
	parentRequest({createMysqlDb: options}, function(err, resp) {
		if(err) callback(err);
		else callback(err, resp);
	});
}

API.remoteFile = function remoteFile(user, options, callback) {
	parentRequest({remoteFile: options}, function(err, resp) {
		callback(err, resp);
	});
}

API.remoteFileSave = function remoteFileSave(user, options, callback) {
	parentRequest({remoteFileSave: options}, function(err, resp) {
		callback(err, resp);
	});
}

API.remotePipe = function remotePipe(user, options, callback) {
	parentRequest({pipe: options}, function(err, resp) {
		callback(err, resp);
	});
}

// ### Dropbox
API.startDropboxDaemon = function startDropboxDaemon(user, options, callback) {
	parentRequest({startDropboxDaemon: options || true}, function(err, resp) {
		if(err) callback(err);
		else callback(err, resp);
	});
}
API.checkDropboxDaemon = function checkDropboxDaemon(user, options, callback) {
	parentRequest({checkDropboxDaemon: options || true}, function(err, resp) {
		if(err) callback(err);
		else callback(err, resp);
	});
}
API.stopDropboxDaemon = function stopDropboxDaemon(user, options, callback) {
	parentRequest({stopDropboxDaemon: options || true}, function(err, resp) {
		if(err) callback(err);
		else callback(err, resp);
	});
}

API.vpn = function vpnCommand(user, options, callback) {
	parentRequest({vpn: options}, callback);
}

API.dockerDaemon = function commandDockerDaemon(user, options, callback) {
	parentRequest({dockerDaemon: options}, callback);
}


function nodejs_init_action(action, prodFolder, pw, callback) {
	if(action == undefined) throw new Error("action=" + action);
	if(prodFolder == undefined) throw new Error("prodFolder=" + prodFolder);
	if(pw == undefined) throw new Error("pw=" + pw);
	if(callback == undefined) throw new Error("callback=" + callback);
	
	var http = require("http");
	var options = {
		auth: user.name + ":" + pw,
		hostname: "127.0.0.1",
		port: nodejsDeamonManagerPort,
		path: UTIL.trailingSlash(prodFolder) + "?" + action,
		timeout: 15000 // Stopping a service takes up to 5 seconds as we want to give it a chance to exist gracefully
	};
	log("nodejs_init_action: Connecting to " + options.hostname + " port=" + options.port + " path=" + options.path + " ...", DEBUG);
	httpGet(options, function nodejsInitActionCommand(err, resp) {
		if(err) {
			var error = new Error("Failed to " + action + " " + prodFolder + "\n" + err.message)
			error.code = err.code;
			log("nodejs_init_action: " + error.message + " (code=" + err.code + ")");
			callback(error);
			callback = null;
			return;
		}
		else {

			// A successful response is always a JSON object!

			try {
				var json = JSON.parse(resp);
			}
			catch(err) {
				callback(new Error("Failed to parse resp=" + resp + " returned from " + options.path + " Error: " + err.message));
				callback = null;
				return;
			}

			log("nodejs_init_action: Response json=" + JSON.stringify(json));
			/*
				{
				"restarting": "/home/ltest1/.webide/prod/http_server/"
				}
			*/

			if(json.error) {
				var error = new Error(json.error);
				error.code = json.errorCode;
			}
			else {
				var error = null;
			}

			callback(error, json);
			callback = null;
		}
	});
}


function httpGet(options, callback) {
	
	var url = require('url');
	var address;
	
	if(typeof options == "string") {
		address = options;
		var parse = url.parse(address);
		options = {
			hostname: parse.host,
			port: parse.port || 80,
			path: parse.path,
		};
	}
	
	if(typeof callback != "function") throw new Error("allback function expected! callback=" + callback);
	
	options.method = "GET";
	
	if(!options.headers) options.headers = {
		"Cache-Control": "no-cache"
	}
	
	if(isNaN(parseInt(options.port)) && typeof options.port == "string") {
		options.socketPath = options.port;
	}
	else if(options.port == undefined) options.port = 80;
	
	var endPoint = options.socketPath || options.hostname + ":" + options.port;

	var http = require("http");
	log("Connecting to " + endPoint + " ...", DEBUG);
	var req = http.request(options, function (res) {
		
		res.setEncoding('utf8');
		var rawData = '';
		res.on('data', function http_data(chunk) {
			log("Got data from " + endPoint + ": " + chunk, DEBUG);
			rawData += chunk;
		});
		res.on('end', function http_req_end() {
			log("" + endPoint + " status=" + res.statusCode, DEBUG);
			if(res.statusCode != 200) {
				var error = new Error("Failed to get " + options.path + " statusCode=" + res.statusCode + " data=" + rawData);
				error.code = res.statusCode;
				callback(error);
			}
			else {
				callback(null, rawData);
			}
		});
	});
	
	req.on('error', function (err) {
		// After a timeout we will get a socket hangup error...
		if(callback) callback(err);
		callback = null;
	});

	req.on("timeout", function() {
		req.destroy(); 
		callback(new Error("Request to " + endPoint + " timed ut!"));
		callback = null;
	});
	
	req.end();
}


function installNodejsModule(filePath, moduleName, saveType, callback) {
	var fs = require("fs");
	
	if(filePath == undefined) throw new Error("filePath not defined! filePath=" + filePath);
	if(moduleName == undefined) throw new Error("moduleName not defined! moduleName=" + moduleName);
	if(saveType == undefined) throw new Error("saveType not defined! saveType=" + saveType);
	
	if(typeof callback != "function") throw new Error("Expected callback (" + typeof callback + ") to be a function!");
	
	var directory = UTIL.getDirectoryFromPath(filePath);
	var fileName = UTIL.getFilenameFromPath(filePath);
	var folderName = UTIL.getFolderName(filePath);
	npmOptions.cwd = directory;
	
	console.log("installNodejsModule: moduleName=" + moduleName + " saveType=" + saveType + " npmOptions=" + JSON.stringify(npmOptions)); 
	
	fs.readFile(directory + "package.json", "utf-8", function(err, packageTxt) {
		if(err) {
			if(err.code == "ENOENT") {
				// package.json don't exist! Create it.
				fs.writeFile(directory + "package.json", '' + 
				'{\n' +
				'"name": "' + folderName + '",\n' +
				'"version": "1.0.0",\n' +
				'"description": "",\n' +
				'"main": "' + fileName + '",\n' +
				'"scripts": {\n' +
				'  "test": "echo \\\"Error: no test specified\\\" && exit 1"\n' +
				'},\n' +
				'"keywords": [],\n' +
				'"author": "' + user.name + '",\n' +
				'"license": "ISC"\n' +
				'}\n', "utf8", function (err) {
					
					if(err) return callback(new Error("Failed to create package.json: " + err.message));
					
					return installModule();
					
				});
				
			}
			else return callback(err);
		}
		else {
			
			try {
				var packageObj = JSON.parse(packageTxt);
			}
			catch(parseError) {
				return callback(new Error("Unable to parse package.json: " + parseError.message));
			}
			
			installModule();
		}
	});
	
	function installModule() {
		var arg = ["install", moduleName, saveType];
		npm(arg, function(err, stdout, stderr) {
			
			console.log("npm " + JSON.stringify(arg) + " err=" + err + " stderr=" + stderr + " stdout=" + stdout + " arg=" + JSON.stringify(arg));
			
			if(err) return callback(new Error("Failed to install '" + moduleName + "': " + err.message));
			
			if(stderr) {
				
				var arr = filterNpm(stderr, stdout)
				var stderr = arr[0];
				var stdout = arr[1];
				
				if(stderr) return callback(new Error("Problem installing '" + moduleName + "': " + stderr));
			}
			
			if(stdout) {
				user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), stdout: stdout, type: "npm"}});
			}
			
			return callback(null);
			
		});
	}
}

function filterNpm(stderr, stdout) {
	// Move non critical errors to stdout
	
	stderr = stderr.replace(/npm WARN (.*) No description/, "").trim();
	stderr = stderr.replace(/npm WARN (.*) No repository field\./, "").trim();
	stderr = stderr.replace(/npm WARN (.*) No license field\./, "").trim();
	stderr = stderr.replace(/npm WARN (.*) No README data/, "").trim();
	stderr = stderr.replace(/npm notice created a lockfile as package-lock\.json\. You should commit this file\./, "").trim();
	
	// Move non errors to stdout
	cleanStdErr([
		/^\[BABEL\] Note:.*/,
		/^npm WARN.*/,
		/.*SKIPPING OPTIONAL DEPENDENCY.*/,
		/^WARN.*/
	]);
	
	stderr = stderr.replace(/^npm/, "").trim();
	
	return [stderr, stdout];
	
	function cleanStdErr(regs) {
		var match;
		for (var i=0; i<regs.length; i++) {
			while(match = stderr.match(regs[i])) {;
				stdout += match[0] + "\n";
				stderr = stderr.replace(match[0], "").trim();
			}
		}
	}
	
}

function npm(arg, extraOptions, callback) {
	// Run a NPM command
	
	if(process.platform == "win32") {
		var npmPath = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
		/*
			On Windows we might have to edit (as Administrator) C:\Program Files\nodejs\node_modules\npm\npmrc
			And hardcore the prefix to C:\Program Files\nodejs\node_modules\npm
			in order to prevent error: "Failed to replace env in config: ${APPDATA}"
		*/
	}
	else {
		// npm-cli.js can be placed on different locations depending on OS/distro
		// most likely in /usr/lib or /usr/local/lub
		if(NPM_PATH) {
			var npmPath = NPM_PATH;
		}
		else {
			console.log("Finding NPM path...");

			module_child_process.exec("which npm", function(err, stdout, stderr) {
				if(err || stderr) return callback(new Error("Unable to find npm path! Error: " + (err ? err.message : stderr)));
				var link = stdout.trim();
				console.log("npm link=" + link);
				var fs = require("fs");
				fs.readlink(link, function(err, target) {
					if (err) return callback(new Error("Unable to follow npm link=" + link + " Error: " + err.message));

					var linkFolder = UTIL.getDirectoryFromPath(link);
					NPM_PATH = UTIL.resolvePath(linkFolder, target.trim());

					console.log("Found npmPath=" + npmPath);

					npm(arg, extraOptions, callback)

				});
			});
			return;
		}
	}

	if(typeof extraOptions == "function" && callback == undefined) {
		callback = extraOptions;
		extraOptions = undefined;
	}
	
	if(typeof callback != "function") throw new Error("callback need to be a function!"); // sanity
	
	if(typeof extraOptions == "object") {
		for(var name in extraOptions) {
			npmOptions[name] = extraOptions[name];
		}
	}
	
	npmOptions.execPath = process.argv[0];
	npmOptions.silent = true // Makes us able to capture stdout and stderr, otherwise it will use our stdout and stderr
	
	// The update notifier gives spawn EACCESS because in one of those 238 files it tries to read or write to a file or folder it doesn't have access to.
	// I have not been able to figure out which one it is, just that it does a file operation and spawn pass on the error code
	arg.push("--no-update-notifier"); 
	
	//stdio: ['pipe', 'pipe', 'pipe', 'ipc']; // To be able to access stdout from npmProcess.stdout
	
	var stdout = "";
	var stderr = "";
	var npmError = null;
	
	console.log("Spawning npmPath=" + npmPath + " with arg=" + JSON.stringify(arg) + " npmOptions=" + JSON.stringify(npmOptions) + " ...");
	npmPath = (npmPath + " ").trim();
	// Use fork instead of spawn to prevent running shebang ? 
	// Nope: Fork also executes the shebang!? or does it!? todo: find out!
	var npmProcess = require('child_process').fork(npmPath, arg, npmOptions);
	
	var fakeProgressInterval = setInterval(fakeProgress, 500);
	
	npmProcess.stdout.on('data', function npmProcessStdout(data) {
		stdout += data;
		
		var incrementProgress = 1;
		var incrementProgressMax = 0;
		
		if(data.toString().match(/make:/)) incrementProgressMax += 15;
		
		user.send({progress: [incrementProgress, incrementProgressMax]});
		
		console.log("npm stdout data=" + data);
		
	});
	
	npmProcess.stderr.on('data', function npmProcessStderr(data) {
		stderr += data;
	});
	
	npmProcess.on('error', function npmProcessError(err) {
		
		npmError = err;
		
		console.log("npm error stdout=" + stdout + " stderr=" + stderr + " err.code=" + err.code);
		
		//user.send({npmProgress: {max: 1, value: 1}});
		
		if(err.code == "ENOENT") {
			/*
				
				Possible causes:
				1. It can't find /usr/bin/env 
				
			*/
			var fs = require("fs");
			
			fs.access(npmPath, fs.constants.R_OK, function (err) {
				console.log(err ? 'No Read access to ' +  npmPath: 'Got read access to ' + npmPath);
			});
			
			var folder = UTIL.getDirectoryFromPath(npmPath);
			
			fs.access(folder, fs.constants.R_OK, function (err) {
				console.log(err ? 'No Read access to ' +  folder: 'Got read access to ' + folder);
			});
			
			fs.access(npmPath, fs.constants.F_OK, function (err) {
				console.log(err ? 'No access to ' +  npmPath + " (it doesn't seem to exist)" : 'Got access to ' + npmPath + " (it exist!)");
			});
			
			fs.access(npmPath, fs.constants.X_OK, function (err) {
				console.log(err ? 'No execute access to ' +  npmPath: 'Got execute access to ' + npmPath);
			});
			
			fs.open(npmPath, 'r', function (err, fd) {
				if (err) console.log("Not able to fs.open read " + npmPath);
				else console.log("It's possible to fs.open read " + npmPath);
			});
			
			fs.stat(npmPath, function(err, stats) {
				if(err && err.code == "ENOENT") console.warn("Unable to stat (it doesn't exist): " + npmPath);
				else if(err) throw err;
				else {
					console.log(JSON.stringify(stats, null, 2));
					console.log("isBlockDevice ? " + stats.isBlockDevice());
					console.log("isCharacterDevice ? " + stats.isCharacterDevice());
					console.log("isDirectory ? " + stats.isDirectory());
					console.log("isFIFO ? " + stats.isFIFO());
					console.log("isFile ? " + stats.isFile());
					console.log("isSocket ? " + stats.isSocket());
					console.log("isSymbolicLink ? " + stats.isSymbolicLink());
				}
			});
			
			fs.readFile(npmPath, "utf8", function(err, data) {
				if(err) console.log("Not able to fs.readFile " + npmPath + " (" + err.message + ") code=" + err.code);
				else console.log("It's possible to fs.readFile " + npmPath);
			});
			
			fs.readdir(folder, function(err, files) {
				if(err) return console.log("Not able to fs.readdir " + folder + " (" + err.message + ") code=" + err.code);
				
				console.log("It's possible to fs.readdir " + folder);
				
				var exist = false;
				var fileName = UTIL.getFilenameFromPath(npmPath);
				for (var i=0; i<files.length; i++) {
					if(files[i] == fileName) {
						exist = true;
						break;
					}
				}
				
				if(exist) console.log(fileName + " exists in " + folder);
				else console.log(fileName + " does Not exists in " + folder);
			});
			
		}
		
		// We always get the close event !? Yep
		
	});
	
	npmProcess.on('close', function npmProcessClose(exitCode) {
		console.log("npm " + arg[0] + " exitCode=" + exitCode + " stdout=" + UTIL.shortString(stdout) + "stderr=" + stderr + " stderr.length=" + (stderr && stderr.length));
		if(callback) callback(npmError, stdout, stderr);
		
		clearInterval(fakeProgressInterval);
		user.send({progress: []}); // Finish
	});
	
	function fakeProgress() {
		user.send({progress: [1]});
	}
	
}


function stopNodeJsScript(filePath, callback) {
	
	console.log(user.name + " killing NodeJS script: filePath=" + filePath);
	
	if(!user.runningNodeJsScripts.hasOwnProperty(filePath)) {
		var error = new Error(filePath + " is not running");
		error.code = "NOT_RUNNING";
		return callback(error);
	}
	
	var childProcess = user.runningNodeJsScripts[filePath].childProcess;
	var inspector = user.runningNodeJsScripts[filePath].inspector;
	
	if(inspector) inspector.stop();
	
	// Give it a chance to teardown before killing it
	childProcess.kill('SIGTERM');
	childProcess.kill('SIGINT');
	if(process.platform != "win32") childProcess.kill('SIGQUIT'); // Node.JS on Windows will throw "Unknown signal: SIGQUIT"
	if(process.platform != "win32") childProcess.kill('SIGHUP'); // Node.JS on Windows will throw "Error: kill ENOSYS""
	
	// Give the other kill signals a chance before sending final kill signal
	var killTimeout = setTimeout(function kill() {
		// Now kill it for good
		childProcess.kill('SIGKILL');
		if(childProcess.connected) childProcess.disconnect();
		setTimeout(function wait() {
			// Make sure it has exited
			if(user.runningNodeJsScripts.hasOwnProperty(filePath)) throw new Error("Script should not be running: " + filePath);
			callback(null);
		}, 300);
	}, 3000);
	
	setTimeout(function checkIfStillRunning() {
		// Check if it has exited
		if(!user.runningNodeJsScripts.hasOwnProperty(filePath)) {
			//clearTimeout(signalTimeout);
			clearTimeout(killTimeout);
			if(childProcess.connected) childProcess.disconnect();
			callback(null);
		}
	}, 500);
	
}

function runNodeJsScript(filePath, args, installAllModules, debugit, nodePath, callback) {
	
	if(args == undefined) args = "";
	if(typeof args != "string") throw new Error("args=" + args + " (" + (typeof args) + ") need to be a string!");
	
	var directory = UTIL.getDirectoryFromPath(filePath);
	
	var inspectorPort = 9229;
	var packageJsonExist = false;
	var scriptFilePath = filePath;
	/*
		Clean up .tmp files when nodejs script exit !?
		Keep them in case we need to debug.
	*/
	
	var fs = require("fs");
	
	var rootFolder;
	
	
	findRootFolder(directory);
	
	
	function installDependencies(directory) {
		console.log("installDependencies: directory=" + directory);
		
		if(!directory) return askForDebugPort();
		
		// Only run npm install if node_modules are missing!
		fs.readdir(directory + "node_modules/", function(err, files) {
			if((err && err.code == "ENOENT") || (!err && files.length > 0)) {
				return askForDebugPort();
			}
			else if(err) return callback(err);
			else {
				fs.readFile(directory + "package.json", "utf-8", function(err, packageTxt) {
					if(err) {
						if(err.code == "ENOENT") {
							packageJsonExist = false;
							return askForDebugPort();
						}
						else return callback(err);
					}
					else {
						try {
							var packageObj = JSON.parse(packageTxt);
						}
						catch(parseError) {
							packageJsonExist = false;
							return askForDebugPort();
						}
						
						// Estimate progress
						user.send({progress: [1, Object.keys(packageObj.dependencies).length*2]});
						
						// package.json was found. Lets make sure dependencies exist
						var execFile = require('child_process').execFile;
						var arg = ["install", "--no-progress", "--no-audit"];
						npm(arg, {cwd: directory}, function (err, stdout, stderr) {
							
							user.send({progress: []}); // Finish progress
							
							console.log("npm install err=" + err + " stderr=" + stderr + " stdout=" + stdout + " arg=" + JSON.stringify(arg));
							
							if(err) return callback(new Error("Failed to install dependencies: " + err.message));
							
							if(stderr) {
								
								var arr = filterNpm(stderr, stdout)
								var stderr = arr[0];
								var stdout = arr[1];

								if(stderr) return callback(new Error("Problem installing modules/dependencies': " + stderr));
							}
							
							stdout = stdout.replace(/up to date in [0-9.]*s/, "").trim();
							stdout = stdout.replace(/found 0 vulnerabilities/, "").trim();
							stdout = stdout.replace(/audited (.*) (package|packages) in (.*)/, "").trim();
							
							
							if(stdout) {
								stdout += "\n"; // Re-add the new line after running trim()
								user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), stdout: stdout, type: "npm"}});
							}
							
							packageJsonExist = true;
							askForDebugPort();
							
						});
					}
				});
			}
		});
	}
	
	
	function findRootFolder(directory) {
		console.log("findRootFolder: directory=" + directory);
		directory = UTIL.trailingSlash(directory);
		/*
			Check for package.json or .hg or .git
		*/
		
		var fs = require("fs");
		fs.readdir(directory, function readdir(err, folderItems) {
			if(err) {
				//console.log("findRootFolder: err: " + err.message);
				if(directory == "/home/" && err.code == "EACCES") return askForDebugPort(); // We can't read /home/
				else return callback(err);
			}
			
			// folderItems is name of files and folders
			for (var i=0; i<folderItems.length; i++) {
				if(folderItems[i] == "package.json") {
					//console.log("findRootFolder: Found package.json in " + directory);
					packageJsonExist = true;
					rootFolder = directory;
				}
				else if(folderItems[i] == ".hg" || folderItems[i] == ".git") {
					//console.log("findRootFolder: Found " + folderItems[i] + " in " + directory);
					rootFolder = directory;
				}
				//else console.log("findRootFolder: ? " + folderItems[i]);
			}
			
			if(rootFolder) {
				installDependencies(rootFolder);
			}
			else {
				var folders = UTIL.getFolders(directory);
				
				if(folders.length > 1) {
					findRootFolder(folders[folders.length-2]);
				}
				else {
					//console.log("findRootFolder: root folder not found!");
					installDependencies();
				}
			}
		});
	}
	
	function askForDebugPort() {
		if(debugit) {
			// todo: Don't have to ask for port when in netns !
			parentRequest({tcpPort: 1024}, function(err, port) {
				console.log("parentRequest returned err=" + err + " port=" + port);
				
				if(err) return callback(err);
				
				inspectorPort = port;
				
				if(!inspectorPort) throw new Error("Did not get a tcp port from the parent process! port=" + port);
				
				runIt();
			});
		}
		else runIt()
	}
	
	function runIt() {
		
		console.log(user.name + " starting NodeJS script: nodePath=" + nodePath + " filePath=" + filePath);
		
		var fileName = UTIL.getFilenameFromPath(filePath);
		var nodeScript;
		var nodeScriptArgs = args.split(" ");
		
		var nodeScriptOptions = {
			execPath: nodePath, 
			cwd: directory,
			env: process.env,
			silent: true // Makes it possible to capture stdout and stderr, otherwise it will use this process's stdout and stderr
		};
		
		nodeScriptOptions.env.USER = user.name;
		nodeScriptOptions.env.DEV = true;
		nodeScriptOptions.env.TLD = TLD;
		
		// We want the env variables to be like if we had run the command from terminal/bash shell
		nodeScriptOptions.env.PWD = directory;

		if(debugit) {
			var inspectStr = "--inspect-brk=" + inspectorPort;
			if(nodeScriptOptions.execArgv) nodeScriptOptions.execArgv.unshift(inspectStr);
			else nodeScriptOptions.execArgv = [inspectStr];
		}
		
		// Some code examples use process.env.PORT so we populate it for convenience
if(rootFolder) {
			nodeScriptOptions.env.PORT = UTIL.joinPaths(HOME, "sock/", UTIL.getFolderName(rootFolder));
		}
		else {
			// Use the script name
			nodeScriptOptions.env.PORT = UTIL.joinPaths(HOME, "sock/", UTIL.getFileNameWithoutExtension(filePath));
		}

		start();
		
		
		function start() {
			var child_process = require("child_process");
			console.log("Forking " + scriptFilePath + " ...");
			console.log("nodeScriptArgs=" + JSON.stringify(nodeScriptArgs) + "");
			console.log("nodeScriptOptions=" + JSON.stringify(nodeScriptOptions));
			

			if(user.cloud) {
			var watchDir = UTIL.joinPaths(HOME, 'sock/');
				// Watch for new unix named pipes (unix sockets) so we can delete them when the script stops
				var fs = require("fs");
			var sockWatcher = fs.watch(watchDir, sockEvent);
				var createdSockets = [];
			}
			
			nodeScript = child_process.fork(scriptFilePath, nodeScriptArgs, nodeScriptOptions);
			// The node worker will chroot to user's home dir, setegid and seteuid ????? HUH ?
			
			nodeScript.on("message", messageFromNodeScript);
			nodeScript.on("error", nodeScriptError);
			nodeScript.on("close", nodejScriptClose); // Use close instead of exit, becuase it will not exit if it fails to start (but will always close)
			
			nodeScript.stdout.on('data', nodejsScriptStdout);
			nodeScript.stderr.on('data', nodejsScriptStderr);
			
			// note: The worker process will not close/exit (unless there's an error) if it has to listen for messages from parent
			
			user.runningNodeJsScripts[filePath] = {childProcess: nodeScript, isDebugger: debugit, sockWatcher: sockWatcher, createdSockets: createdSockets};
			
			callback(null, {filePath: filePath});
			
			
			function sockEvent(eventType, filename) {
				// filename is just the file name, not the whole path!
				console.log("runNodeJsScript:runIt:start:sockEvent: eventType=" + eventType + " filename=" + filename);
				if(!filename) console.warn("runNodeJsScript:runIt:start:sockEvent: eventType=" + eventType + " filename=" + filename + " (file created in " + watchDir + " but fs watcher does not report a file name)");
				else {
					createdSockets.push(watchDir + filename);
					// Always use http: just in case the SSL registration failed (even though it will result in an additional roundtrip)
					user.send({nodejsUrl: {url: "http://" + filename + "." + user.name + "." + TLD, scriptName: user.toVirtualPath(filePath)}});
					
				}
			}
		}
		
		function messageFromNodeScript(message, handle) {
			console.log(user.name + ":" + filePath + ":message: message=" + message + " handle=" + handle);
			console.log(message);
			user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), ICP: message}});
		}
		
		function nodejScriptClose(code, signal) {
			console.log(user.name + ":" + filePath + ":close: code=" + code + " signal=" + signal);
			
			var script = user.runningNodeJsScripts[filePath];
			
			if(script.createdSockets) script.createdSockets.forEach(deleteFile); // Delete so user wont get "address in use" error next time the script is run
			if(script.sockWatcher) script.sockWatcher.close(); // Stop watching for changes!
			if(script.inspector) script.inspector.stop(); // Stop the inspector client
			
			delete user.runningNodeJsScripts[filePath];
			
			user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), close: {code: code, signal: signal}}});
			
			function deleteFile(filePath) {
				var fs = require("fs");
				fs.unlink(filePath, function localFileDeleted(err) {
					if(err) console.warn("Failed to delete unix named pipe (socket): filePath=" + filePath);
				});
			}
		}
		
		function nodeScriptError(err) {
			console.log(user.name + " nodejs script error: err=" + err);
			
			// Note: There will be no exit event if nodejs fail to start! So we'll listen for close instead, which will always fire, even if it fails to start.
			
			console.log("err.code=" + err.code);
			console.log("err.message=" + err.message);
			
			if(err.message == "spawn /usr/bin/node ENOENT") user.send("Failed to start nodejs. Contact system administrator.");
			
			//user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), error: err.message}});
		}
		
		function stdin(text) {
			console.log(user.name + ":" + filePath + ":stdin: " + text);
			
			nodeScript.stdin.write(text + "\n");
		}
		
		function nodejsScriptStdout(data) {
			var text = data.toString("utf8");
			console.log(user.name + ":" + filePath + ":stdout: " + UTIL.lbChars(text) + "");
			
			user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), stdout: text}});
		}
		
		function nodejsScriptStderr(data) {
			
			var stderr = data.toString("utf8");
			
			console.log(user.name + ":" + filePath + ":stderr: " + debugText(stderr) + " (" + (typeof data) + ") =  " + data + "");
			
			if(debugit) {
				
				stderr = stderr.trim(); // Some node.js versions add a LF while others dont!?

				// Ignore debugger messages
				if(stderr == "Debugger attached.") return; 
				if(stderr == "For help see https://nodejs.org/en/docs/inspector") return; // node 8
				if(stderr == "For help, see: https://nodejs.org/en/docs/inspector") return; // node 14

				if(stderr == "Waiting for the debugger to disconnect...") {
					if( user.runningNodeJsScripts[filePath].inspector ) user.runningNodeJsScripts[filePath].inspector.stop();
					return;
				}
				
				
				// Check for debugger url
				// Debugger listening on ws://127.0.0.1:1030/3ad4f49d-215f-40b7-b85a-1fd27c0bd0e5
				var matchDebugger = stderr.match(/Debugger listening on ([^\n]*)/);
				if(matchDebugger) {
					if(!module_Websocket) {
						console.warn("Module ws not loaded! Unable to start inspector!");
					}
					else {
						var debuggerUrl = matchDebugger[1];
						user.runningNodeJsScripts[filePath].inspector = createInspector(debuggerUrl);
					return; // Don't send the message to the user
					}
				}
			}
			
			var matchModuleError = stderr.match(/Error: Cannot find module '(.*)'/);
			
			if(matchModuleError) {
				
				if(installAllModules) {
					// Try to install the module and run the script again
					installNodejsModule(filePath, matchModuleError[1], "--save", function(err) {
						if(err) user.send(err.message);
						else {
							
							if(user.runningNodeJsScripts.hasOwnProperty(filePath)) stopNodeJsScript(filePath, function scriptStopped(err) {
								if(err) console.log(err.message); // Means the script was already stopped.
								runNodeJsScript(filePath, args, installAllModules, debugit, nodePath, function(err) {
									if(err) user.send(err.message);
								});
							})
							
						}
					});
					
				}
				else {
					user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), cannotFindModule: matchModuleError[1]}});
				}
			}
			
			user.send({nodejsMessage: {scriptName: user.toVirtualPath(filePath), stderr: stderr}});
		}
	}
}

function createInspector(url) {
	
	var ws = new module_Websocket(url);
	var reqId = 0;
	
	ws.on('open', function wsOpen() {
		req("Runtime.enable");
		req("Runtime.runIfWaitingForDebugger");
	});
	
	ws.on('close', function wsClose(code, reason) {
		console.log("wsClose: code=" + code + " reason=" + reason);
	});
	
	ws.on('error', function wsError(err, code, reason) {
		console.log("wsError: code=" + code + " reason=" + reason);
	});
	
	ws.on('message', function wsMessage(data) {
		console.log("wsMessage: data=" + JSON.stringify(data, null, 2));
		
		try {
			var json = JSON.parse(data);
		}
		catch(err) {
			console.warn("Failed to parse (" + err.message + "): " + data);
			return;
		}
		
		var method = json.method;
		
		if(json.error) {
			return console.warn( "Inspector error: \n" + JSON.stringify(json, null, 2) );
		}
		
		if(method=="Runtime.consoleAPICalled") {
			var strings = [];
			var args = json.params.args;
			for (var i=0; i<args.length; i++) {
				if(args[i].hasOwnProperty("value")) strings.push( string(args[i].value) );
				else if( args[i].type=="object" && args[i].preview) {
					strings.push( getProps( args[i].preview.properties ) );
				}
			}
			
			var text = strings.join(" ");
			
			user.send({
				nodejsDebug: {
					console: {
						type: json.params.type, 
						msg: text,
						stack: json.params.stackTrace
					}
				} 
			});
		}
		
		function getProps(prop) {
			var str = "{";
			for (var i=0; i<prop.length; i++) {
				str = str + prop[i].name + ": ";
				
				if( prop[i].type == "string") str = str + '"' + prop[i].value + '"';
				else str = str + prop[i].value
				
				str += ", ";
			}
			
			str = str.slice(0, -2) + "}";
			
			return str;
		}
		
	});
	
	function string(x) {
		return JSON.stringify(x);
	}
	
	function req(method, params) {
		if(ws.readyState != ws.OPEN) return console.warn("Winsocket not open! Unable to send req: method=" + method + " params=" + params);
		
		var json = {
			id: ++reqId,
			method: method,
		}
		
		if(params) json.params = params;
		
		var data = JSON.stringify(json);
		
		ws.send(data);
	}
	
	var inspector = {
		stop: function stop() {
			// Check to avoaid Error: WebSocket is not open: readyState 2 (CLOSING)
			if(ws.readyState != ws.CLOSING && ws.readyState != ws.CLOSED) ws.close();
		},
		setBreakPoint: function breakpoint() {
		}
	}
	
	return inspector;
}





function parentRequest(req, callback) {
	
	var id = ++parentRequestId;
	
	//log("Sendiing parent request: id=" + id + " req=" + UTIL.shortString(JSON.stringify(req)), DEBUG);
	
	process.send({id: id, request: req});
	parentRequestCallback[id] = callback;
}

function debugText(text) {
	var d = "";
	for (var i=0, c; i<text.length; i++) {
		c = text.charCodeAt(i);
		if(c==0) d += "NUL";
		else if(c==1) d += "SOH";
		else if(c==2) d += "STX";
		else if(c==3) d += "ETX";
		else if(c==4) d += "EOT";
		else if(c==5) d += "ENQ";
		else if(c==6) d += "ACK";
		else if(c==7) d += "BEL";
		else if(c==8) d += "BS";
		else if(c==9) d += "HT";
		else if(c==10) d += "LF";
		else if(c==11) d += "VT";
		else if(c==12) d += "FF";
		else if(c==13) d += "CR";
		else if(c==14) d += "SO";
		else if(c==15) d += "SI";
		else if(c==16) d += "DLE";
		else if(c==17) d += "DC1";
		else if(c==18) d += "DC2";
		else if(c==19) d += "DC3";
		else if(c==20) d += "DC4";
		else if(c==21) d += "NAK";
		else if(c==22) d += "SYN";
		else if(c==23) d += "ETB";
		else if(c==24) d += "CAN";
		else if(c==25) d += "EM";
		else if(c==26) d += "SUB";
		else if(c==27) d += "ESC";
		else if(c==28) d += "FS";
		else if(c==29) d += "GS";
		else if(c==30) d += "RS";
		else if(c==31) d += "US";
		else if(c>=32 && c<=126) d += text.charAt(i);
		else if(c==127) d += "DEL";
		
		else if(c==160) d += "SPACE";
		else if(c>=161 && c<=255) d += text.charAt(i);
		else d += "_" + c + "_";
	}
	
	return d;
}



// Overload console.log 
console.log = function() {
	var msg = arguments[0];
	for (var i = 1; i < arguments.length; i++) msg += " " + arguments[i];
	log(user.name + ": " + msg, 7, 2);
}

// Overload console.warn
console.warn = function() {
	var msg = arguments[0];
	for (var i = 1; i < arguments.length; i++) msg += " " + arguments[i];
	log(user.name + ": " + msg, 4, 3);
}

// Overload console.error
console.error = function() {
	var msg = arguments[0];
	if(msg instanceof Error) {
		var stack = msg.stack;
msg = msg.message;
	}
	for (var i = 1; i < arguments.length; i++) msg += " " + arguments[i];
	log(user.name + ": " + msg + (stack?stack:""), 3);
}


