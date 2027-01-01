/*
	Drives Opera Mobile Emulator (Presto 12.1) through Opera's remote debug protocol (Scope, STP/1),
	so the editor can be tested in an old browser.

	Usage: node dev-scripts/opera-mobile-drive.js <url> < commands.txt

	Commands, one per line, run in order:
		wait <seconds>
		waitfor <seconds> <expression>    polls until the expression is truthy, gives up after <seconds>
		eval <javascript expression>      prints the result as JSON
		screenshot <file.png>             captures the visible part of the page
		click <x> <y>                     page viewport coordinates
		type <text>
		key <name>                        eg. enter, escape, tab, backspace, down
		goto <url>

	Console messages can not be read (Opera sends no console events). Script errors show up in the editor's error dialog, see screenshot.

	Opera's settings are kept in PROFILE_DIRECTORY. The editor opens windows (previews) without a click,
	to allow that, add this line under [User Prefs] in opera.ini there, while Opera is not running:
		Ignore Unrequested Popups=0

	Protocol documentation: https://operasoftware.github.io/scope-interface/
*/

var net = require("net");
var fs = require("fs");
var spawn = require("child_process").spawn;
var readline = require("readline");

var OPERA_BINARY = "/Applications/Opera Mobile Emulator.app/Contents/Resources/Opera Mobile.app/Contents/MacOS/Opera Mobile";
var PROFILE_DIRECTORY = process.env.HOME + "/Library/Application Support/Opera Mobile claude-test";
var DEBUG_PORT = 7001;
var REPLY_TIMEOUT = 120000; // Opera does not answer while a script is busy, eg. during slow tests
var WINDOW_SIZE = "480x800";

// Command numbers from the protocol documentation
var SCOPE_CONNECT = 3, SCOPE_ENABLE = 5;
var ECMASCRIPT_LIST_RUNTIMES = 1, ECMASCRIPT_EVAL = 2;
var EXEC_EXEC = 1, EXEC_SCREEN_WATCHER = 3, EXEC_MOUSE = 5;

var STP_RESPONSE = 2, STP_ERROR = 4;
var FORMAT_JSON = 1;

var operaSocket = null;
var operaProcess = null;
var received = Buffer.alloc(0);
var handshakeState = "services"; // services -> stp1 -> ready
var waitingForReply = {};
var nextTag = 1;

var startUrl = process.argv[2];
if(!startUrl) {
	console.error("Usage: node dev-scripts/opera-mobile-drive.js <url> < commands.txt");
	process.exit(1);
}

var commandLines = [];
var input = readline.createInterface({input: process.stdin});
input.on("line", function collectCommand(line) {
	if(line.trim()) commandLines.push(line.trim());
});
input.on("close", startOpera);

function startOpera() {
	var server = net.createServer(onOperaConnected);
	server.on("error", function onListenError(err) {
		fail("Unable to listen on port " + DEBUG_PORT + ": " + err.message);
	});
	server.listen(DEBUG_PORT, "127.0.0.1", function launchOpera() {
		operaProcess = spawn(OPERA_BINARY, ["-profile-name", "claude-test", "-pd", PROFILE_DIRECTORY, "-autotestmode", "-debugproxy", "127.0.0.1:" + DEBUG_PORT, "-windowsize", WINDOW_SIZE, startUrl], {stdio: "ignore"});
		operaProcess.on("exit", function onOperaExit() {
			fail("Opera Mobile exited");
		});
	});
	setTimeout(function checkConnected() {
		if(handshakeState != "ready") fail("Opera Mobile did not connect to the debug port");
	}, REPLY_TIMEOUT).unref();
}

function stop(exitCode) {
	if(operaProcess) {
		operaProcess.removeAllListeners("exit");
		operaProcess.kill();
	}
	process.exit(exitCode);
}

function fail(message) {
	console.error(message);
	stop(1);
}

function onOperaConnected(socket) {
	operaSocket = socket;
	socket.on("data", function onData(data) {
		received = Buffer.concat([received, data]);
		readReceived();
	});
}

