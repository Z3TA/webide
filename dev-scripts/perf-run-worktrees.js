/*
	Run the performance tests in two (or more) checkouts/worktrees of the editor and compare them
	(to compare reports that are already saved in perflog/, use dev-scripts/perflog-compare.js)

	Runs the benchmarks in client/tests/performance.js with the headless client in each folder,
	several times, interleaved (A B A B ...) so that a slow period on the machine affects all versions equally,
	and prints a table with the best median of each benchmark.

	The server needs to be running (see headless-client/index.js). Only the client code is taken from the folders,
	so the same server can be used for all of them.
	Each folder needs to have client/tests/performance.js

	Usage:
	node dev-scripts/perf-run-worktrees.js [folder ...] [options]

	Example:
	node dev-scripts/perf-run-worktrees.js ../webide . --runs=3 --only=open,type

	Without any arguments it lists the git worktrees and suggests a command.

	Options:
	--runs=1               How many times to run the suite in each folder (default 1). Use 2-3 for more reliable numbers
	                       (a full suite run takes around 8 minutes)
	-q "user=ltest1&pw=123"  Query string for logging in (default user=ltest1&pw=123)
	--only=open,type       Only run benchmarks with names containing any of these words
	--skip=disk            Skip benchmarks with names containing any of these words
	--lines=1000,30000     File sizes (lines) for the open/memory benchmarks
	--editLines=1000,10000 File sizes (lines) for the editing benchmarks
	--rounds=3             Measured rounds per benchmark inside each run
	--out=results.json     Also save all results as JSON
	--verbose              Show the output from the headless client

	With only one folder (or only options), it just runs the benchmarks there and prints the results.

*/

"use strict";

var childProcess = require("child_process");
var path = require("path");
var fs = require("fs");

if(process.argv.length <= 2) {
	suggestWorktrees();
	process.exit(1);
}

var args = parseArgs(process.argv.slice(2));

var folders = args._.length > 0 ? args._ : ["."];
folders = folders.map(function resolveFolder(folder) { return path.resolve(folder); });

folders.forEach(function checkFolder(folder) {
	if(!fs.existsSync(path.join(folder, "client/tests/performance.js"))) {
		console.error("Missing " + path.join(folder, "client/tests/performance.js") + "\nCopy or cherry-pick the performance tests into that checkout first.");
		process.exit(1);
	}
});

var runs = parseInt(args.runs || "1", 10);
var loginQuery = args.q || "user=ltest1&pw=123";
var query = loginQuery + "&perf=1&testName=perf_suite&maxWait=7200000";
if(args.only) query += "&perfOnly=" + args.only;
if(args.skip) query += "&perfSkip=" + args.skip;
if(args.lines) query += "&perfLines=" + args.lines;
if(args.editLines) query += "&perfEditLines=" + args.editLines;
if(args.rounds) query += "&perfRounds=" + args.rounds;
if(args.ops) query += "&perfOps=" + args.ops;

var labels = makeLabels(folders);
var results = folders.map(function emptyResult() { return []; }); // results[folderIndex][runIndex] = suite result

var queue = [];
for (var run=0; run<runs; run++) {
	for (var f=0; f<folders.length; f++) queue.push({folder: f, run: run});
}

console.log("Comparing:");
folders.forEach(function showFolder(folder, i) {
	console.log("  " + labels[i] + " = " + folder + " (" + gitInfo(folder) + ")");
});
console.log("Query: " + query.replace(/pw=[^&]*/, "pw=***"));
console.log("");

runQueue(0);

function runQueue(i) {
	if(i >= queue.length) return showResults();

	var job = queue[i];
	var folder = folders[job.folder];
	console.log("Run " + (job.run+1) + "/" + runs + " in " + labels[job.folder] + " ...");

	runSuite(folder, function suiteDone(err, suite) {
		if(err) {
			console.error("Failed in " + folder + ": " + err.message);
			process.exit(1);
		}
		results[job.folder].push(suite);
		runQueue(i+1);
	});
}

