/*

	Runs the real server/user_worker.js (and everything it loads: server_api.js, plugins) inside this process, with a
	virtual disk, the virtual clock, and no network. So the backend code is the same as in production, but it always
	does the same thing, and the disk can be slow or broken on demand.

	No npm modules are needed. But the ones that only calculate things (PURE_NPM_MODULES) are used if they are installed,
	like in the test container. Without them, a command that needs one fails.

	It has the same interface as realBackend.js, which runs user_worker.js as a process of its own. Use that one for
	things that need other programs: hg, git, a terminal, a FTP server ...

*/

var fs = require("fs");
var path = require("path");
var vm = require("vm");
var EventEmitter = require("events");
var createVirtualDisk = require("./virtualDisk.js");

var ROOT = path.join(__dirname, "..");
var HOME_DIR = "/home/ltest1/";
var NODE_MODULES = ["assert", "crypto", "events", "os", "path", "stream", "string_decoder", "url", "util", "zlib", "vm", "querystring", "repl", "readline", "buffer", "tty"]; // They don't touch the disk or the network

// They don't use the disk, the network or timers (which would not be the virtual ones)
var PURE_NPM_MODULES = ["iconv-lite", "jschardet", "marked", "mammoth", "generate-password", "nodehun"];
var REQUIRED_MODULES = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).dependencies;

var compiledFiles = {}; // path: {code, fun}. Shared by all backends in this process

