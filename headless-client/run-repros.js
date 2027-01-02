/*

	Runs the scripts in repro/ and tells which bugs are still there.

	node headless-client/run-repros.js                    # All scripts
	node headless-client/run-repros.js find- jsx          # Only those with "find-" or "jsx" in the name
	node headless-client/run-repros.js --verbose jsx      # Also print the output of the scripts

	BUG       the bug is still there
	FIXED     it is not, so the script (and the entry in todo/bugs.txt) can be removed
	BROKEN    something else failed, so we don't know. See the end of the description in script.js

	Exit code 1 if something is BROKEN

*/

var fs = require("fs");
var path = require("path");
var child_process = require("child_process");

var REPRO_DIR = path.join(__dirname, "repro");
var MAX_PARALLEL = Math.max(1, Math.min(4, require("os").cpus().length - 1));
var RESULTS = {0: "FIXED", 3: "BUG"}; // Exit codes of drive.js

var args = process.argv.slice(2);
var isVerbose = args.indexOf("--verbose") != -1;
var filters = args.filter(function isFilter(arg) { return arg.indexOf("--") != 0; });
var names = fs.readdirSync(REPRO_DIR).filter(function isWanted(name) {
	return /\.txt$/.test(name) && (filters.length == 0 || filters.some(function matches(filter) { return name.indexOf(filter) != -1; }));
}).sort();
var counts = {BUG: 0, FIXED: 0, BROKEN: 0};
var running = 0;

function runNext() {
	if(names.length == 0) {
		if(running == 0) finish();
		return;
	}
	var name = names.shift();
	running++;
	child_process.execFile(process.execPath, [path.join(__dirname, "drive.js"), path.join(REPRO_DIR, name)], {maxBuffer: 50 * 1024 * 1024}, function finished(err, stdout, stderr) {
		var result = RESULTS[err ? err.code : 0] || "BROKEN";
		counts[result]++;
		var output = (stdout + stderr).trim();
		print((result + "      ").slice(0, 8) + name + (isVerbose || result == "BROKEN" ? "\n          " + output.split("\n").slice(0, isVerbose ? undefined : 5).join("\n          ") : ""));
		running--;
		runNext();
	});
}

function finish() {
	print("\nBUG: " + counts.BUG + "  FIXED: " + counts.FIXED + "  BROKEN: " + counts.BROKEN);
	process.exit(counts.BROKEN > 0 ? 1 : 0);
}

function print(text) {
	process.stdout.write(text + "\n");
}

for (var i=0; i<MAX_PARALLEL; i++) runNext();