function runSuite(folder, callback) {
	var start = Date.now();
	// --expose-gc makes it possible to measure memory
	var child = childProcess.spawn(process.execPath, ["--expose-gc", "headless-client/index.js", "-q", query], {cwd: folder});
	var output = "";
	var perfJson = null;
	var lineBuffer = "";

	child.stdout.on("data", gotData);
	child.stderr.on("data", gotData);

	child.on("close", function childExited(code) {
		if(!perfJson) {
			var tail = output.split("\n").slice(-40).join("\n");
			return callback(new Error("No PERF_JSON in the output (exit code " + code + "). Last output:\n" + tail));
		}
		console.log("  done in " + Math.round((Date.now() - start)/1000) + "s, version " + perfJson.version);
		callback(null, perfJson);
	});

	function gotData(data) {
		var str = data.toString();
		output += str;
		if(output.length > 2000000) output = output.slice(-1000000);
		lineBuffer += str;
		var lines = lineBuffer.split("\n");
		lineBuffer = lines.pop();
		lines.forEach(function checkLine(line) {
			var jsonStart = line.indexOf("PERF_JSON ");
			if(jsonStart != -1) {
				perfJson = JSON.parse(line.slice(jsonStart + "PERF_JSON ".length));
			}
			else if(args.verbose) {
				console.log(line);
			}
			else if(line.indexOf("PERF: ") != -1) {
				console.log("  " + line.slice(line.indexOf("PERF: ") + 6));
			}
		});
	}
}

function showResults() {
	/*
		For each benchmark, take the lowest median of all runs (the run least disturbed by other things on the machine)
	*/
	var names = [];
	var best = folders.map(function emptyMap() { return {}; });
	var memory = folders.map(function emptyMap() { return {}; });
	var lowPrecision = {}; // Benchmarks that are too short for the timer (eg. in Firefox)

	results.forEach(function eachFolder(suites, f) {
		suites.forEach(function eachRun(suite) {
			suite.results.forEach(function eachBenchmark(result) {
				if(result.skipped) return;
				if(names.indexOf(result.name) == -1) names.push(result.name);
				if(result.lowPrecision) lowPrecision[result.name] = true;
				if(result.invalid) {
					console.warn("Warning: " + result.name + " in " + labels[f] + " is not valid: " + result.invalid);
					return;
				}
				if(best[f][result.name] == undefined || result.medianMs < best[f][result.name]) best[f][result.name] = result.medianMs;
				if(result.memoryMB != undefined) {
					if(memory[f][result.name] == undefined || result.memoryMB < memory[f][result.name]) memory[f][result.name] = result.memoryMB;
				}
			});
		});
	});

	console.log("");
	console.log("Best median time (ms) of " + runs + " runs" + (folders.length > 1 ? ". Ratio < 1 means " + labels.slice(1).join("/") + " is faster than " + labels[0] : ""));
	console.log("");

	var header = [padRight("benchmark", 48)];
	labels.forEach(function addLabel(label, i) {
		header.push(padLeft(label, 12));
		if(i > 0) header.push(padLeft(label + "/" + labels[0], 10));
	});
	console.log(header.join(" "));
	console.log(repeat("-", header.join(" ").length));

	var ratios = folders.map(function emptyList() { return []; });

	names.forEach(function showRow(name) {
		var row = [padRight(name + (lowPrecision[name] ? " *" : ""), 48)];
		var base = best[0][name];
		folders.forEach(function showFolderValue(folder, f) {
			var value = best[f][name];
			row.push(padLeft(value == undefined ? "-" : value.toFixed(2), 12));
			if(f > 0) {
				if(value != undefined && base != undefined && base > 0) {
					var ratio = value / base;
					ratios[f].push(ratio);
					row.push(padLeft(ratio.toFixed(2) + marker(ratio), 10));
				}
				else row.push(padLeft("-", 10));
			}
		});
		console.log(row.join(" "));
	});

	var memoryNames = names.filter(function hasMemory(name) { return memory[0][name] != undefined; });
	if(memoryNames.length > 0) {
		console.log("");
		console.log("Memory used by an opened file (MB)");
		console.log("");
		memoryNames.forEach(function showMemoryRow(name) {
			var row = [padRight(name, 48)];
			var base = memory[0][name];
			folders.forEach(function showFolderMemory(folder, f) {
				var value = memory[f][name];
				row.push(padLeft(value == undefined ? "-" : value.toFixed(2), 12));
				if(f > 0) row.push(padLeft((value != undefined && base > 0) ? (value / base).toFixed(2) : "-", 10));
			});
			console.log(row.join(" "));
		});
	}

	if(folders.length > 1) {
		console.log("");
		for (var f=1; f<folders.length; f++) {
			console.log("Geometric mean of time ratios " + labels[f] + "/" + labels[0] + ": " + geometricMean(ratios[f]).toFixed(3) + " (" + ratios[f].length + " benchmarks)");
		}
		if(Object.keys(lowPrecision).length > 0) console.log("* = too short to be measured precisely with the timer (increase the ops with --ops=)");
		console.log("Markers: ++ more than 25% faster, + 10-25% faster, - 10-25% slower, -- more than 25% slower");
		console.log("Running the same code against itself shows differences up to ~15% in the short benchmarks (under ~50 ms), use --runs=3 to get more reliable numbers");
	}

	if(args.out) {
		var json = {
			date: new Date().toISOString(),
			query: query.replace(/pw=[^&]*/, "pw=***"),
			runs: runs,
			folders: folders.map(function folderInfo(folder, i) {
				return {label: labels[i], path: folder, git: gitInfo(folder), suites: results[i]};
			})
		};
		fs.writeFileSync(args.out, JSON.stringify(json, null, 2));
		console.log("");
		console.log("Saved results to " + path.resolve(args.out));
	}
}

