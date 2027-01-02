/*

	Control the editor from the terminal and see what it shows. No browser and no server needed.

	node headless-client/drive.js script.txt
	node headless-client/drive.js <<'END'
	file ~/a.txt "hello"
	open ~/a.txt
	screen
	END

	The script language is described in script.js, and --help prints all commands.

	Flags:
		--verbose          print what the editors log
		--keep-going       print errors and go on with the next command
		--max-seconds=20   a command that is busy for longer than this is a hang: print where, and stop
		--container        run in the test container (etc/docker-test), which has the npm modules of the server. This folder is
		                   mounted there. Scripts that need the modules do it by themselves if they are not installed here.
		                   Set TEST_CONTAINER if the container is not named cloudide-test

	Exit code: 0: nothing failed, or the bug is fixed. 1: something failed. 2: the script is wrong. 3: the bug is still there

*/

var fs = require("fs");
var path = require("path");

var script = require("./script.js");
var startHangDetector = require("./hangDetector.js");

var EXIT_CODES = {OK: 0, FIXED: 0, FAILED: 1, BROKEN: 1, BUG: 3};
var MAX_SECONDS_EXPECTED_HANG = 5;

var flags = process.argv.slice(2).filter(function isFlag(arg) { return arg.indexOf("--") == 0; });
var fileName = process.argv.slice(2).filter(function isFile(arg) { return arg.indexOf("--") != 0; })[0];
var maxSeconds = flags.reduce(function find(value, flag) { return flag.indexOf("--max-seconds=") == 0 ? Number(flag.split("=")[1]) : value; }, 20);

// (Not console.log, because what the editor prints there is ignored)
function print(text) {
	fs.writeSync(1, text + "\n");
}

if(flags.indexOf("--help") != -1) {
	print(script.help());
	process.exit(0);
}

var source = fs.readFileSync(fileName || 0, "utf8");
if(flags.indexOf("--container") != -1 || needsContainer()) runInContainer();
else runHere();

function needsContainer() {
	if(fs.existsSync(path.join(__dirname, "../node_modules/rimraf"))) return false;
	try {
		return script.parse(source).needsNpm;
	}
	catch(err) {
		return false; // runHere() prints what's wrong
	}
}

function runInContainer() {
	var spawnSync = require("child_process").spawnSync;
	var exec = ["exec", "-i", "-u", "ltest1", "-w", "/srv/webide", process.env.TEST_CONTAINER || "cloudide-test"];
	waitForMountedFiles();
	var args = exec.concat("node", "headless-client/drive.js", flags.filter(function isForScript(flag) { return flag != "--container"; }));
	var result = spawnSync("docker", args, {input: source, stdio: ["pipe", "inherit", "inherit"]});
	process.exit(result.status === null ? 1 : result.status);

	function waitForMountedFiles() {
		// On a Mac it takes some seconds until the container sees the whole content of a file that was just changed
		var names = fs.readdirSync(__dirname).filter(function isScript(name) { return /\.js$/.test(name); });
		var size = names.reduce(function add(sum, name) { return sum + fs.statSync(path.join(__dirname, name)).size; }, 0);
		for (var i=0; i<20; i++) {
			var inContainer = spawnSync("docker", exec.concat("sh", "-c", "cat headless-client/*.js | wc -c"), {encoding: "utf8"});
			if(inContainer.status !== 0) {
				print("Not able to run in the test container: " + (inContainer.stderr || inContainer.error));
				process.exit(1);
			}
			if(Number(inContainer.stdout) == size) return;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
		}
	}
}

function runHere() {
	var detector = startHangDetector();
	var isFinished = false;
	process.on("exit", function checkFinished(code) {
		if(isFinished || code != 0) return;
		print("BROKEN: the headless client stopped before the script was finished");
		process.exitCode = 1;
	});
	console.log = console.warn = console.error = function ignore() {};
	script.run(source, {
		verbose: flags.indexOf("--verbose") != -1,
		keepGoing: flags.indexOf("--keep-going") != -1,
		print: print,
		onBusy: detector.stillAlive,
		onStatement: function onStatement(statement) {
			var isExpectedToHang = statement.bug === "HANG";
			detector.watch("line " + statement.line + ": " + statement.text, isExpectedToHang ? MAX_SECONDS_EXPECTED_HANG : maxSeconds,
				isExpectedToHang ? {message: "BUG on line " + statement.line + ": " + statement.text, exitCode: EXIT_CODES.BUG} : null);
		}
	}, function finished(result) {
		isFinished = true;
		print(script.describe(result));
		process.exit(result.isScriptError ? 2 : EXIT_CODES[result.status]);
	});
}