function readReceived() {
	if(handshakeState == "services") {
		// The service list is sent as STP/0: UTF-16BE "<length> *services a,b,c"
		var text = Buffer.from(received.slice(0, received.length - received.length % 2)).swap16().toString("utf16le");
		var match = text.match(/^(\d+) /);
		if(!match || text.length < match[0].length + Number(match[1])) return;
		received = Buffer.alloc(0);
		handshakeState = "stp1";
		var enable = "*enable stp-1";
		operaSocket.write(Buffer.from(enable.length + " " + enable, "utf16le").swap16());
	}
	else if(handshakeState == "stp1") {
		var reply = "STP/1\n";
		if(received.length < reply.length) return;
		received = received.slice(reply.length);
		handshakeState = "ready";
		enableServices();
	}
	else {
		while(readMessage()) {}
	}
}

function encodeVarint(number) {
	var bytes = [];
	while(number > 127) {
		bytes.push((number & 127) | 128);
		number = number >>> 7;
	}
	bytes.push(number);
	return Buffer.from(bytes);
}

// Returns null if the buffer ends in the middle of the number
function decodeVarint(buffer, position) {
	var value = 0, multiplier = 1;
	while(position < buffer.length) {
		var byte = buffer[position++];
		value += (byte & 127) * multiplier;
		if(byte < 128) return {value: value, position: position};
		multiplier *= 128;
	}
	return null;
}

function encodeNumberField(field, number) {
	return Buffer.concat([encodeVarint(field << 3), encodeVarint(number)]);
}

function encodeBytesField(field, bytes) {
	return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(bytes.length), bytes]);
}

function sendCommand(service, commandId, args, callback) {
	var tag = nextTag++;
	var message = Buffer.concat([
		encodeVarint(1), // message type: command
		encodeBytesField(1, Buffer.from(service)),
		encodeNumberField(2, commandId),
		encodeNumberField(3, FORMAT_JSON),
		encodeNumberField(5, tag),
		encodeBytesField(8, Buffer.from(JSON.stringify(args)))
	]);
	var timeout = setTimeout(function onNoReply() {
		fail("No reply from Opera for " + service + " command " + commandId);
	}, REPLY_TIMEOUT);
	waitingForReply[tag] = function onReply(err, payload) {
		clearTimeout(timeout);
		callback(err, payload);
	};
	operaSocket.write(Buffer.concat([Buffer.from("STP\x01"), encodeVarint(message.length), message]));
}

function readMessage() {
	if(received.length < 5) return false;
	var size = decodeVarint(received, 4);
	if(!size || received.length < size.position + size.value) return false;
	var message = received.slice(size.position, size.position + size.value);
	received = received.slice(size.position + size.value);

	var type = decodeVarint(message, 0);
	var position = type.position;
	var fields = {};
	while(position < message.length) {
		var key = decodeVarint(message, position);
		var value = decodeVarint(message, key.position);
		var field = Math.floor(key.value / 8);
		if(key.value % 8 == 2) {
			fields[field] = message.slice(value.position, value.position + value.value).toString("utf8");
			position = value.position + value.value;
		}
		else {
			fields[field] = value.value;
			position = value.position;
		}
	}
	var service = fields[1], commandId = fields[2], tag = fields[5], payload = fields[8] ? JSON.parse(fields[8]) : null;

	if((type.value == STP_RESPONSE || type.value == STP_ERROR) && waitingForReply[tag]) {
		var callback = waitingForReply[tag];
		delete waitingForReply[tag];
		if(type.value == STP_ERROR) callback(new Error(service + " command " + commandId + " failed: " + JSON.stringify(payload)));
		else callback(null, payload);
	}
	return true;
}

function enableServices() {
	var services = ["ecmascript", "exec"];
	sendCommand("scope", SCOPE_CONNECT, ["json"], function onScopeConnected(err) {
		if(err) return fail(err.message);
		enableNext(0);
	});

	function enableNext(index) {
		if(index == services.length) return runCommand(0);
		sendCommand("scope", SCOPE_ENABLE, [services[index]], function onEnabled(err) {
			if(err) return fail(err.message);
			enableNext(index + 1);
		});
	}
}