function marker(ratio) {
	if(ratio < 0.75) return " ++";
	if(ratio < 0.9) return " +";
	if(ratio > 1.33) return " --";
	if(ratio > 1.1) return " -";
	return "";
}

function geometricMean(list) {
	if(list.length == 0) return NaN;
	var sum = 0;
	list.forEach(function addLog(value) { sum += Math.log(value); });
	return Math.exp(sum / list.length);
}

function gitInfo(folder) {
	var result = childProcess.spawnSync("git", ["log", "-1", "--format=%h %s"], {cwd: folder, encoding: "utf8"});
	var branch = childProcess.spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {cwd: folder, encoding: "utf8"});
	var dirty = childProcess.spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], {cwd: folder, encoding: "utf8"});
	if(result.status != 0) return "not a git repo";
	return branch.stdout.trim() + " " + result.stdout.trim() + (dirty.stdout.trim() ? " (with uncommitted changes)" : "");
}

function makeLabels(folders) {
	// Use the folder names, or A, B, C if they are not unique
	var names = folders.map(function baseName(folder) { return path.basename(folder); });
	var unique = names.filter(function isUnique(name, i) { return names.indexOf(name) == i; }).length == names.length;
	if(unique && names.every(function shortEnough(name) { return name.length <= 12; })) return names;
	return folders.map(function letter(folder, i) { return String.fromCharCode(65 + i); });
}

function parseArgs(argv) {
	var parsed = {_: []};
	for (var i=0; i<argv.length; i++) {
		var arg = argv[i];
		if(arg == "-q") {
			parsed.q = argv[++i];
		}
		else if(arg.slice(0, 2) == "--") {
			var eq = arg.indexOf("=");
			if(eq == -1) parsed[arg.slice(2)] = true;
			else parsed[arg.slice(2, eq)] = arg.slice(eq + 1);
		}
		else {
			parsed._.push(arg);
		}
	}
	return parsed;
}

