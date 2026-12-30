/*
	Compare performance reports in perflog/ (saved by client/tests/performance.js)

	List the reports:
	node dev-scripts/perflog-compare.js

	Compare reports (the first one is the baseline):
	node dev-scripts/perflog-compare.js 1 3
	node dev-scripts/perflog-compare.js main@ no-grid
	node dev-scripts/perflog-compare.js perflog/2026-12-30T01-27-01-313Z_main@18.0.0-419-g3114fec2.json latest

	A report can be given as:
	  a number from the list, latest (the newest), latest-1 (the one before), a file path,
	  or a word that is in the file name, version or device alias (the newest matching report is used)

	Options:
	--only=core_,render_logic  Only benchmarks with names containing any of these words
	--sort=ratio               Sort by the ratio of the last report (default: in the order they were run)
	--groups                   Only show the summary per group
	--dir=path                 Folder with the reports (default: perflog/ in this checkout)

	Only compare reports from the same machine and the same browser/headless client,
	otherwise you compare the machines and not the code. The script warns when they differ.
*/

"use strict";

var fs = require("fs");
var path = require("path");

var args = parseArgs(process.argv.slice(2));
var dir = path.resolve(args.dir || path.join(__dirname, "..", "perflog"));
var reports = loadReports(dir);

if(reports.length == 0) {
	console.log("No reports in " + dir + "\nRun the performance tests first, see client/tests/performance.js");
	process.exit(0);
}

if(args._.length == 0) {
	listReports(reports);
	process.exit(0);
}

var selected = args._.map(findReport);

if(selected.length < 2) {
	console.log("Give at least two reports to compare. The reports:\n");
	listReports(reports);
	process.exit(1);
}

compareReports(selected);


function loadReports(dir) {
	if(!fs.existsSync(dir)) return [];

	var list = [];
	fs.readdirSync(dir).forEach(function readReport(name) {
		if(path.extname(name) != ".json") return;
		var filePath = path.join(dir, name);
		var report = parseJson(fs.readFileSync(filePath, "utf8"));
		if(!report || !Array.isArray(report.results)) {
			console.warn("Skipping " + filePath + " (not a performance report)");
			return;
		}
		report.fileName = name;
		report.filePath = filePath;
		list.push(report);
	});

	// Sort by the time the server saved it (the clocks of the client machines can be wrong)
	list.sort(function bySaved(a, b) {
		return savedTime(a) - savedTime(b);
	});

	list.forEach(function number(report, i) {
		report.nr = i + 1;
	});

	return list;
}

function savedTime(report) {
	var time = Date.parse(report.saved || report.date || "");
	return isNaN(time) ? 0 : time;
}

function findReport(arg) {
	var report;

	if(/^\d+$/.test(arg)) {
		report = reports[parseInt(arg, 10) - 1];
	}
	else if(arg == "latest") {
		report = reports[reports.length - 1];
	}
	else if(/^latest-\d+$/.test(arg)) {
		report = reports[reports.length - 1 - parseInt(arg.slice(7), 10)];
	}
	else if(fs.existsSync(arg) && fs.statSync(arg).isFile()) {
		var fileName = path.basename(arg);
		report = reports.filter(function sameFile(r) { return path.resolve(r.filePath) == path.resolve(arg); })[0];
		if(!report) {
			report = parseJson(fs.readFileSync(arg, "utf8"));
			if(!report || !Array.isArray(report.results)) fail(arg + " is not a performance report");
			report.fileName = fileName;
			report.filePath = arg;
			report.nr = "-";
		}
	}
	else {
		// The newest report with the word in the file name, version or device alias
		var matching = reports.filter(function matches(r) {
			return r.fileName.indexOf(arg) != -1 || String(r.version).indexOf(arg) != -1 || deviceAlias(r).indexOf(arg) != -1;
		});
		report = matching[matching.length - 1];
		if(matching.length > 1) console.log("Note: " + matching.length + " reports match \"" + arg + "\", using the newest: " + report.nr + " " + report.fileName);
	}

	if(!report) fail("Did not find a report for \"" + arg + "\". Run without arguments to list the reports.");

	return report;
}

