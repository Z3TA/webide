/*

	Runs server/server.js, and the server/user_worker.js that it starts, inside this process. It's the code that runs in
	production, with other things to run on:

	- disk: a temporary folder (virtualDisk.js)
	- clock: timers and Date are those of the session (clock.js). Math.random gives the same numbers each time
	- network: only the editors of the session can connect (network.js). There is nothing else to connect to
	- child processes: only user_worker.js can be started. Other programs are "not found"
	- npm modules: not needed. Those that only calculate something are used if they are installed (like in the test container)

	With {isReal: true} the disk, the child processes and the npm modules are the real ones, for things that need other
	programs (hg, git, a terminal). server.js itself still runs in this process. The home directory is a temporary folder.

*/

var fs = require("fs");
var os = require("os");
var path = require("path");
var vm = require("vm");
var EventEmitter = require("events");
var createVirtualDisk = require("./virtualDisk.js");

var ROOT = path.join(__dirname, "..") + path.sep;
var SERVER_ARGUMENTS = ["--username=ltest1", "--password=123", "--port=8099", "--ip=127.0.0.1", "--nossl", "-nonetns", "-noiptables", "-nobroadcast", "--no-remote", "--loglevel=7"];

// They don't touch the disk, the network or the clock
var HARMLESS_MODULES = ["assert", "buffer", "crypto", "events", "os", "path", "querystring", "readline", "repl", "stream", "string_decoder", "tty", "url", "util", "vm", "zlib"];
var HARMLESS_NPM_MODULES = ["generate-password", "iconv-lite", "jschardet", "mammoth", "marked", "nodehun"];
var NEEDED_NPM_MODULES = JSON.parse(fs.readFileSync(ROOT + "package.json", "utf8")).dependencies; // The server does not start without them

var EXITED = {name: "Exited", message: "The process called process.exit()"}; // Thrown to stop what is running

