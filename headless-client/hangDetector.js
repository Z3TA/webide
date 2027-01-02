/*

	Finds endless loops: when this process has not called the returned function for maxSeconds, the call stack is
	printed and the process is killed.

	var stillAlive = startHangDetector({maxSeconds: 20});
	stillAlive("type \"a\"");      // Call it before everything that might hang, with a description of it

	A process that is stuck in a loop can't look at itself, so a worker thread connects to the debugger of the main
	thread, pauses it and prints where it is.

*/

var workerThreads = require("worker_threads");

if(workerThreads.isMainThread) {
	module.exports = function startHangDetector(options) {
		var beat = new Int32Array(new SharedArrayBuffer(4));
		var thread = new workerThreads.Worker(__filename, {workerData: {beat: beat, maxSeconds: options.maxSeconds, hangDetector: true}});
		thread.unref();
		return function stillAlive(description) {
			Atomics.add(beat, 0, 1);
			if(description !== undefined) thread.postMessage(description);
		};
	};
}
else if(workerThreads.workerData && workerThreads.workerData.hangDetector) watchMainThread();

function watchMainThread() {
	var fs = require("fs");
	var inspector = require("inspector");
	var beat = workerThreads.workerData.beat;
	var maxSeconds = workerThreads.workerData.maxSeconds;
	var description = "";
	var lastBeat = -1;
	var lastChange = Date.now();

	workerThreads.parentPort.on("message", function newDescription(text) { description = text; });

	setInterval(function checkBeat() {
		var now = Atomics.load(beat, 0);
		if(now != lastBeat) {
			lastBeat = now;
			lastChange = Date.now();
		}
		else if(Date.now() - lastChange > maxSeconds * 1000) {
			lastChange = Infinity;
			reportHang();
		}
	}, 200);

	function reportHang() {
		var session = new inspector.Session();
		var scripts = {};
		session.connectToMainThread();
		session.on("Debugger.scriptParsed", function remember(message) { scripts[message.params.scriptId] = message.params.url; });
		session.on("Debugger.paused", function paused(message) {
			var stack = message.params.callFrames.map(function describe(frame) {
				return "    at " + (frame.functionName || "(anonymous)") + " (" + (frame.url || scripts[frame.location.scriptId]) + ":" + (frame.location.lineNumber + 1) + ":" + (frame.location.columnNumber + 1) + ")";
			}).filter(function inEditor(line) { return line.indexOf("headless-client/") == -1 && line.indexOf("node:") == -1; });
			finish("HANG: the editor was still busy after " + maxSeconds + " seconds\n" + stack.slice(0, 12).join("\n"));
		});
		session.post("Debugger.enable");
		session.post("Debugger.pause");
		// For example inside a single slow regular expression, which can't be paused
		setTimeout(function notPaused() { finish("HANG: the editor was still busy after " + maxSeconds + " seconds (and could not be paused, is it inside a regular expression?)"); }, 3000);
	}

	function finish(text) {
		// process.stdout of a worker thread goes through the main thread, which is stuck
		fs.writeSync(1, "FAILED on " + description + "\n" + text + "\n");
		// The main thread can't clean up after itself (see virtualDisk.js and realBackend.js)
		var tmpdir = fs.realpathSync(require("os").tmpdir());
		fs.readdirSync(tmpdir).forEach(function removeTemporaryFolder(name) {
			if(name.indexOf("headless-disk-" + process.pid + "-") == 0 || name.indexOf("headless-backend-" + process.pid + "-") == 0) fs.rmSync(require("path").join(tmpdir, name), {recursive: true, force: true});
		});
		process.kill(process.pid, "SIGKILL");
	}
}