function padRight(str, len) {
	str = String(str);
	while(str.length < len) str += " ";
	return str;
}

function padLeft(str, len) {
	str = String(str);
	while(str.length < len) str = " " + str;
	return str;
}

function repeat(str, times) {
	var out = "";
	for (var i=0; i<times; i++) out += str;
	return out;
}

function suggestWorktrees() {
	/*
		Lists the git worktrees of this repository and suggests a command to compare them,
		with the main branch (if there is one) first, as the baseline
	*/
	var repoRoot = path.resolve(__dirname, "..");
	var worktrees = listWorktrees(repoRoot);
	var self = "node " + path.relative(process.cwd(), __filename);

	console.log("Runs the performance tests in two or more checkouts (folders) of the editor and compares them.");
	console.log("Give the folders to compare, the first one is the baseline. See the top of " + path.relative(process.cwd(), __filename) + " for options.\n");

	if(worktrees.length == 0) {
		console.log("Example: " + self + " ../webide . --runs=2");
		return;
	}

	console.log("Worktrees of this repository:");
	worktrees.forEach(function showWorktree(worktree) {
		var hasTests = fs.existsSync(path.join(worktree.path, "client/tests/performance.js"));
		console.log("  " + worktree.path + "  (" + (worktree.branch || "detached") + " " + worktree.commit.slice(0, 8) + ")" + 
		(hasTests ? "" : "  <- does not have client/tests/performance.js yet"));
	});
	console.log("");

	var usable = worktrees.filter(function hasPerformanceTests(worktree) {
		return fs.existsSync(path.join(worktree.path, "client/tests/performance.js"));
	});

	// The main branch first, as the baseline
	usable.sort(function mainFirst(a, b) {
		return isMainBranch(b.branch) - isMainBranch(a.branch);
	});

	if(usable.length >= 2) {
		var sameCommit = usable.every(function sameAsFirst(worktree) { return worktree.commit == usable[0].commit; });
		console.log("Compare them with:");
		console.log("  " + self + " " + usable.map(function quotePath(worktree) { return quote(worktree.path); }).join(" ") + " --runs=2");
		if(sameCommit) console.log("\n(They are on the same commit, so this shows how much the numbers vary between runs)");
	}
	else {
		var current = usable[0] || worktrees[0];
		console.log("There is only one worktree with the performance tests. Run the tests in it with:");
		console.log("  " + self + " " + quote(current.path));
		console.log("\nOr make a worktree with another branch to compare with, eg:");
		console.log("  git worktree add " + quote(path.join(path.dirname(current.path), path.basename(current.path) + "-main")) + " main");
	}

	console.log("\nTo compare reports already saved in perflog/: node " + path.relative(process.cwd(), path.join(__dirname, "perflog-compare.js")));
}

function listWorktrees(repoRoot) {
	var result = childProcess.spawnSync("git", ["worktree", "list", "--porcelain"], {cwd: repoRoot, encoding: "utf8"});
	if(result.status != 0) return [];

	var worktrees = [];
	var current = null;
	result.stdout.split("\n").forEach(function parseLine(line) {
		if(line.indexOf("worktree ") == 0) {
			current = {path: line.slice(9), commit: "", branch: ""};
			worktrees.push(current);
		}
		else if(current && line.indexOf("HEAD ") == 0) current.commit = line.slice(5);
		else if(current && line.indexOf("branch ") == 0) current.branch = line.slice(7).replace("refs/heads/", "");
		else if(current && line == "bare") current.bare = true;
	});

	return worktrees.filter(function notBare(worktree) { return !worktree.bare; });
}

function isMainBranch(branch) {
	return (branch == "main" || branch == "master") ? 1 : 0;
}

function quote(str) {
	return /^[a-zA-Z0-9_\/.@:+-]+$/.test(str) ? str : "'" + str.replace(/'/g, "'\\''") + "'";
}
