/*

	Runs the real server/user_worker.js for the editors in session.js, instead of the commands in fakeServer.js.
	Use it for bugs in the backend: a crash in the user worker becomes an error in the script.

	var backend = createRealBackend({files: {"/home/ltest1/a.txt": "hi"}, heapMb: 200});
	backend.request("12", "findFiles", {...});
	backend.wait(1000);          // Blocks until the user worker has sent something (or the time is up)
	backend.messages();          // [{id: "12", resp: {...}}, {message: {...}}, {crash: "stderr"}]

	The editors run synchronously with a virtual clock, but the user worker is a process that answers when it's ready.
	So this process has to block while waiting: the user worker is started by a worker thread (realBackendThread.js)
	that passes the messages on.

	The home directory is a temporary folder: /home/ltest1 is replaced with the path to it in everything that is sent to
	the user worker, and the other way around in what it answers. (It has a setting for a virtual root, but that is not
	used in production, and has bugs of its own. Eg. findFiles crashes)

	The user worker needs the modules in package.json (npm install). They are installed in the test container, see drive.js

*/

var fs = require("fs");
var os = require("os");
var path = require("path");
var workerThreads = require("worker_threads");

var ROOT = path.join(__dirname, "..");
var HOME = "/home/ltest1";
var HOME_DIR = HOME + "/";

function createRealBackend(options) {
	options = options || {};
	if(!createRealBackend.isAvailable()) throw new Error("The npm modules of the server are not installed in " + ROOT + ". Run drive.js with --container");

	var rootPath = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "headless-backend-" + process.pid + "-"));
	fs.mkdirSync(realPath(HOME_DIR + ".webide/storage/"), {recursive: true});
	Object.keys(options.files || {}).forEach(function write(filePath) { writeFile(filePath, options.files[filePath]); });

	var signal = new Int32Array(new SharedArrayBuffer(4)); // Counts the messages from the thread, so we can sleep until it changes
	var seen = 0;
	var channel = new workerThreads.MessageChannel();
	var pendingIds = [];
	var pendingCommands = {}; // id: command
	var received = [];
	var thread = new workerThreads.Worker(path.join(__dirname, "realBackendThread.js"), {
		workerData: {signal: signal, port: channel.port1, homeDir: realPath(HOME_DIR), heapMb: options.heapMb, installDirectory: ROOT},
		transferList: [channel.port1]
	});
	thread.unref();

	process.on("exit", function removeTemporaryFiles() {
		channel.port2.postMessage({stop: true});
		// Give the thread time to stop the user worker, or the user worker writes files after we have removed them
		Atomics.wait(signal, 0, Atomics.load(signal, 0), 1000);
		require("child_process").spawnSync("chmod", ["-R", "u+rwX", rootPath]); // Scripts might have made them unreadable
		fs.rmSync(rootPath, {recursive: true, force: true});
	});

	function realPath(virtualPath) {
		return path.join(rootPath, virtualPath);
	}

	function writeFile(virtualPath, content) {
		fs.mkdirSync(path.dirname(realPath(virtualPath)), {recursive: true});
		fs.writeFileSync(realPath(virtualPath), content);
	}

	function collect() {
		var entry;
		while((entry = workerThreads.receiveMessageOnPort(channel.port2)) !== undefined) {
			var message = JSON.parse(JSON.stringify(entry.message).split(realPath(HOME)).join(HOME));
			if(message.id !== undefined && pendingIds.indexOf(message.id) != -1) pendingIds.splice(pendingIds.indexOf(message.id), 1);
			if(message.crash !== undefined) pendingIds.length = 0; // They will never be answered
			received.push(message);
		}
	}

	return {
		rootPath: rootPath,
		realPath: realPath,
		writeFile: writeFile,
		readFile: function readFile(virtualPath) {
			return fs.existsSync(realPath(virtualPath)) ? fs.readFileSync(realPath(virtualPath), "utf8") : undefined;
		},
		request: function request(id, command, json) {
			pendingIds.push(id);
			pendingCommands[id] = command;
			channel.port2.postMessage(JSON.parse(JSON.stringify({commands: {command: command, json: json, id: id}}).split(HOME).join(realPath(HOME))));
		},
		pending: function pending() {
			// The commands that have not been answered
			return pendingIds.map(function name(id) { return pendingCommands[id]; });
		},
		forgetPending: function forgetPending() {
			// Don't wait for them any more
			pendingIds.length = 0;
		},
		wait: function wait(ms) {
			if(Atomics.load(signal, 0) == seen) Atomics.wait(signal, 0, seen, ms);
			seen = Atomics.load(signal, 0);
			collect();
			return received.length > 0;
		},
		messages: function messages() {
			collect();
			return received.splice(0);
		}
	};
}

createRealBackend.isAvailable = function isAvailable() {
	// The user worker stops right away if these are missing
	return ["rimraf", "which", "ncp"].every(function isInstalled(name) { return fs.existsSync(path.join(ROOT, "node_modules", name)); });
};

module.exports = createRealBackend;