function listReports(reports) {
	var rows = reports.map(function reportRow(r) {
		var invalid = r.results.filter(function isInvalid(x) { return x.invalid; }).length;
		return [
			String(r.nr),
			shortDate(r.saved || r.date),
			String(r.version),
			environment(r),
			r.results.length + (invalid ? " (" + invalid + " invalid)" : ""),
			r.totalSeconds != undefined ? Math.round(r.totalSeconds) + "s" : ""
		];
	});
	printTable(["nr", "saved", "version", "environment", "benchmarks", "time"], rows);
	console.log("\nCompare with eg: node dev-scripts/perflog-compare.js " + (reports.length > 1 ? (reports.length - 1) + " " + reports.length : "1 2"));
}

function compareReports(selected) {
	var base = selected[0];

	console.log("Comparing (the first one is the baseline):\n");
	printTable(["", "nr", "saved", "version", "environment"], selected.map(function reportRow(r, i) {
		return [label(i), String(r.nr), shortDate(r.saved || r.date), String(r.version), environment(r)];
	}));
	console.log("");

	warnIfNotComparable(selected);

	var only = args.only ? String(args.only).split(",") : [];

	// Benchmark names in the order they were run (the order of the baseline, then any new ones)
	var names = [];
	selected.forEach(function collectNames(r) {
		r.results.forEach(function addName(result) {
			if(result.skipped) return;
			if(only.length > 0 && !only.some(function contains(word) { return result.name.indexOf(word) != -1; })) return;
			if(names.indexOf(result.name) == -1) names.push(result.name);
		});
	});

	if(names.length == 0) fail("No benchmarks to compare" + (only.length ? " (--only=" + args.only + ")" : ""));

	var byName = selected.map(function indexResults(r) {
		var map = {};
		r.results.forEach(function addResult(result) { map[result.name] = result; });
		return map;
	});

	var rows = [];
	var ratios = selected.map(function emptyList() { return []; }); // ratios[report] = [{name, ratio}]
	var notes = {lowPrecision: false, invalid: false, opsDiffer: false};

	names.forEach(function compareBenchmark(name) {
		var baseResult = byName[0][name];
		var row = {name: name, cells: [], sortRatio: null}; // The ratio of the last report, for --sort=ratio

		selected.forEach(function compareWithBase(r, i) {
			var result = byName[i][name];
			if(!usable(result)) {
				if(result && result.invalid) notes.invalid = true;
				row.cells.push(result && result.invalid ? "invalid" : "-");
				if(i > 0) row.cells.push("");
				return;
			}

			var mark = "";
			if(result.lowPrecision) { mark = " *"; notes.lowPrecision = true; }
			row.cells.push(result.medianMs.toFixed(2) + mark);

			if(i == 0) return;

			if(!usable(baseResult)) {
				row.cells.push("");
				return;
			}

			// Compare the time per operation, in case the reports did a different number of operations (eg. perfOps)
			if(result.ops != baseResult.ops) notes.opsDiffer = true;
			var ratio = perOp(result) / perOp(baseResult);
			ratios[i].push({name: name, ratio: ratio});
			row.cells.push(ratio.toFixed(2) + marker(ratio));
			if(i == selected.length - 1) row.sortRatio = ratio;
		});

		rows.push(row);
	});

	if(args.sort == "ratio") {
		// Rows without a ratio (missing or invalid in the last report) go last
		rows.sort(function byRatio(a, b) {
			if(a.sortRatio == null && b.sortRatio == null) return 0;
			if(a.sortRatio == null) return 1;
			if(b.sortRatio == null) return -1;
			return a.sortRatio - b.sortRatio;
		});
	}

	var header = ["benchmark (median ms)"];
	selected.forEach(function addHeader(r, i) {
		header.push(label(i));
		if(i > 0) header.push(label(i) + "/" + label(0));
	});

	if(!args.groups) {
		printTable(header, rows.map(function rowCells(row) { return [row.name].concat(row.cells); }), true);
		console.log("");
	}

	printGroups(selected, ratios);
	printMemory(selected, byName, names);

	console.log("");
	console.log("Ratio < 1 means faster than " + label(0) + ". ++ more than 25% faster, + 10-25% faster, - 10-25% slower, -- more than 25% slower");
	if(notes.opsDiffer) console.log("Some benchmarks did a different number of operations, the ratios compare the time per operation");
	if(notes.lowPrecision) console.log("* = too short to be measured precisely with that timer (eg. Firefox), don't trust small differences");
	if(notes.invalid) console.log("invalid = the benchmark did not do what it should (see the report), not compared");
	console.log("Differences under ~10-15% in short benchmarks are often noise. Compare several runs to be sure.");
}

