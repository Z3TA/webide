/*

	Finds endless loops: when this process has been busy with the same thing for too long, it prints where, and the process is killed.

	var detector = startHangDetector();
	detector.watch("line 3: type \"a\"", 20);      // Before something that might hang: what, and max seconds
	detector.stillAlive();                         // While waiting for something
	detector.watch("line 4: ...", 5, {message: "BUG ...", exitCode: 3});   // What to print if it's expected to hang

	A process that is stuck in a loop can't look at itself, so a worker thread connects to the debugger of the main thread, pauses it
	and asks where it is.

*/

var workerThreads = require("worker_threads");

if(workerThreads.isMainThread) {
	module.exports = function startHangDetector() {
		var beats = new Int32Array(new SharedArrayBuffer(4));
		var thread = new workerThreads.Worker(__filename, {workerData: {hangDetectorBeats: beats}});
		thread.unref();
		var timer = setInterval(stillAlive, 500);
		timer.unref();
		function stillAlive() { Atomics.add(beats, 0, 1); }
		return {
			stillAlive: stillAlive,
			watch: function watch(description, maxSeconds, expected) {
				stillAlive();
				thread.postMessage({description: description, maxSeconds: maxSeconds, expected: expected || null});
			}
		};
	};
}
else if(workerThreads.workerData && workerThreads.workerData.hangDetectorBeats) watchMainThread(workerThreads.workerData.hangDetectorBeats);

function watchMainThread(beats) {
	var fs = require("fs");
	var path = require("path");
	var inspector = require("inspector");
	var watched = {description: "", maxSeconds: 60, expected: null};
	var lastBeats = -1;
	var lastChange = Date.now();

	workerThreads.parentPort.on("message", function watch(message) { watched = message; });

	setInterval(function checkBeats() {
		var now = Atomics.load(beats, 0);
		if(now != lastBeats) {
			lastBeats = now;
			lastChange = Date.now();
		}
		else if(Date.now() - lastChange > watched.maxSeconds * 1000) {
			lastChange = Infinity;
			findPosition();
		}
	}, 200);

	function findPosition() {
		var session = new inspector.Session();
		var scripts = {};
		var mainContext;
		session.connectToMainThread();
		session.on("Debugger.scriptParsed", function remember(message) { scripts[message.params.scriptId] = message.params.url; });
		session.on("Runtime.executionContextCreated", function remember(message) { if(message.params.context.auxData.isDefault && mainContext === undefined) mainContext = message.params.context.id; });
		session.on("Debugger.paused", function paused(message) {
			finish(message.params.callFrames.map(function describe(frame) {
				return "    at " + (frame.functionName || "(anonymous)") + " (" + (frame.url || scripts[frame.location.scriptId]) + ":" + (frame.location.lineNumber + 1) + ":" + (frame.location.columnNumber + 1) + ")";
			}).filter(function isInteresting(line) { return line.indexOf("headless-client/") == -1 && line.indexOf("node:") == -1; }).slice(0, 12).join("\n"), function exitMainThread(code) {
				session.post("Runtime.evaluate", {contextId: mainContext, expression: "process.reallyExit(" + code + ")"});
			});
		});
		session.post("Runtime.enable");
		session.post("Debugger.enable");
		session.post("Debugger.pause");
		setTimeout(function notPaused() {
			finish("    (not possible to pause it, is it a slow regular expression?)", function kill() { process.kill(process.pid, "SIGKILL"); });
		}, 3000);
	}

	function finish(position, exit) {
		var hang = "HANG: still busy after " + watched.maxSeconds + " seconds\n" + position + "\n";
		// process.stdout of a worker thread goes through the main thread, which is stuck
		fs.writeSync(1, watched.expected ? watched.expected.message + "\n  " + hang : "FAILED on " + watched.description + "\n  " + hang);
		// And the main thread can't remove its temporary files (see virtualMachine.js)
		var temporary = fs.realpathSync(require("os").tmpdir());
		fs.readdirSync(temporary).forEach(function removeFolder(name) {
			if(name.indexOf("headless-disk-" + process.pid + "-") == 0) fs.rmSync(path.join(temporary, name), {recursive: true, force: true});
		});
		exit(watched.expected ? watched.expected.exitCode : 1);
	}
}
