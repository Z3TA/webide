/*

	A fake backend that runs in the same process as the editors. The editors connect to it through a fake SockJS,
	so CLIENT.js and the protocol are the same as with the real server.

	Nothing is delivered by itself: each connection has a queue of messages in each direction, and
	the caller decides when they are delivered (deliverToServer, deliverToClient, flush).
	This way any ordering that can happen on a real network can be reproduced.

	login, join, leave and echo work like in server/server.js. Files and storage are kept in memory.

	With options.backend (see virtualBackend.js and realBackend.js) all other commands are run by the real server/user_worker.js.
	The commands here are simpler, and only what most editor bugs need.

*/

var crypto = require("crypto");

var GS = String.fromCharCode(29);
var HOME_DIR = "/home/ltest1/";

function sha256(text) {
	return crypto.createHash("sha256").update(text).digest("hex");
}

module.exports = function createFakeServer(options) {
	options = options || {};

	var files = Object.create(null); // path: content
	var storage = {};
	var connections = []; // Open (or opening) connections
	var connectionIdCounter = 0;
	var echoCounter = 1;
	var unknownCommands = [];
	var messageLog = []; // What has been sent between the editors and the server, for finding out what went wrong
	var backend = options.backend || null;
	var now = options.now || Date.now; // For messages that are delivered after some time

	if(options.files) Object.keys(options.files).forEach(function addFile(path) {
		files[path] = options.files[path];
	});

	function loggedInConnections() {
		return connections.filter(function loggedIn(conn) { return conn.cId !== null; });
	}

	function connectedClientIds() {
		return loggedInConnections().map(function id(conn) { return conn.cId; });
	}

	function aliases() {
		var obj = {};
		loggedInConnections().forEach(function add(conn) { obj[conn.cId] = conn.alias; });
		return obj;
	}

	function send(conn, obj) {
		var message = JSON.stringify(obj);
		logMessage(conn, "<=", message);
		conn.toClient.push({data: message, time: now()});
	}

	function logMessage(conn, arrow, message) {
		messageLog.push({cId: conn.cId, text: arrow + " " + message});
		if(messageLog.length > 5000) messageLog.shift();
	}

	function sendToAll(obj) {
		loggedInConnections().forEach(function sendToConnection(conn) { send(conn, obj); });
	}

	function fileError(message, code) {
		var err = new Error(message);
		err.code = code;
		return err;
	}

	var commands = {
		"spellcheck.languages": function spellcheckLanguages(json, conn, callback) {
			// The editor disables the spellchecker quietly when it gets this error
			callback(fileError("The fake server has no dictionaries", "MODULE_MISSING"));
		},
		setWorkingDirectory: function setWorkingDirectory(json, conn, callback) {
			callback(null, {path: json.path});
		},
		run: function run(json, conn, callback) {
			callback(null, {stdout: "v22.0.0\n", stderr: ""});
		},
		"terminal.list": function terminalList(json, conn, callback) {
			callback(fileError("The fake server has no terminals", "MODULE_MISSING"));
		},
		nodejs_init_ping: function nodejsInitPing(json, conn, callback) {
			callback(fileError("The fake server has no nodejs_init", "ENOENT"));
		},
		cpu: function cpu(json, conn, callback) {
			callback(fileError("The fake server has no CPU info", "ENOSYS"));
		},
		memory: function memory(json, conn, callback) {
			callback(fileError("The fake server has no memory info", "ENOSYS"));
		},
		workingDirectory: function workingDirectory(json, conn, callback) {
			callback(null, {path: HOME_DIR});
		},
		storageGetAll: function storageGetAll(json, conn, callback) {
			callback(null, {storage: JSON.parse(JSON.stringify(storage))});
		},
		storageSet: function storageSet(json, conn, callback) {
			storage[json.item] = json.value;
			callback(null, {saved: json.item});
		},
		storageRemove: function storageRemove(json, conn, callback) {
			delete storage[json.item];
			callback(null, {removed: json.item});
		},
		readFromDisk: function readFromDisk(json, conn, callback) {
			if(!(json.path in files)) return callback(fileError("File not found: " + json.path, "ENOENT"));
			var data = files[json.path];
			callback(null, {path: json.path, data: data, hash: sha256(data)});
		},
		saveToDisk: function saveToDisk(json, conn, callback) {
			files[json.path] = json.text;
			callback(null, {path: json.path, hash: sha256(json.text)});
		},
		hash: function hash(json, conn, callback) {
			if(!json.path) return callback(null, sha256(json.text || ""));
			if(!(json.path in files)) return callback(fileError("File not found: " + json.path, "ENOENT"));
			callback(null, sha256(files[json.path]));
		},
		getFileSizeOnDisk: function getFileSizeOnDisk(json, conn, callback) {
			if(!(json.path in files)) return callback(fileError("File not found: " + json.path, "ENOENT"));
			callback(null, {size: Buffer.byteLength(files[json.path])});
		},
		createPath: function createPath(json, conn, callback) {
			callback(null, {path: json.pathToCreate});
		},
		listFiles: function listFiles(json, conn, callback) {
			var dir = json.pathToFolder || json.path || HOME_DIR;
			var list = Object.keys(files).filter(function inDir(path) {
				return path.indexOf(dir) == 0 && path.slice(dir.length).indexOf("/") == -1;
			}).map(function info(path) {
				return {type: "-", name: path.slice(dir.length), path: path, size: Buffer.byteLength(files[path]), date: new Date(0)};
			});
			callback(null, list);
		}
	};

	function handle(conn, message) {
		var parts = message.split(GS);
		var id = parseInt(parts[0]);
		var command = parts[1];
		var json = parts.length > 2 ? JSON.parse(parts[2]) : {};
		logMessage(conn, "=>", id + " " + command + (parts.length > 2 ? " " + parts[2] : ""));

		function reply(obj) {
			obj.id = id;
			send(conn, obj);
		}

		if(command == "identify") {
			conn.cId = ++connectionIdCounter;
			conn.alias = json.alias || ("client" + conn.cId);
			reply({resp: {loginSuccess: {
				user: json.username, alias: conn.alias, sessionId: json.sessionId, ip: "127.0.0.1", cId: conn.cId,
				connectedClientIds: connectedClientIds(), editorVersion: json.editorVersion, platform: "linux",
				homeDir: HOME_DIR, cloud: false, installDirectory: "/srv/webide/"
			}}});
			sendToAll({id: 0, clientJoin: {ip: "127.0.0.1", cId: conn.cId, connectedClientIds: connectedClientIds(), alias: conn.alias, connectionCLientAliases: aliases()}});
		}
		else if(command == "echo") {
			// Sent to all clients, including the one that sent it, which is what decides the order of changes
			json.echoCounter = ++echoCounter;
			json.cId = conn.cId;
			json.alias = conn.alias;
			sendToAll({echo: json});
		}
		else if(command == "log" || command == "logout") return;
		else if(command == "ping") reply({resp: json.data}); // server.js answers this itself
		else if(backend) backend.request(conn.cId + "|" + id, command, json); // Same id as server.js gives the user worker
		else if(commands.hasOwnProperty(command)) {
			commands[command](json, conn, function commandDone(err, resp) {
				if(err) reply({error: err.message, errorCode: err.code});
				else reply({resp: resp});
			});
		}
		else {
			if(unknownCommands.indexOf(command) == -1) unknownCommands.push(command);
			reply({error: "The fake server does not implement the command " + command, errorCode: "ENOSYS"});
		}
	}

	function receiveFromBackend(onCrash) {
		// Passes on what the real user worker has sent, like messageFromWorker in server/server.js. Returns the number of messages
		var messages = backend ? backend.messages() : [];
		messages.forEach(function passOn(message) {
			if(message.crash !== undefined) onCrash(new Error("The user worker process crashed: " + message.crash));
			else if(message.message) sendToAll(message.message);
			else if(message.id) {
				var parts = String(message.id).split("|");
				message.id = parseInt(parts[1]);
				loggedInConnections().forEach(function answer(conn) { if(conn.cId == parts[0]) send(conn, message); });
			}
		});
		return messages.length;
	}

	function removeConnection(conn) {
		var index = connections.indexOf(conn);
		if(index == -1) return;
		connections.splice(index, 1);
		if(conn.cId !== null && loggedInConnections().length > 0) {
			sendToAll({clientLeave: {ip: "127.0.0.1", cId: conn.cId, connectedClientIds: connectedClientIds(), alias: conn.alias, connectionCLientAliases: aliases()}});
		}
	}

	function deliverToServer(conn, minAge) {
		// Lets the server process the oldest message from this connection. minAge: only if it was sent this many ms ago
		if(conn.toServer.length == 0 || isYounger(conn.toServer[0], minAge)) return false;
		handle(conn, conn.toServer.shift().data);
		return true;
	}

	function isYounger(message, minAge) {
		return minAge !== undefined && now() - message.time < minAge;
	}

	function deliverToClient(conn, onError, minAge) {
		// Lets the client receive the oldest message from the server
		if(!conn.socket) return false;
		if(conn.socket.readyState == 0) {
			conn.socket.readyState = 1;
			call(conn.socket.onopen, {}, onError);
			return true;
		}
		if(conn.toClient.length == 0 || isYounger(conn.toClient[0], minAge)) return false;
		call(conn.socket.onmessage, {data: conn.toClient.shift().data}, onError);
		return true;
	}

	function call(fun, arg, onError) {
		if(!fun) return;
		try {
			fun(arg);
		}
		catch(err) {
			onError(err);
		}
	}

	return {
		files: files,
		storage: storage,
		backend: backend,
		receiveFromBackend: receiveFromBackend,
		readFile: function readFile(path) { return backend ? backend.readFile(path) : files[path]; },
		writeFile: function writeFile(path, content) {
			if(backend) backend.writeFile(path, content);
			else files[path] = content;
		},
		unknownCommands: unknownCommands,
		messageLog: messageLog,
		sendToAll: sendToAll,
		createSocket: function createSocket(connectionsOfClient) {
			// Returns a SockJS for one editor. connectionsOfClient is an Array that gets the connections that editor makes
			return function FakeSockJS(url) {
				var socket = this;
				var conn = {socket: socket, cId: null, alias: null, toServer: [], toClient: []};
				socket.url = url;
				socket.readyState = 0;
				socket.send = function sendToServer(message) {
					if(socket.readyState == 1) conn.toServer.push({data: message, time: now()});
				};
				socket.close = function closeSocket() {
					if(socket.readyState == 3) return;
					socket.readyState = 3;
					removeConnection(conn);
					if(socket.onclose) socket.onclose({});
				};
				connections.push(conn);
				connectionsOfClient.push(conn);
			};
		},
		disconnect: function disconnect(conn) {
			// The connection is lost: messages that have not been delivered are gone
			conn.toServer.length = 0;
			conn.toClient.length = 0;
			conn.socket.close();
		},
		deliverToServer: deliverToServer,
		deliverToClient: deliverToClient
	};
};
