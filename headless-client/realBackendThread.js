/*

	The worker thread of realBackend.js: starts server/user_worker.js like server.js does, and passes messages on.

*/

var path = require("path");
var childProcess = require("child_process");
var workerData = require("worker_threads").workerData;

var port = workerData.port;
var signal = workerData.signal;
var userInfo = require("os").userInfo();
var output = ""; // The last output of the user worker (mostly log messages), to show if it crashes
var errorOutput = ""; // Uncaught errors end up here
var stopping = false;

function send(message) {
	port.postMessage(message);
	Atomics.add(signal, 0, 1);
	Atomics.notify(signal, 0);
}

function keep(data) {
	output = (output + data).slice(-20000);
}

var env = {};
Object.keys(process.env).forEach(function copy(name) { env[name] = process.env[name]; });
env.UID = String(userInfo.uid);
env.GID = String(userInfo.gid);
env.HOME = workerData.homeDir;

var userWorker = childProcess.fork(path.join(workerData.installDirectory, "server/user_worker.js"), [
	"--loglevel=7", "--user=ltest1", "--uid=" + userInfo.uid, "--gid=" + userInfo.gid, "--home=" + workerData.homeDir, "--virtualroot=false"
], {
	cwd: path.join(workerData.installDirectory, "server"),
	env: env,
	silent: true,
	execArgv: workerData.heapMb ? ["--max-old-space-size=" + workerData.heapMb] : []
});
userWorker.stdout.on("data", keep);
userWorker.stderr.on("data", function keepError(data) { errorOutput = (errorOutput + data).slice(-5000); });

userWorker.send({identify: {id: userInfo.uid, name: "ltest1", homeDir: workerData.homeDir, ip: "127.0.0.1", version: 0, cloud: false}});

userWorker.on("message", function fromUserWorker(message) {
	if(message.request) {
		// Things that only server.js can do, eg. open a port. Without an answer the command would wait forever
		userWorker.send({id: message.id, err: "Not possible with the headless backend: " + JSON.stringify(message.request), parentResponse: {}});
		return;
	}
	send(message);
});

userWorker.on("close", function userWorkerStopped(code, signalName) {
	if(stopping) return send({stopped: true});
	send({crash: "code=" + code + " signal=" + signalName + "\n" + (errorOutput.trim() || output)});
});

port.on("message", function fromEditor(message) {
	if(message.stop) {
		stopping = true;
		userWorker.kill("SIGKILL");
	}
	else if(userWorker.connected) userWorker.send(message);
});