var mainWindowId = null; // The window of the start url, pages can open other windows

// The runtime changes every time a page is loaded, so look it up before each use
function findTopRuntime(callback) {
	sendCommand("ecmascript", ECMASCRIPT_LIST_RUNTIMES, [[], 1], function onRuntimes(err, payload) {
		if(err) return callback(err);
		// [[runtimeID, htmlFramePath, windowID, objectID, uri], ...]
		var topRuntimes = (payload[0] || []).filter(function isTopPage(runtime) {
			return runtime[1] == "_top" && (mainWindowId === null || runtime[2] == mainWindowId);
		});
		if(topRuntimes.length == 0) return callback(new Error("No page is loaded"));
		var runtime = topRuntimes[topRuntimes.length - 1];
		mainWindowId = runtime[2];
		callback(null, {id: runtime[0], windowId: runtime[2]});
	});
}

function evaluate(script, callback) {
	findTopRuntime(function onRuntime(err, runtime) {
		if(err) return callback(err);
		sendCommand("ecmascript", ECMASCRIPT_EVAL, [runtime.id, script, []], function onEvaluated(err, payload) {
			if(err) return callback(err);
			// [status, [type, number, string, object]]
			if(payload[0] != 1) return callback(new Error("Script failed with status " + payload[0] + ", the script probably threw"));
			callback(null, payload[1][2], runtime);
		});
	});
}

function takeScreenshot(file, callback) {
	evaluate("[window.pageXOffset, window.pageYOffset, window.innerWidth, window.innerHeight].join()", function onArea(err, area, runtime) {
		if(err) return callback(err);
		// [timeout in ms, [x, y, width, height]]
		sendCommand("exec", EXEC_SCREEN_WATCHER, [100, area.split(",").map(Number), [], runtime.windowId, [], 1], function onCaptured(err, payload) {
			if(err) return callback(err);
			// [windowID, md5, png as base64]
			if(!payload[2]) return callback(new Error("Opera returned no image"));
			fs.writeFile(file, Buffer.from(payload[2], "base64"), callback);
		});
	});
}

function sendActions(actions, callback) {
	sendCommand("exec", EXEC_EXEC, [actions], callback);
}

function waitUntilTruthy(expression, deadline, callback) {
	evaluate("(" + expression + ") ? 'yes' : 'no'", function onChecked(err, answer) {
		if(answer == "yes") return callback();
		if(Date.now() > deadline) return callback(err || new Error("Gave up waiting for: " + expression));
		setTimeout(waitUntilTruthy, 2000, expression, deadline, callback);
	});
}

function runCommand(index) {
	if(index == commandLines.length) return stop(0);

	var line = commandLines[index];
	var name = line.split(" ")[0];
	var argument = line.slice(name.length + 1);
	console.log("> " + line);

	if(name == "wait") setTimeout(done, Number(argument) * 1000);
	else if(name == "waitfor") waitUntilTruthy(argument.slice(argument.indexOf(" ") + 1), Date.now() + parseInt(argument, 10) * 1000, done);
	else if(name == "eval") evaluate("JSON.stringify(" + argument + ")", function onResult(err, json) {
		if(!err) console.log(json === undefined ? "undefined" : json);
		done(err);
	});
	else if(name == "screenshot") takeScreenshot(argument, done);
	else if(name == "click") findTopRuntime(function onRuntime(err, runtime) {
		if(err) return done(err);
		var position = argument.split(" ").map(Number);
		// 3 = press and release the first mouse button
		sendCommand("exec", EXEC_MOUSE, [runtime.windowId, position[0], position[1], 3], done);
	});
	else if(name == "type") sendActions([["_type", argument]], done);
	else if(name == "key") sendActions([["_keydown", argument], ["_keyup", argument]], done);
	else if(name == "goto") evaluate("location.href = " + JSON.stringify(argument), done);
	else done(new Error("Unknown command: " + name));

	function done(err) {
		if(err) console.log("ERROR: " + err.message);
		runCommand(index + 1);
	}
}