function printGroups(selected, ratios) {
	/*
		Geometric mean of the ratios in each group of benchmarks (the part of the name before the first _, and core_, render_logic_)
	*/
	if(selected.length < 2) return;

	var groupNames = [];
	ratios.forEach(function eachReport(list) {
		list.forEach(function eachRatio(item) {
			var group = groupOf(item.name);
			if(groupNames.indexOf(group) == -1) groupNames.push(group);
		});
	});

	var header = ["group (geometric mean of ratios)"];
	selected.forEach(function addHeader(r, i) {
		if(i > 0) header.push(label(i) + "/" + label(0));
	});

	var rows = groupNames.map(function groupRow(group) {
		var row = [group];
		ratios.forEach(function eachReport(list, i) {
			if(i == 0) return;
			var values = list.filter(function inGroup(item) { return groupOf(item.name) == group; }).map(function value(item) { return item.ratio; });
			row.push(values.length ? geometricMean(values).toFixed(2) + marker(geometricMean(values)) + " (" + values.length + ")" : "-");
		});
		return row;
	});

	var all = ["ALL"];
	ratios.forEach(function eachReport(list, i) {
		if(i == 0) return;
		var values = list.map(function value(item) { return item.ratio; });
		all.push(values.length ? geometricMean(values).toFixed(2) + marker(geometricMean(values)) + " (" + values.length + ")" : "-");
	});
	rows.push(all);

	printTable(header, rows, true);
}

function printMemory(selected, byName, names) {
	var memoryNames = names.filter(function hasMemory(name) {
		return byName.some(function inReport(map) { return map[name] && map[name].memoryMB != undefined; });
	});
	if(memoryNames.length == 0) return;

	console.log("");
	var header = ["memory used by an opened file (MB)"];
	selected.forEach(function addHeader(r, i) {
		header.push(label(i));
		if(i > 0) header.push(label(i) + "/" + label(0));
	});

	var rows = memoryNames.map(function memoryRow(name) {
		var row = [name];
		var base = byName[0][name] && byName[0][name].memoryMB;
		selected.forEach(function eachReport(r, i) {
			var value = byName[i][name] && byName[i][name].memoryMB;
			row.push(value == undefined ? "-" : value.toFixed(2));
			if(i > 0) row.push((value != undefined && base > 0) ? (value / base).toFixed(2) + marker(value / base) : "");
		});
		return row;
	});

	printTable(header, rows, true);
}

function warnIfNotComparable(selected) {
	var warnings = [];
	var base = selected[0];

	selected.forEach(function checkReport(r, i) {
		if(String(r.version).indexOf("-dirty") != -1 || String(r.version).indexOf("+modified") != -1) {
			warnings.push(label(i) + " was made with uncommitted changes (" + r.version + "), so it can't be traced back to a commit");
		}

		if(r.connectedClients > 1) warnings.push(label(i) + " had " + r.connectedClients + " clients connected (collaboration mode), the results are not valid");

		if(i == 0) return;

		if(environment(r) != environment(base)) {
			warnings.push(label(i) + " was run in another environment (" + environment(r) + ") than " + label(0) + " (" + environment(base) + "). You are comparing machines/browsers, not only code");
		}
		else if(r.userAgent != base.userAgent) {
			warnings.push(label(i) + " has another user agent than " + label(0) + " (browser/version changed?)");
		}

		if(canvasSize(r) != canvasSize(base)) {
			warnings.push(label(i) + " had another canvas size (" + canvasSize(r) + ") than " + label(0) + " (" + canvasSize(base) + "), which affects the render and key benchmarks");
		}

		["devMode", "rounds", "opsFactor"].forEach(function checkSetting(setting) {
			if(r[setting] != base[setting]) warnings.push(label(i) + " used " + setting + "=" + r[setting] + " but " + label(0) + " used " + setting + "=" + base[setting]);
		});

		if(r.timerResolutionMs != base.timerResolutionMs && (r.timerResolutionMs >= 0.1 || base.timerResolutionMs >= 0.1)) {
			warnings.push(label(i) + " had timer resolution " + r.timerResolutionMs + " ms, " + label(0) + " had " + base.timerResolutionMs + " ms");
		}
	});

	if(warnings.length == 0) return;

	console.log("Warnings:");
	warnings.forEach(function showWarning(warning) {
		console.log("  - " + warning);
	});
	console.log("");
}

