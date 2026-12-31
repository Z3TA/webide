/*

	Control the editor from the terminal and see what it shows. No server needed.

	node headless-client/drive.js script.txt
	node headless-client/drive.js <<'END'
	file /home/ltest1/a.txt "hello\n"
	open /home/ltest1/a.txt
	click 0 5
	type " world"
	screen
	END

	Commands are read line by line, so it also works as a prompt. The commands are described in script.js.

	Exit code 0: no errors. 1: an error in the editor or a failed check (printed). 2: the script is wrong.

	Flags: --verbose (print what the editors log), --keep-going (don't stop at the first error)

*/

if(!process.execArgv.includes("--experimental-vm-modules")) {
	var child_process = require('child_process');
	var args = ["--experimental-vm-modules", "--no-warnings"].concat(process.execArgv).concat(process.argv.slice(1));
	var result = child_process.spawnSync(process.execPath, args, {stdio: "inherit"});
	process.exit(result.status === null ? 1 : result.status);
}

var fs = require("fs");
var readline = require("readline");
var createRunner = require("./script.js");

var flags = process.argv.slice(2).filter(function isFlag(arg) { return arg.indexOf("--") == 0; });
var scriptFile = process.argv.slice(2).filter(function isFile(arg) { return arg.indexOf("--") != 0; })[0];
var keepGoing = flags.indexOf("--keep-going") != -1;

// Keep our output separate from what the editor code prints with the host console
var write = process.stdout.write.bind(process.stdout);
if(flags.indexOf("--verbose") == -1) {
	console.log = console.warn = console.error = function quiet() {};
}

var runner = createRunner({verbose: flags.indexOf("--verbose") != -1, print: function print(str) { write(str + "\n"); }});

var input = scriptFile ? fs.createReadStream(require("path").resolve(scriptFile), "utf8") : process.stdin;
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