var compiledFiles = {}; // path: {code, fun}. Shared by all sessions in this process
function compile(filePath) {
	var code = fs.readFileSync(filePath, "utf8").replace(/^#!.*/, "");
	var compiled = compiledFiles[filePath];
	if(!compiled || compiled.code != code) {
		var wrapper = "(function(exports, require, module, __filename, __dirname, process, console, global, Date, Math, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate) {" + code + "\n})";
		compiled = compiledFiles[filePath] = {code: code, fun: new vm.Script(wrapper, {filename: path.relative(ROOT, filePath)}).runInThisContext()};
	}
	return compiled.fun;
}

module.exports = function createVirtualMachine(options) {
	/*
		options:
		clock, network: see clock.js and network.js
		random: used as Math.random
		isReal: see above
		onCrash: function(name, err) a process stopped because of an error
	*/
	var clock = options.clock;
	var isReal = options.isReal;
	var processes = [];
	var serverLog = [];
	var machine = {home: "/home/ltest1/", disk: null, log: serverLog, start: start, handleError: handleError, isBusy: isBusy, stop: stop};

	if(isReal) {
		var realFolder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "headless-disk-" + process.pid + "-"));
		machine.home = realFolder + "/home/ltest1/";
		machine.disk = createRealDisk(realFolder);
	}
	else {
		machine.disk = createVirtualDisk({clock: clock, guard: function guardDisk(fun) { return fun; }, sourceFolder: ROOT});
		machine.disk.writeFile("/bin/bash", ""); // The server does not start without a shell
		machine.disk.writeFile("/tmp/.keep", "");
		machine.disk.setError(ROOT + "version.json", "ENOENT"); // Or the server checks if any of all our source files have been changed
	}
	machine.disk.writeFile(machine.home + ".webide/storage/.keep", "");

	return machine;

	function start() {
		startProcess("server/server.js", SERVER_ARGUMENTS, {HOME: machine.home.slice(0, -1), USER: "ltest1", PATH: isReal ? process.env.PATH : "/usr/bin:/bin"}, null);
	}

	function stop() {
		processes.slice().forEach(function each(p) { p.kill(); });
		machine.disk.remove();
	}

	function isBusy() {
		return !isReal && machine.disk.isBusy();
	}

	function handleError(err) {
		// Returns true if it's an error in one of our processes, which then stops like in Node
		if(err === EXITED) return true;
		var lines = String(err && err.stack || "").split("\n");
		for (var i=0; i<lines.length; i++) {
			var match = lines[i].match(/\b((?:server|shared)\/[\w\/.-]+\.js):\d+/);
			if(!match) continue;
			// shared/ is used by all of them, the last one that was started is the most likely
			for (var j=processes.length-1; j>=0; j--) {
				if(!processes[j].hasLoaded(match[1])) continue;
				processes[j].crash(err);
				return true;
			}
		}
		return false;
	}

	function startProcess(script, args, env, child) {
		// child: what the parent process sees, like the object from child_process.spawn
		var isRunning = true;
		var modules = {};
		var self = new EventEmitter(); // What the script sees as process
		self.setMaxListeners(100);
		var entry = {
			hasLoaded: function hasLoaded(file) { return modules.hasOwnProperty(path.join(ROOT, file)); },
			crash: function crash(err) {
				options.onCrash(script, err);
				exit(1);
			},
			kill: function kill() { exit(null, "SIGKILL"); }
		};
		processes.push(entry);

		Object.assign(self, {
			argv: [process.execPath, ROOT + script].concat(args), execPath: process.execPath, env: env, pid: 1000 + processes.length, exitCode: undefined,
			platform: isReal ? process.platform : "linux", arch: process.arch, version: process.version, versions: process.versions,
			stdout: {write: write}, stderr: {write: write}, stdin: {on: function on() {}, resume: function resume() {}},
			cwd: function cwd() { return ROOT + "server"; },
			chdir: function chdir() {},
			umask: function umask() { return 2; },
			memoryUsage: process.memoryUsage, hrtime: process.hrtime, uptime: process.uptime,
			nextTick: function nextTick(fun) { timers.setTimeout.apply(null, [fun, 0].concat(Array.prototype.slice.call(arguments, 1))); },
			exit: function exitNow(code) {
				exit(code || 0);
				throw EXITED;
			}
		});
		// The ids of the user that runs this, but never root
		["getuid", "geteuid", "getgid", "getegid"].forEach(function each(name) { self[name] = function getId() { return isReal ? process[name]() : 1000; }; });

		if(child) {
			self.send = function sendToParent(message) { pass(message, child, function isOpen() { return child.connected; }); };
			child.send = function sendToChild(message) { pass(message, self, function isOpen() { return isRunning; }); };
			child.kill = function kill(signal) { exit(null, signal || "SIGTERM"); };
		}

		function pass(message, target, isOpen) {
			// Processes send copies of messages to each other, and they arrive later
			var json = JSON.stringify(message);
			clock.setTimeout(function arrive() { if(isOpen()) target.emit("message", JSON.parse(json)); }, 1);
		}

		function exit(code, signal) {
			if(!isRunning) return;
			isRunning = false;
			processes.splice(processes.indexOf(entry), 1);
			if(!child) return;
			clock.setTimeout(function tellParent() {
				child.connected = false;
				child.exitCode = code;
				child.emit("disconnect");
				child.emit("exit", code, signal || null);
				child.emit("close", code, signal || null);
			}, 1);
		}

		function write(text) {
			serverLog.push(String(text));
			if(serverLog.length > 3000) serverLog.shift();
			return true;
		}

		function ifRunning(fun) {
			return function callback() { if(isRunning) return fun.apply(this, arguments); };
		}

		function timer(name) {
			return function setTimer(fun, ms) {
				var id = clock[name].apply(null, [ifRunning(fun), ms].concat(Array.prototype.slice.call(arguments, 2)));
				return {id: id, ref: function ref() { return this; }, unref: function unref() { return this; }, hasRef: function hasRef() { return true; }};
			};
		}
		var timers = {setTimeout: timer("setTimeout"), setInterval: timer("setInterval")};
		timers.setImmediate = function setImmediate(fun) { return timers.setTimeout.apply(null, [fun, 0].concat(Array.prototype.slice.call(arguments, 1))); };

		function log() { write(Array.prototype.slice.call(arguments).join(" ")); }
		function nothing() {}
		var ownConsole = {log: log, warn: log, error: log, info: log, trace: log, time: nothing, timeEnd: nothing};
		var ownGlobal = {};
		var OwnDate = clock.makeDate(Date);
		var ownMath = Object.create(Math, {random: {value: options.random}});

		function load(filePath) {
			if(!/\.(js|json)$/.test(filePath)) filePath += ".js";
			if(modules[filePath]) return modules[filePath].exports;
			var module = modules[filePath] = {exports: {}, filename: filePath, id: filePath};
			if(/\.json$/.test(filePath)) module.exports = JSON.parse(fs.readFileSync(filePath, "utf8"));
			else {
				var folder = path.dirname(filePath);
				compile(filePath).call(module.exports, module.exports, requireFrom(folder), module, filePath, folder, self, ownConsole, ownGlobal, OwnDate, ownMath,
					timers.setTimeout, clock.clearTimeout, timers.setInterval, clock.clearInterval, timers.setImmediate);
			}
			return module.exports;
		}

		function requireFrom(folder) {
			return function requireInMachine(name) {
				name = name.replace(/^node:/, "");
				if(/^\.\.?\//.test(name) || path.isAbsolute(name)) return load(path.resolve(folder, name));
				if(builtins.hasOwnProperty(name)) return builtins[name];
				if(HARMLESS_MODULES.indexOf(name) != -1) return require(name);
				if((isReal || HARMLESS_NPM_MODULES.indexOf(name) != -1) && fs.existsSync(ROOT + "node_modules/" + name)) return require(name);
				if(isReal && require("module").builtinModules.indexOf(name) != -1) return require(name);
				if(NEEDED_NPM_MODULES.hasOwnProperty(name)) return notInstalled(name);
				var err = new Error("Cannot find module '" + name + "'");
				err.code = "MODULE_NOT_FOUND";
				throw err;
			};
		}

		var builtins = createBuiltins(timers);
		load(ROOT + script);
	}

	function spawnReal(command, args, spawnOptions) {
		// Keeps what the user worker prints away from our output, and makes sure that it stops with us
		if(!/server\/user_worker\.js$/.test(args && args[0])) return require("child_process").spawn(command, args, spawnOptions);
		var child = require("child_process").spawn(command, args, Object.assign({}, spawnOptions, {stdio: ["ignore", "pipe", "pipe", "ipc"]}));
		var errors = "";
		var entry = {
			hasLoaded: function hasLoaded() { return false; },
			kill: function kill() {
				entry.isKilled = true;
				child.kill("SIGKILL");
			}
		};
		processes.push(entry);
		child.stdout.on("data", function log(data) { serverLog.push(String(data)); });
		child.stderr.on("data", function keep(data) { errors = (errors + data).slice(-5000); });
		child.on("close", function stopped(code) {
			if(processes.indexOf(entry) != -1) processes.splice(processes.indexOf(entry), 1);
			if(entry.isKilled || code === 0) return;
			// Like "Error: Crash boom bang!\n    at ..." after the source code
			var message = errors.match(/^(?:\w*Error|Uncaught): .*$/m);
			options.onCrash("server/user_worker.js", {message: message ? message[0].replace(/^\w+: /, "") : "code " + code, stack: errors});
		});
		return child;
	}

	function createBuiltins(timers) {
		// The modules that are not the real ones
		var builtins = {
			sockjs: {createServer: function createServer() {
				return {
					on: function on(name, fun) { if(name == "connection") options.network.setServer(fun); },
					installHandlers: function installHandlers() {}
				};
			}},
			http: {createServer: inertServer, get: refuseConnection, request: refuseConnection},
			https: {createServer: inertServer, get: refuseConnection, request: refuseConnection},
			net: {createServer: inertServer, connect: refuseConnection, createConnection: refuseConnection, Socket: refuseConnection},
			tls: {createServer: inertServer, connect: refuseConnection},
			dgram: {createSocket: inertServer},
			dns: {
				lookup: function lookup(name) { fail(arguments, "ENOTFOUND", "getaddrinfo ENOTFOUND " + name); },
				reverse: function reverse(ip) { fail(arguments, "ENOTFOUND", "getHostByAddr ENOTFOUND " + ip); }
			}
		};
		if(isReal) {
			builtins.child_process = Object.assign({}, require("child_process"), {spawn: spawnReal});
			return builtins;
		}

		builtins.fs = machine.disk.fs;
		builtins.child_process = {
			spawn: function spawn(command, args, spawnOptions) {
				var isUserWorker = Array.isArray(args) && /server\/user_worker\.js$/.test(args[0]);
				if(!isUserWorker) return programNotFound(command);
				var child = createChild();
				clock.setTimeout(function startUserWorker() {
					startProcess("server/user_worker.js", args.slice(1), Object.assign({}, spawnOptions.env), child);
				}, 1);
				// Messages that are sent before it has started are not lost
				var early = [];
				child.send = function sendLater(message) { early.push(message); clock.setTimeout(function sendAgain() { child.send(early.shift()); }, 2); };
				return child;
			},
			exec: programNotFound, execFile: programNotFound, fork: programNotFound
		};
		builtins.rimraf = function rimraf(filePath, rimrafOptions, callback) {
			machine.disk.fs.rm(filePath, {recursive: true, force: true}, callback || rimrafOptions);
		};
		builtins.ncp = {ncp: function ncp(from, to, ncpOptions, callback) { machine.disk.fs.cp(from, to, {recursive: true}, callback || ncpOptions); }};
		builtins.which = function which(name) { fail(arguments, "ENOENT", "not found: " + name); };
		return builtins;

		function createChild() {
			var child = new EventEmitter();
			child.stdout = new EventEmitter();
			child.stderr = new EventEmitter();
			child.stdout.setEncoding = child.stderr.setEncoding = function setEncoding() {};
			child.stdin = {write: function write() {}, end: function end() {}, on: function on() {}};
			child.connected = true;
			child.exitCode = null;
			child.pid = 2000;
			child.unref = child.disconnect = child.kill = function nothing() {};
			return child;
		}

		function programNotFound(command) {
			var child = createChild();
			var callback = arguments[arguments.length-1];
			timers.setTimeout(function notFound() {
				var err = createError("ENOENT", "spawn " + command + " ENOENT (other programs need \"machine real\")");
				if(typeof callback == "function") return callback(err, "", "");
				if(child.listenerCount("error")) child.emit("error", err);
				child.emit("close", 127, null);
			}, 1);
			return child;
		}

		function fail(args, code, message) {
			timers.setTimeout(function callLater() { args[args.length-1](createError(code, message)); }, 1);
		}

		function inertServer() {
			// Nobody connects to it
			var server = new EventEmitter();
			var port = 0;
			server.listen = function listen(wantedPort) {
				port = Number(wantedPort) || 0;
				var callback = arguments[arguments.length-1];
				timers.setTimeout(function listening() { if(typeof callback == "function") callback(); server.emit("listening"); }, 1);
				return server;
			};
			server.address = function address() { return {address: "127.0.0.1", port: port}; };
			server.close = server.bind = server.unref = server.setBroadcast = server.send = function nothing() {};
			return server;
		}

		function refuseConnection() {
			var request = new EventEmitter();
			request.write = request.end = request.setTimeout = request.abort = request.destroy = request.setEncoding = request.connect = function nothing() {};
			timers.setTimeout(function refused() {
				if(request.listenerCount("error")) request.emit("error", createError("ECONNREFUSED", "connect ECONNREFUSED (there is no network)"));
				request.emit("close");
			}, 1);
			return request;
		}
	}
};

function createError(code, message) {
	var err = new Error(message);
	err.code = code;
	return err;
}

function notInstalled(name) {
	return new Proxy(function npmModule() { throw createError("MODULE_NOT_FOUND", "The npm module " + name + " is not installed"); }, {
		get: function get(target, property) {
			if(property in target || typeof property == "symbol") return target[property];
			throw createError("MODULE_NOT_FOUND", "The npm module " + name + " is not installed");
		}
	});
}

function createRealDisk(folder) {
	function notPossible() { throw new Error("A slow or broken disk is not possible with \"machine real\""); }
	return {
		setDelay: notPossible,
		setError: notPossible,
		writeFile: function writeFile(filePath, content) {
			fs.mkdirSync(path.dirname(filePath), {recursive: true});
			fs.writeFileSync(filePath, content);
		},
		readFile: function readFile(filePath) { return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null; },
		remove: function remove() {
			// Programs that are stopping (eg. the shell in a terminal) might still write files
			var script = "for i in 1 2 3 4 5 6 7 8 9 10; do chmod -R u+rwX \"$0\"; rm -rf \"$0\" && exit; sleep 0.1; done";
			require("child_process").spawnSync("sh", ["-c", script, folder], {stdio: "ignore"});
		}
	};
}
