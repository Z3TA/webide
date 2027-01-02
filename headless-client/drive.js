/*

	Control the editor from the terminal and see what it shows. No server needed.

	Commands are read line by line, so it also works as a prompt. The commands are described in script.js.

	Exit code 0: no errors. 1: an error in the editor, a failed check or a hang (printed). 2: the script is wrong.

	Flags:
		--verbose          print what the editors log
		--keep-going       don't stop at the first error
		--container        run in the test container, see below
		--max-seconds=20   a command that takes longer than this is a hang: print where the editor is, and exit

	Scripts with "backend real" or "backend virtual npm" need the npm modules of the server. If they are not installed here, a script file is run in
	the test container (etc/docker-test), which has them and mounts this folder in /srv/webide. Set TEST_CONTAINER if it's
	not named cloudide-test. (Commands on stdin: use --container)

*/

var child_process = require('child_process');
var fs = require("fs");
var path = require("path");
var createRealBackend = require("./realBackend.js");

var flags = process.argv.slice(2).filter(function isFlag(arg) { return arg.indexOf("--") == 0; });
var scriptFile = process.argv.slice(2).filter(function isFile(arg) { return arg.indexOf("--") != 0; })[0];

if(!process.execArgv.includes("--experimental-vm-modules")) {
	var wantsRealBackend = scriptFile && /^\s*backend (real|virtual npm)/m.test(fs.readFileSync(scriptFile, "utf8"));
	var inContainer = flags.indexOf("--container") != -1 || wantsRealBackend && !createRealBackend.isAvailable();
	var command = process.execPath;
	var args = ["--experimental-vm-modules", "--no-warnings"].concat(process.execArgv);
	if(inContainer) {
		command = "docker";
		args = ["exec", "-i", "-u", "ltest1", "-w", "/srv/webide", process.env.TEST_CONTAINER || "cloudide-test", "node"].concat(args);
	}
	args = args.concat(inContainer ? "headless-client/drive.js" : __filename, flags.filter(function keep(flag) { return flag != "--container"; }));
	var result = child_process.spawnSync(command, args, {stdio: [scriptFile ? fs.openSync(scriptFile, "r") : "inherit", "inherit", "inherit"]});
	process.exit(result.status === null ? 1 : result.status);
}

var readline = require("readline");
var createRunner = require("./script.js");
var startHangDetector = require("./hangDetector.js");

var keepGoing = flags.indexOf("--keep-going") != -1;
var maxSeconds = flags.reduce(function find(value, flag) { return flag.indexOf("--max-seconds=") == 0 ? Number(flag.split("=")[1]) : value; }, 20);

// Keep our output separate from what the editor code prints with the host console
function write(str) {
	fs.writeSync(1, str);
}
if(flags.indexOf("--verbose") == -1) {
	console.log = console.warn = console.error = function quiet() {};
}

var stillAlive = startHangDetector({maxSeconds: maxSeconds});
var heartbeat = setInterval(function beat() { stillAlive(); }, 500); // Waiting for input is not a hang
var runner = createRunner({verbose: flags.indexOf("--verbose") != -1, onBusy: stillAlive, print: function print(str) { write(str + "\n"); }});

var input = process.stdin;
var lines = readline.createInterface({input: input, terminal: false});

var queue = [];
var busy = false;
var closed = false;
var lineNumber = 0;
var exitCode = 0;
var checked = false; // The script has a check or expect

lines.on("line", function gotLine(line) {
	queue.push(line);
	runNext();
});
lines.on("close", function inputEnded() {
	closed = true;
	runNext();
});

function runNext() {
	if(busy) return;
	if(queue.length == 0) {
		if(closed) {
			// Failures have already been printed
			if(exitCode == 0 && checked) write("All checks passed\n");
			process.exit(exitCode);
		}
		return;
	}
	busy = true;
	var line = queue.shift();
	lineNumber++;
	if(/^\s*(check|expect)\s/.test(line)) checked = true;
	stillAlive("line " + lineNumber + ": " + line);
	runner.runLine(line, function ran(err, failure) {
		if(err) {
			write("Line " + lineNumber + ": " + err.message + "\n");
			exitCode = 2;
			if(!keepGoing) process.exit(exitCode);
		}
		else if(failure) {
			write("FAILED on line " + lineNumber + ": " + failure.command + "\n" + (failure.client ? failure.client + ": " : "") + failure.message + "\n");
			if(failure.stack) write(failure.stack.split("\n").filter(function inEditor(s) { return s.indexOf("client/") != -1; }).slice(0, 8).join("\n") + "\n");
			exitCode = 1;
			if(!keepGoing) process.exit(exitCode);
		}
		busy = false;
		setImmediate(runNext);
	});
}

process.on("uncaughtException", function uncaught(err) {
	write("Uncaught: " + (err && err.stack || err) + "\n");
	process.exit(1);
});
