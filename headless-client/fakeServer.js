/*

	A fake backend that runs in the same process as the editors. The editors connect to it through a fake SockJS,
	so CLIENT.js and the protocol are the same as with the real server.

	Nothing is delivered by itself: each connection has a queue of messages in each direction, and
	the caller decides when they are delivered (deliverToServer, deliverToClient, flush).
	This way any ordering that can happen on a real network can be reproduced.

	login, join, leave and echo work like in server/server.js. Files and storage are kept in memory.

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
		conn.toClient.push(JSON.stringify(obj));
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
		ping: function ping(json, conn, callback) {
			callback(null, json.data);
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

	function removeConnection(conn) {
		var index = connections.indexOf(conn);
		if(index == -1) return;
		connections.splice(index, 1);
		if(conn.cId !== null && loggedInConnections().length > 0) {
			sendToAll({clientLeave: {ip: "127.0.0.1", cId: conn.cId, connectedClientIds: connectedClientIds(), alias: conn.alias, connectionCLientAliases: aliases()}});
		}
	}

	function deliverToServer(conn) {
		// Lets the server process the oldest message from this connection
		if(conn.toServer.length == 0) return false;
		handle(conn, conn.toServer.shift());
		return true;
	}

	function deliverToClient(conn, onError) {
		// Lets the client receive the oldest message from the server
		if(!conn.socket) return false;
		if(conn.socket.readyState == 0) {
			conn.socket.readyState = 1;
			call(conn.socket.onopen, {}, onError);
			return true;
		}
		if(conn.toClient.length == 0) return false;
		call(conn.socket.onmessage, {data: conn.toClient.shift()}, onError);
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
		unknownCommands: unknownCommands,
		createSocket: function createSocket(connectionsOfClient) {
			// Returns a SockJS for one editor. connectionsOfClient is an Array that gets the connections that editor makes
			return function FakeSockJS(url) {
				var socket = this;
				var conn = {socket: socket, cId: null, alias: null, toServer: [], toClient: []};
				socket.url = url;
				socket.readyState = 0;
				socket.send = function sendToServer(message) {
					if(socket.readyState == 1) conn.toServer.push(message);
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
