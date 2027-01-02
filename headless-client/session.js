/*

	One or more editors, logged in as the same user on the same server. Everything is in this process: the editors
	(editorVm.js), the server (virtualMachine.js), the network between them (network.js) and the clock (clock.js).

	var session = createSession({});
	session.machine.disk.writeFile("/home/ltest1/a.txt", "hi\n");
	session.addClient("ada", function(err, ada) {
		ada.user.open("/home/ltest1/a.txt", function opened() {
			ada.user.type("hello", function typed() {
				session.settle(function settled() { console.log(ada.screen()); });
			});
		});
	});

	Nothing happens by itself: time has to pass for timers, messages and the disk. That is what settle() and passTime() do.
	Between each timer, Node gets to run its own queue (process.nextTick, promises, streams), so they are asynchronous.

*/

var path = require("path");
var fs = require("fs");
var vm = require("vm");

var createEditor = require("./editorVm.js");
var createClock = require("./clock.js");
var createNetwork = require("./network.js");
var createVirtualMachine = require("./virtualMachine.js");
var createUser = require("./user.js");
var screen = require("./screen.js");

var ROOT = path.join(__dirname, "..");
var CLIENT_DIR = path.join(ROOT, "client");
var MAX_SETTLE_TIME = 3000; // ms on the clock. If a command has not been answered by then, it's probably forgotten

var current = null; // Errors that nobody catches belong to the session that is running

process.on("uncaughtException", handleUncaught);
process.on("unhandledRejection", handleUncaught);
function handleUncaught(err) {
	// (An error in the code of the headless client must not look like one in the editor)
	if(!current || !/\b(client|server|shared)\/[\w\/.-]+\.m?js:\d+/.test(String(err && err.stack).split("headless-client/").join(""))) {
		fs.writeSync(2, "Uncaught: " + (err && err.stack || err) + "\n");
		process.exit(1);
	}
	current.report(err);
}

