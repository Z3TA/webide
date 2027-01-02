/*

	Runs the scripts in repro/ and tells which bugs are still there.

	node headless-client/run-repros.js                    # All scripts
	node headless-client/run-repros.js find- jsx          # Only those with "find-" or "jsx" in the name
	node headless-client/run-repros.js --verbose jsx      # Also print the output of the scripts

	A script for a bug that has not been fixed has this line, with a part of the message it fails with:
		# Reproduced when: display: row 4

	Results:
		BUG       it fails in the way it says: the bug is still there
		PASSED    no failure: the bug is fixed (or the script no longer finds it)
		OTHER     it fails, but not with that message: look at it

	Exit code 1 if there is an OTHER, or a script without "Reproduced when" that fails.

*/

var fs = require("fs");
var path = require("path");
var child_process = require("child_process");

var REPRO_DIR = path.join(__dirname, "repro");
var MAX_PARALLEL = Math.max(1, Math.min(4, require("os").cpus().length - 1));

var args = process.argv.slice(2);
var verbose = args.indexOf("--verbose") != -1;
var filters = args.filter(function isFilter(arg) { return arg.indexOf("--") != 0; });

var scripts = fs.readdirSync(REPRO_DIR).filter(function isWanted(name) {
	return /\.txt$/.test(name) && (filters.length == 0 || filters.some(function matches(filter) { return name.indexOf(filter) != -1; }));
}).sort();

var results = [];
var running = 0;
var next = 0;

function runNext() {
	if(next >= scripts.length) {
		if(running == 0) summary();
		return;
	}
	var name = scripts[next++];
	var source = fs.readFileSync(path.join(REPRO_DIR, name), "utf8");
	var header = source.match(/^# Reproduced when: (.*)$/m);
	var expected = header && header[1].trim();
	running++;
	child_process.execFile(process.execPath, [path.join(__dirname, "drive.js"), path.join(REPRO_DIR, name)], {maxBuffer: 50 * 1024 * 1024}, function finished(err, stdout, stderr) {
		var output = stdout + stderr;
		var result = "PASSED";
		if(err) result = expected && output.indexOf(expected) != -1 ? "BUG" : "OTHER";
		results.push({name: name, result: result});
		var failure = output.slice(Math.max(0, output.indexOf("FAILED"))).split("\n").slice(0, 3).join(" | ").slice(0, 250);
		process.stdout.write(result + (result == "BUG" ? "   " : result == "OTHER" ? " " : "") + "  " + name + (result == "OTHER" ? "  " + failure : "") + "\n");
		if(verbose) process.stdout.write(output + "\n");
		running--;
		runNext();
	});
}

function summary() {
	["BUG", "PASSED", "OTHER"].forEach(function count(result) {
		process.stdout.write(result + ": " + results.filter(function same(r) { return r.result == result; }).length + "  ");
	});
	process.stdout.write("\n");
	process.exit(results.some(function isOther(r) { return r.result == "OTHER"; }) ? 1 : 0);
}

for (var i=0; i<MAX_PARALLEL; i++) runNext();