function compile(filePath) {
	var code = fs.readFileSync(filePath, "utf8").replace(/^#!.*/, "");
	var cached = compiledFiles[filePath];
	if(!cached || cached.code != code) {
		var wrapper = "(function(exports, require, module, __filename, __dirname, process, console, global, Date, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate) {" + code + "\n})";
		cached = compiledFiles[filePath] = {code: code, fun: new vm.Script(wrapper, {filename: path.relative(ROOT, filePath)}).runInThisContext()};
	}
	return cached.fun;
}

module.exports = function createVirtualBackend(options) {
	/*
		options:
		files: {path: content}
		clock: from clock.js
	*/
	var clock = options.clock;
	var pendingIds = [];
	var pendingCommands = {};
	var outgoing = [];
	var crashed = false;
	var modules = {};

	var disk = createVirtualDisk({setTimeout: clock.timers.setTimeout, onError: crash, readable: [ROOT + "/"]});
	fs.mkdirSync(disk.realPath(HOME_DIR + ".webide/storage/"), {recursive: true});
	fs.mkdirSync(disk.realPath("/tmp/"), {recursive: true});
	disk.writeFile("/bin/bash", ""); // The server does not start without a shell
	Object.keys(options.files || {}).forEach(function write(filePath) { disk.writeFile(filePath, options.files[filePath]); });

	function crash(err) {
		// An error that nobody catches stops the process
		if(crashed) return;
		crashed = true;
		pendingIds.length = 0;
		outgoing.push({crash: String(err && err.stack || err)});
	}

	function guard(fun) {
		return function guarded() {
			if(crashed) return;
			try {
				return fun.apply(this, arguments);
			}
			catch(err) {
				crash(err);
			}
		};
	}

	var timers = {
		setTimeout: function setServerTimeout(fun, ms) { return clock.timers.setTimeout.apply(null, [guard(fun), ms].concat(Array.prototype.slice.call(arguments, 2))); },
		setInterval: function setServerInterval(fun, ms) { return clock.timers.setInterval.apply(null, [guard(fun), ms].concat(Array.prototype.slice.call(arguments, 2))); },
		setImmediate: function setServerImmediate(fun) { return clock.timers.setTimeout.apply(null, [guard(fun), 0].concat(Array.prototype.slice.call(arguments, 1))); }
	};

	class ServerDate extends Date {
		constructor() {
			if(arguments.length == 0) super(clock.now());
			else super(...arguments);
		}
		static now() { return clock.now(); }
	}

	// What the server sees as its process
	var serverProcess = new EventEmitter();
	serverProcess.argv = [process.execPath, path.join(ROOT, "server/user_worker.js"), "--loglevel=7", "--user=ltest1", "--uid=1000", "--gid=1000", "--home=" + HOME_DIR, "--virtualroot=false"];
	serverProcess.execPath = process.execPath;
	serverProcess.env = {HOME: HOME_DIR, USER: "ltest1", UID: "1000", GID: "1000", PATH: "/usr/bin:/bin"};
	serverProcess.platform = "linux";
	serverProcess.arch = process.arch;
	serverProcess.version = process.version;
	serverProcess.versions = process.versions;
	serverProcess.pid = 1;
	serverProcess.cwd = function cwd() { return path.join(ROOT, "server"); };
	serverProcess.umask = function umask() { return 2; };
	serverProcess.getuid = serverProcess.geteuid = serverProcess.getgid = serverProcess.getegid = function id() { return 1000; };
	serverProcess.memoryUsage = process.memoryUsage;
	serverProcess.hrtime = process.hrtime;
	serverProcess.nextTick = function nextTick(fun) { timers.setImmediate.apply(null, arguments); };
	serverProcess.stdout = serverProcess.stderr = {write: function write() {}};
	serverProcess.exit = function exit(code) { crash(new Error("process.exit(" + code + ") was called")); };
	serverProcess.send = function send(message) {
		if(crashed) return;
		message = JSON.parse(JSON.stringify(message));
		if(message.request) {
			// Things that only server.js can do, eg. open a port
			timers.setImmediate(function answer() {
				serverProcess.emit("message", {id: message.id, err: "Not possible with the virtual backend: " + JSON.stringify(message.request), parentResponse: {}});
			});
			return;
		}
		if(message.id !== undefined && pendingIds.indexOf(message.id) != -1) pendingIds.splice(pendingIds.indexOf(message.id), 1);
		outgoing.push(message);
	};

	var log = []; // What the server logs, for debugging
	function serverLog() {
		log.push(Array.prototype.slice.call(arguments).join(" "));
		if(log.length > 1000) log.shift();
	}
	var serverConsole = {log: serverLog, warn: serverLog, error: serverLog, info: serverLog, trace: serverLog, time: function time() {}, timeEnd: function timeEnd() {}};

	function notAvailable(what) {
		var err = new Error(what + " is not available with the virtual backend");
		err.code = "ENOENT";
		return err;
	}

	// Programs can't be started
	function failingProcess(name) {
		return function startProcess(command) {
			var callback = arguments[arguments.length - 1];
			var child = new EventEmitter();
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			child.stdin = {write: function write() {}, end: function end() {}, on: function on() {}};
			child.stdout.setEncoding = child.stderr.setEncoding = function setEncoding() {};
			child.kill = child.send = child.disconnect = child.unref = function nothing() {};
			timers.setTimeout(function failed() {
				var err = notAvailable("The program " + command);
				if(typeof callback == "function") callback(err, "", "");
				else {
					if(child.listenerCount("error")) child.emit("error", err);
					child.emit("exit", 127, null);
					child.emit("close", 127, null);
				}
			}, 1);
			return child;
		};
	}

	function failingRequest() {
		var request = new EventEmitter();
		request.write = request.end = request.setTimeout = request.abort = request.destroy = function nothing() {};
		timers.setTimeout(function failed() {
			var err = new Error("connect ECONNREFUSED (there is no network with the virtual backend)");
			err.code = "ECONNREFUSED";
			request.emit("error", err);
			request.emit("close");
		}, 1);
		return request;
	}

	var builtins = {
		fs: disk.fs,
		child_process: {exec: failingProcess(), execFile: failingProcess(), spawn: failingProcess(), fork: failingProcess()},
		http: {get: failingRequest, request: failingRequest},
		https: {get: failingRequest, request: failingRequest},
		net: {connect: failingRequest, createConnection: failingRequest},
		// npm modules that are needed to start
		rimraf: function rimraf(filePath, rimrafOptions, callback) {
			if(typeof rimrafOptions == "function") callback = rimrafOptions;
			disk.fs.rm(filePath, {recursive: true, force: true}, callback);
		},
		ncp: {ncp: function ncp(from, to, ncpOptions, callback) {
			if(typeof ncpOptions == "function") callback = ncpOptions;
			timers.setTimeout(function copy() {
				try { fs.cpSync(disk.realPath(from), disk.realPath(to), {recursive: true}); }
				catch(err) { return callback(err); }
				callback(null);
			}, 1);
		}},
		which: function which(name, whichOptions, callback) {
			if(typeof whichOptions == "function") callback = whichOptions;
			timers.setTimeout(function notFound() { callback(notAvailable("The program " + name)); }, 1);
		}
	};
	Object.keys(options.modules || {}).forEach(function addModule(name) { builtins[name] = options.modules[name]; });

	function notInstalled(name) {
		// The server needs them to start, but not for most commands
		return new Proxy(function npmModule() { throw notAvailable("The npm module " + name); }, {
			get: function get(target, property) {
				if(property in target || typeof property == "symbol") return target[property];
				throw notAvailable("The npm module " + name);
			}
		});
	}

	function requireFrom(folder) {
		return function serverRequire(name) {
			name = name.replace(/^node:/, "");
			if(builtins.hasOwnProperty(name)) return builtins[name];
			if(NODE_MODULES.indexOf(name) != -1) return require(name);
			if(!/^\.\.?\//.test(name) && !path.isAbsolute(name)) {
				if(PURE_NPM_MODULES.indexOf(name) != -1 && fs.existsSync(path.join(ROOT, "node_modules", name))) return require(name);
				if(REQUIRED_MODULES.hasOwnProperty(name)) return notInstalled(name);
				var err = new Error("Cannot find module '" + name + "'"); // The server starts without the optional ones
				err.code = "MODULE_NOT_FOUND";
				throw err;
			}
			return load(path.resolve(folder, name));
		};
	}

	function load(filePath) {
		if(!/\.(js|json)$/.test(filePath)) filePath += ".js";
		if(modules[filePath]) return modules[filePath].exports;
		var module = modules[filePath] = {exports: {}, filename: filePath, id: filePath};
		if(/\.json$/.test(filePath)) module.exports = JSON.parse(fs.readFileSync(filePath, "utf8"));
		else {
			var folder = path.dirname(filePath);
			compile(filePath).call(module.exports, module.exports, requireFrom(folder), module, filePath, folder, serverProcess, serverConsole, serverGlobal, ServerDate,
				timers.setTimeout, clock.timers.clearTimeout, timers.setInterval, clock.timers.clearInterval, timers.setImmediate);
		}
		return module.exports;
	}
	var serverGlobal = {};

	guard(load)(path.join(ROOT, "server/user_worker.js"));
	guard(function identify() {
		serverProcess.emit("message", {identify: {id: 1000, name: "ltest1", homeDir: HOME_DIR, ip: "127.0.0.1", version: 0, cloud: false}});
	})();

	return {
		isVirtual: true,
		disk: disk,
		log: log,
		realPath: disk.realPath,
		writeFile: disk.writeFile,
		readFile: disk.readFile,
		request: function request(id, command, json) {
			if(crashed) return;
			pendingIds.push(id);
			pendingCommands[id] = command;
			// Another process gets it a little later, and a copy of it
			json = JSON.parse(JSON.stringify(json));
			timers.setImmediate(function receive() { serverProcess.emit("message", {commands: {command: command, json: json, id: id}}); });
		},
		pending: function pending() {
			return pendingIds.map(function name(id) { return pendingCommands[id]; });
		},
		forgetPending: function forgetPending() { pendingIds.length = 0; },
		messages: function messages() { return outgoing.splice(0); }
	};
};