module.exports = function createSession(options) {
	/*
		options:
		isReal: real disk, processes and time, see virtualMachine.js
		query: added to the query string of the editors, eg. "disable=js_parser"
		verbose: print what the editors log
		onBusy: function() called now and then while time passes
	*/
	options = options || {};
	process.chdir(ROOT); // The editor is loaded with paths relative to the root

	var clients = [];
	var clock = createClock();
	var random = createRandom(1);
	var network = createNetwork(clock);
	var machine = createVirtualMachine({clock: clock, network: network, random: random, isReal: options.isReal, onCrash: function onCrash(name, err) {
		addError("server", name + " crashed: " + (err && err.message || err), err && err.stack);
	}});

	var session = {
		machine: machine,
		network: network,
		clock: clock,
		errors: [], // {client, message, stack}. client is "server" for errors in the server
		clients: clients,
		addClient: addClient,
		reloadClient: reloadClient,
		passTime: passTime,
		settle: settle,
		report: report,
		close: function close() {
			clients.forEach(function each(client) { client.isClosed = true; });
			machine.stop();
			if(current === session) current = null;
		}
	};
	current = session;
	run(machine.start);
	return session;

	// ### Errors

	function addError(clientName, message, stack) {
		session.errors.push({client: clientName, message: String(message), stack: String(stack || "")});
	}

	function report(err, clientName) {
		if(machine.handleError(err)) return;
		addError(clientName || null, err && err.message || err, err && err.stack);
	}

	function run(fun, clientName) {
		try {
			return fun();
		}
		catch(err) {
			report(err, clientName);
		}
	}

	// ### Time

	var timeIsPassing = false;
	function passTime(ms, callback) {
		// Only one thing at a time can decide how time passes
		if(timeIsPassing) throw new Error("passTime: time is already passing. Wait for the callback");
		timeIsPassing = true;
		moveClock(ms, function timeHasPassed(err) {
			timeIsPassing = false;
			callback(err);
		});
	}

	function moveClock(ms, callback) {
		if(options.isReal) return passRealTime(ms, callback);
		var until = clock.now() + ms;
		var count = 0;
		(function next() {
			// setImmediate comes after everything in the queue of Node
			setImmediate(function runTimer() {
				if(++count % 50 == 0 && options.onBusy) options.onBusy();
				if(count > 200000) return callback(new Error("More than 200000 timers ran in " + ms + " ms. Is there a setTimeout loop?"));
				var more = true; // Also when it threw an error
				run(function runNext() { more = clock.runNextTimer(until); });
				if(more) next();
				else callback(null);
			});
		})();
	}

	function passRealTime(ms, callback) {
		var started = Date.now();
		var virtualStart = clock.now();
		(function next() {
			var passed = Math.min(Date.now() - started, ms);
			var more = true;
			for (var i=0; i<1000 && more; i++) run(function runNext() { more = false; more = clock.runNextTimer(virtualStart + passed); });
			if(options.onBusy) options.onBusy();
			if(passed >= ms) callback(null);
			else setTimeout(next, 5);
		})();
	}

	function settle(callback) {
		// Until all messages have arrived, all commands have been answered, and the editors have rendered
		var waited = 0;
		passTime(100, function check(err) {
			if(err) return callback(err);
			if(network.isHeld || !network.isBusy() && !machine.isBusy()) return passTime(20, callback);
			if(waited >= MAX_SETTLE_TIME) {
				var unanswered = network.giveUpWaiting();
				if(unanswered.length) addError("server", "The server has not answered after " + MAX_SETTLE_TIME + " ms: " + unanswered.join(", "));
				return passTime(20, callback);
			}
			waited += 20;
			passTime(20, check);
		});
	}

	// ### Editors

	function addClient(name, callback, localStorage) {
		// Like opening the editor in another browser
		if(clients.some(function hasName(c) { return c.name == name; })) return callback(new Error("There is already a client named " + name));
		var client = {name: name, isClosed: false, windows: [], clipboard: "", editor: null, context: null, view: null, user: null};

		function guard(fun) {
			// Errors in the editor don't stop it, and nothing happens after the page is gone
			if(typeof fun != "function") return fun;
			return function guarded() {
				if(client.isClosed) return;
				var self = this;
				var args = arguments;
				return run(function call() { return fun.apply(self, args); }, name);
			};
		}

		function logger(level) {
			return function log(message) {
				if(options.verbose) fs.writeSync(1, name + " " + level + ": " + (message && message.stack || message) + "\n");
			};
		}

		var editor = createEditor({
			queryString: "user=ltest1&pw=123" + (options.query ? "&" + options.query : ""),
			deviceAlias: name,
			localStorage: localStorage,
			skipModules: true,
			console: {log: logger("log"), warn: logger("warn"), error: logger("error"), time: function time() {}, timeEnd: function timeEnd() {}},
			timers: {
				setTimeout: function setEditorTimeout(fun, ms) { return clock.setTimeout(guard(fun), ms); },
				setInterval: function setEditorInterval(fun, ms) { return clock.setInterval(guard(fun), ms); },
				clearTimeout: clock.clearTimeout,
				clearInterval: clock.clearInterval
			},
			prepare: function prepareContext(context) {
				context.SockJS = context.window.SockJS = network.createSockJs(name, guard);
				context.Date = clock.makeDate(vm.runInContext("Date", context));
				vm.runInContext("Math", context).random = random;
				context.window.performance.now = clock.now;
				context.performance = context.window.performance;
				context.XMLHttpRequest = context.window.XMLHttpRequest = createFileRequest(clock, guard);
				context.fetch = function fetch() { return Promise.reject(new Error("fetch is not available in the headless client")); };
				context.window.open = context.open = function openWindow(url) {
					client.windows.push(String(url || ""));
					return null; // Like a popup blocker
				};
			}
		});
		client.editor = editor;
		client.context = editor.context;
		client.screen = function printScreen(screenOptions) {
			var dialogs = screen.dialogsScreen(client.context);
			return screen.textScreen(client.context, client.view, screenOptions) + (dialogs ? "\n" + dialogs : "");
		};

		clients.push(client);
		run(editor.start, name);

		var waited = 0;
		(function waitForLogin() {
			passTime(50, function checkLogin(err) {
				if(err) return callback(err);
				var EDITOR = editor.context.EDITOR;
				if(editor.isLoaded() && EDITOR.user && EDITOR.storage.ready()) return loggedIn(EDITOR);
				waited += 50;
				if(waited > 60000) return callback(new Error("The editor " + name + " did not get ready: " + editor.loadState() + " user=" + !!EDITOR.user + " errors=" + JSON.stringify(session.errors.slice(0, 3))));
				waitForLogin();
			});
		})();

		function loggedIn(EDITOR) {
			// Like in a browser after a while: the "beforeload" classes are gone
			Object.keys(editor.globalElements).forEach(function removeClass(id) { editor.globalElements[id].classList.remove("beforeload"); });
			EDITOR.changeWorkingDir(machine.home);
			EDITOR.input = true;
			client.view = screen.setup(editor.context);
			client.user = createUser(client, {passTime: passTime, clock: clock, run: run});
			// The first seconds are special, eg. files are reopened
			passTime(3000, function started(err) { callback(err, client); });
		}
	}

	function reloadClient(client, callback) {
		// F5: a new editor. What is saved in the browser and on the server is kept
		["beforeunload", "unload"].forEach(function leavePage(type) {
			(client.editor.globalEvents[type] || []).slice().forEach(function call(fun) { run(function callListener() { fun({type: type}); }, client.name); });
		});
		settle(function saved(err) {
			if(err) return callback(err);
			client.isClosed = true;
			network.disconnect(client.name);
			clients.splice(clients.indexOf(client), 1);
			addClient(client.name, callback, client.context.localStorage.items);
		});
	}
};

function createRandom(seed) {
	// Math.random that gives the same numbers each time (mulberry32)
	return function random() {
		seed = (seed + 0x6D2B79F5) >>> 0;
		var t = Math.imul(seed ^ (seed >>> 15), seed | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function createFileRequest(clock, guard) {
	// XMLHttpRequest for the files in client/
	return function XMLHttpRequest() {
		var xhr = this;
		var url = "";
		xhr.readyState = 0;
		xhr.status = 0;
		xhr.responseText = "";
		xhr.open = function open(method, u) { url = String(u).replace(/^https?:\/\/[^\/]+/, "").replace(/^\/?(webide\/)?/, "").split("?")[0]; };
		xhr.getResponseHeader = function getResponseHeader() { return null; };
		xhr.getAllResponseHeaders = function getAllResponseHeaders() { return ""; };
		xhr.setRequestHeader = xhr.abort = function nothing() {};
		xhr.send = function send() {
			clock.setTimeout(guard(function respond() {
				var filePath = path.join(CLIENT_DIR, path.normalize("/" + url));
				var exists = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
				xhr.status = exists ? 200 : 404;
				xhr.responseText = exists ? fs.readFileSync(filePath, "utf8") : "";
				xhr.readyState = 4;
				if(xhr.onreadystatechange) xhr.onreadystatechange();
				if(xhr.onload) xhr.onload();
			}), 5);
		};
	};
}