function environment(r) {
	// Where the client code ran, eg. "headless darwin 4 cpu (Intel i5-5257U)" or "browser FF@kontorsdator Firefox 153"
	var machine = r.clientMachine || {};
	var parts = [r.displayMode || "?"];
	if(machine.deviceAlias && machine.deviceAlias != r.displayMode) parts.push(machine.deviceAlias);
	var browser = browserName(r.userAgent);
	if(browser) parts.push(browser);
	if(machine.platform) parts.push(machine.platform);
	if(machine.hardwareConcurrency) parts.push(machine.hardwareConcurrency + " cpu");
	if(machine.cpuModel) parts.push("(" + machine.cpuModel.replace(/\(R\)|\(TM\)|CPU|@.*/g, "").replace(/\s+/g, " ").trim() + ")");
	return parts.join(" ");
}

function deviceAlias(r) {
	return (r.clientMachine && r.clientMachine.deviceAlias) || "";
}

function browserName(userAgent) {
	if(!userAgent || userAgent == "headless") return "";
	var match = userAgent.match(/(Firefox|Edg|OPR|Chrome|Safari)\/(\d+)/);
	if(!match) return userAgent.slice(0, 30);
	var names = {Edg: "Edge", OPR: "Opera"};
	return (names[match[1]] || match[1]) + " " + match[2];
}

function canvasSize(r) {
	var machine = r.clientMachine || {};
	if(!machine.canvasWidth) return "?";
	return machine.canvasWidth + "x" + machine.canvasHeight;
}

function usable(result) {
	return result && !result.skipped && !result.invalid && typeof result.medianMs == "number";
}

function perOp(result) {
	return result.medianMs / (result.ops || 1);
}

function groupOf(name) {
	if(name.indexOf("render_logic_") == 0) return "render_logic";
	if(name.indexOf("render_scroll_") == 0) return "render";
	return name.split("_")[0];
}

function label(i) {
	return String.fromCharCode(65 + i); // A, B, C ...
}

function marker(ratio) {
	if(ratio < 0.75) return " ++";
	if(ratio < 0.9) return " +";
	if(ratio > 1.33) return " --";
	if(ratio > 1.1) return " -";
	return "";
}

function geometricMean(list) {
	var sum = 0;
	list.forEach(function addLog(value) { sum += Math.log(value); });
	return Math.exp(sum / list.length);
}

function shortDate(iso) {
	if(!iso) return "?";
	return String(iso).replace("T", " ").slice(0, 16);
}

function printTable(header, rows, alignRight) {
	// The first column is left aligned, the others right aligned if alignRight
	var widths = header.map(function columnWidth(title, col) {
		var width = String(title).length;
		rows.forEach(function rowWidth(row) {
			if(row[col] != undefined && String(row[col]).length > width) width = String(row[col]).length;
		});
		return width;
	});

	function line(cells) {
		return cells.map(function pad(cell, col) {
			cell = cell == undefined ? "" : String(cell);
			if(alignRight && col > 0) return padLeft(cell, widths[col]);
			return padRight(cell, widths[col]);
		}).join("  ").replace(/\s+$/, "");
	}

	console.log(line(header));
	console.log(widths.map(function dashes(width) { return repeat("-", width); }).join("  "));
	rows.forEach(function printRow(row) {
		console.log(line(row));
	});
}

function parseArgs(argv) {
	var parsed = {_: []};
	argv.forEach(function parseArg(arg) {
		if(arg.slice(0, 2) == "--") {
			var eq = arg.indexOf("=");
			if(eq == -1) parsed[arg.slice(2)] = true;
			else parsed[arg.slice(2, eq)] = arg.slice(eq + 1);
		}
		else {
			parsed._.push(arg);
		}
	});
	return parsed;
}

function parseJson(text) {
	try {
		return JSON.parse(text);
	}
	catch(err) {
		return null;
	}
}

function fail(message) {
	console.error(message);
	process.exit(1);
}

function padRight(str, len) {
	while(str.length < len) str += " ";
	return str;
}

function padLeft(str, len) {
	while(str.length < len) str = " " + str;
	return str;
}

function repeat(str, times) {
	var out = "";
	for (var i=0; i<times; i++) out += str;
	return out;
}
