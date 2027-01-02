/*

	Random editing by one or more clients, with random network delays, looking for errors, clients that
	end up with different text, stale rendering and broken undo. The same seed always does the same thing.

	node headless-client/fuzz.js --profile typing --seed 1 --runs 100 --out /tmp/fuzz
	node headless-client/fuzz.js --list

	Each new kind of failure is shrunk to as few commands as possible and written to the out folder
	as a script for drive.js.

*/

if(!process.execArgv.includes("--experimental-vm-modules")) {
	var child_process = require('child_process');
	var args = ["--experimental-vm-modules", "--no-warnings"].concat(process.execArgv).concat(process.argv.slice(1));
	var result = child_process.spawnSync(process.execPath, args, {stdio: "inherit"});
	process.exit(result.status === null ? 1 : result.status);
}

var fs = require("fs");
var path = require("path");
var createRunner = require("./script.js");
var getArg = require("../shared/getArg.js");

var write = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.error = function quiet() {};

var FILE = "/home/ltest1/fuzz.txt";
var CONTENT = "abc def\n\tindented line\n{\n\tnested {\n\t}\n}\nlast";

var JAVASCRIPT = "function foo(a, b) {\n\tvar x = 1;\n\tif(x) {\n\t\tbar(\"text\");\n\t}\n}\n\nfunction bar(s) {\n\t/* comment */\n\tvar y = 2;\n}\n";
var JAVASCRIPT_TOKENS = ["{", "}", "(", ")", "\"", "'", "/*", "*/", "//", "a", "xyz", " ", "var z = 3;", "function inner() {", "=", "[", "]", ";", "if(q) "];
var HTML = "<html>\n<body>\n\t<div class=\"a\">\n\t\t<p>Hello</p>\n\t</div>\n\t<script>\n\t\tfunction foo() {\n\t\t\treturn 1;\n\t\t}\n\t</script>\n</body>\n</html>\n";
var HTML_TOKENS = ["<", ">", "/", "<div>", "</div>", "<!--", "-->", "\"", "a", "text", " ", "=", "<br>", "&"];
var SVG = "<svg viewBox=\"0 0 10 10\">\n\t<g fill=\"red\">\n\t\t<path d=\"M0 0\"/>\n\t\t<text>abc</text>\n\t</g>\n</svg>\n";

/*
	Each client types characters of its own, so that we can tell who wrote what.
	weights: how often an action is picked
	everyStep: run the checks after each action, so that the failure is where it happens
	file, content, tokens: another file than FILE, and what to type in it
*/
var PROFILES = {
	// Only moves the caret and selects, in files with and without automatic indentation
	selection: {clients: ["ada"], weights: {arrows: 6, select: 10, click: 4, shiftClick: 4, drag: 3}, checks: ["sane", "selection characters"], everyStep: true},
	selectionHtml: {clients: ["ada"], file: "/home/ltest1/fuzz.htm", content: "<table>\n\t<tr>\n\t\t<td>Row1</td>\n\t\t<td>Row 2!!</td>\n\t</tr>\n</table>\n\n<p>end</p>", weights: {arrows: 6, select: 10, click: 4, shiftClick: 4, drag: 3}, checks: ["sane", "selection characters"], everyStep: true},
	// Editing code: what the parsers know about the file has to be updated correctly
	javascript: {clients: ["ada"], file: "/home/ltest1/fuzz.js", content: JAVASCRIPT, tokens: JAVASCRIPT_TOKENS, weights: {type: 10, enter: 4, backspace: 4, "delete": 2, arrows: 6, click: 5}, checks: ["sane", "parsed"], everyStep: true},
	javascriptPaste: {clients: ["ada"], file: "/home/ltest1/fuzz.js", content: JAVASCRIPT, tokens: JAVASCRIPT_TOKENS, weights: {type: 5, enter: 2, drag: 4, clipboard: 6, undo: 4, click: 5}, checks: ["sane", "parsed", "rendered"], everyStep: true},
	// Large files are not parsed again after each character
	javascriptLarge: {clients: ["ada"], file: "/home/ltest1/fuzz.js", content: JAVASCRIPT + new Array(120).join("function filler() {\n\tvar x = \"some text\"; // Comment\n\treturn x + 1000000;\n}\n"), tokens: JAVASCRIPT_TOKENS, weights: {type: 10, enter: 4, backspace: 4, "delete": 2, arrows: 6, click: 5}, checks: ["sane", "parsed"], everyStep: true},
	html: {clients: ["ada"], file: "/home/ltest1/fuzz.htm", content: HTML, tokens: HTML_TOKENS, weights: {type: 10, enter: 4, backspace: 4, "delete": 2, arrows: 6, click: 5}, checks: ["sane", "parsed"], everyStep: true},
	svg: {clients: ["ada"], file: "/home/ltest1/fuzz.svg", content: SVG, tokens: HTML_TOKENS, weights: {type: 10, enter: 4, backspace: 4, "delete": 2, arrows: 6, click: 5}, checks: ["sane", "parsed", "rendered"], everyStep: true},
	single: {clients: ["ada"], weights: {type: 10, enter: 3, backspace: 4, "delete": 2, arrows: 6, select: 3, click: 3, drag: 2, clipboard: 3, undo: 3}, checks: ["sane", "rendered"]},
	singleUndo: {clients: ["ada"], weights: {type: 10, enter: 3, backspace: 4, "delete": 2, arrows: 4, select: 3, click: 3, clipboard: 3}, checks: ["sane"], final: ["check undoredo ada"]},
	unicode: {clients: ["ada"], unicode: true, weights: {type: 10, enter: 2, backspace: 4, "delete": 3, arrows: 6, select: 3, click: 4, clipboard: 3, undo: 2}, checks: ["sane", "rendered"]},
	typing: {clients: ["ada", "bob"], network: true, weights: {type: 10, click: 3, arrows: 2}, checks: ["converged", "sane"]},
	lines: {clients: ["ada", "bob"], network: true, weights: {type: 10, enter: 4, backspace: 3, "delete": 2, click: 3, arrows: 2}, checks: ["converged", "sane"]},
	collab: {clients: ["ada", "bob"], network: true, weights: {type: 10, enter: 3, backspace: 3, "delete": 2, arrows: 3, select: 2, click: 3, drag: 2, clipboard: 3, undo: 3}, checks: ["converged", "sane", "rendered"]},
	three: {clients: ["ada", "bob", "carl"], network: true, weights: {type: 10, enter: 2, backspace: 2, click: 3}, checks: ["converged", "sane"]},
	// "Turns": each change is delivered before the next one, so only one client at a time changes the file
	turns: {clients: ["ada", "bob"], weights: {type: 10, enter: 3, backspace: 3, "delete": 2, arrows: 3, click: 3}, checks: ["converged", "sane", "rendered"]},
	turnsSelect: {clients: ["ada", "bob"], weights: {type: 10, enter: 3, backspace: 2, arrows: 3, select: 3, click: 3, drag: 3, clipboard: 4}, checks: ["converged", "sane", "rendered"]},
	ownundoTurns: {clients: ["ada", "bob"], weights: {type: 10, enter: 2, click: 4}, checks: ["converged"], final: ["check ownundo ada \"A-Z\""]},
	ownundo: {clients: ["ada", "bob"], network: true, weights: {type: 10, enter: 2, click: 4}, checks: ["converged"], final: ["check ownundo ada \"A-Z\""]},
	undoInSync: {clients: ["ada", "bob"], weights: {type: 10, enter: 2, backspace: 2, click: 3, undo: 5}, checks: ["converged", "sane"]},
	join: {clients: ["ada", "bob"], join: true, weights: {type: 10, enter: 2, backspace: 2, click: 3}, checks: ["converged", "sane"]},
	reconnect: {clients: ["ada", "bob"], disconnect: true, weights: {type: 10, enter: 2, backspace: 2, click: 3}, checks: ["converged", "sane"]}
};

var ALPHABETS = {ada: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", bob: "0123456789", carl: "?!%&/=+*"};

function randomGenerator(seed) {
	// mulberry32
	var state = seed >>> 0;
	function random() {
		state = (state + 0x6D2B79F5) >>> 0;
		var t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}
	random.int = function int(max) { return Math.floor(random() * max); };
	random.pick = function pick(list) { return list[random.int(list.length)]; };
	return random;
}

function generate(profileName, seed) {
	var profile = PROFILES[profileName];
	var random = randomGenerator(seed);
	var clients = profile.clients.slice();
	var file = profile.file || FILE;
	var header = ["clients " + clients.join(" "), "file " + file + " " + JSON.stringify(profile.content || CONTENT), "open " + file, "dismiss"];
	var body = [];
	var bag = [];
	Object.keys(profile.weights).forEach(function fill(name) {
		for (var i=0; i<profile.weights[name]; i++) bag.push(name);
	});

	function position() {
		return random.int(8) + " " + random.int(12);
	}

	function text(client) {
		if(profile.tokens) return random.pick(profile.tokens);
		var alphabet = ALPHABETS[client] || "xyz";
		var str = "";
		var length = 1 + random.int(3);
		for (var i=0; i<length; i++) {
			if(profile.unicode && random() < 0.5) str += random.pick(["😀", "é", "e\u0301", "漢", "\u200d", "👨‍👩‍👧", "\t", "{", "}", "\"", " "]);
			else str += random() < 0.1 && profileName.indexOf("ownundo") != 0 ? random.pick(["{", "}", "(", "\"", " "]) : alphabet.charAt(random.int(alphabet.length));
		}
		return str;
	}

	function act(client) {
		var action = random.pick(bag);
		if(action == "type") body.push(client + " type " + JSON.stringify(text(client)));
		else if(action == "enter") body.push(client + " key enter");
		else if(action == "backspace") body.push(client + " key backspace");
		else if(action == "delete") body.push(client + " key delete");
		else if(action == "arrows") body.push(client + " key " + random.pick(["left", "right", "up", "down", "home", "end"]) + " " + (1 + random.int(3)));
		else if(action == "select") body.push(client + " key shift+" + random.pick(["left", "right", "up", "down"]) + " " + (1 + random.int(4)));
		else if(action == "click") body.push(client + " click " + position());
		else if(action == "shiftClick") body.push(client + " click " + position() + " shift");
		else if(action == "doubleClick") body.push(client + " doubleclick " + position());
		else if(action == "drag") body.push(client + " drag " + position() + " " + position());
		else if(action == "clipboard") body.push(client + " " + random.pick(["copy", "cut", "paste", "paste " + JSON.stringify(text(client) + "\n" + text(client))]));
		else if(action == "undo") body.push(client + " key " + random.pick(["ctrl+z", "ctrl+z", "ctrl+y"]));
	}

	var steps = 8 + random.int(40);
	if(profile.network) body.push("net manual");
	var joined = false;
	for (var step=0; step<steps; step++) {
		var client = random.pick(clients);
		if(profile.network && random() < 0.4) body.push("net " + random.pick(["up", "down"]) + " " + random.pick(clients) + " " + (1 + random.int(4)));
		else act(client);

		if(profile.join && !joined && random() < 0.08) {
			joined = true;
			body.push("join carl", "dismiss", "carl open " + FILE, "check converged");
			clients.push("carl");
		}
		if(profile.disconnect && random() < 0.06) {
			body.push(random.pick(clients) + " disconnect", "advance 10000", "net flush", "dismiss");
		}
		if(profile.everyStep || random() < 0.08) {
			profile.checks.forEach(function addCheck(check) { body.push("check " + check); });
			if(!profile.everyStep) body.push("dismiss");
		}
	}
	profile.checks.forEach(function addCheck(check) { body.push("check " + check); });
	(profile.final || []).forEach(function addFinal(line) { body.push(line); });

	if(profile.clients.length == 1 && !profile.join) {
		// Written like a person would write it for one client
		header.shift();
		body = body.map(function removeName(line) { return line.replace(/^ada /, "").replace(/^(check undoredo) ada$/, "$1"); });
	}
	return {header: header, body: body};
}

function signature(failure) {
	var message = failure.message.split("\n")[0];
	message = message.replace(/"(?:[^"\\]|\\.)*"/g, "S").replace(/\/home\/\S+/g, "F").replace(/\d+/g, "N").replace(/\{[\s\S]*$/, "{…}").slice(0, 160);
	var frame = (failure.stack || "").split("\n").map(function get(line) {
		var match = line.match(/at (\S+) \(?(client\/[^:]+)/);
		return match ? match[1] + "@" + match[2] : null;
	}).filter(Boolean)[0];
	if(failure.kind == "check") return message.split(":").slice(0, /^(insane|parsed)/.test(message) ? 2 : 1).join(":").replace(/ is .*/, "");
	return message + (frame ? " | " + frame : "");
}

function execute(script, callback) {
	var runner = createRunner({print: function ignore() {}});
	runner.run(script.header.concat(script.body), function done(err, failure) {
		if(err) failure = {kind: "error", message: "fuzzer/driver problem: " + err.message, stack: err.stack, command: ""};
		setImmediate(function next() { callback(failure); });
	});
}

function shrink(script, wanted, callback) {
	// Remove chunks of commands while the same failure still happens (delta debugging)
	var body = script.body;
	var chunk = Math.ceil(body.length / 2);
	var index = 0;
	var removedSomething = false;
	var attempts = 0;

	(function tryNext() {
		if(attempts > 600) return callback({header: script.header, body: body});
		if(index >= body.length) {
			if(chunk == 1 && !removedSomething) return callback({header: script.header, body: body});
			if(chunk > 1) chunk = Math.ceil(chunk / 2);
			index = 0;
			removedSomething = false;
		}
		var candidate = body.slice(0, index).concat(body.slice(index + chunk));
		attempts++;
		execute({header: script.header, body: candidate}, function ran(failure) {
			if(failure && signature(failure) == wanted) {
				body = candidate;
				removedSomething = true;
			}
			else index += chunk;
			tryNext();
		});
	})();
}

function main() {
	if(process.argv.indexOf("--list") != -1) {
		write(Object.keys(PROFILES).join("\n") + "\n");
		return;
	}
	var profileName = getArg(["p", "profile"]) || "collab";
	if(!PROFILES[profileName]) {
		write("Unknown profile: " + profileName + " (see --list)\n");
		process.exit(2);
	}
	var firstSeed = Number(getArg(["s", "seed"]) || 1);
	var runs = Number(getArg(["n", "runs"]) || 100);
	var out = path.resolve(getArg(["o", "out"]) || path.join(require("os").tmpdir(), "editor-fuzz"));
	fs.mkdirSync(out, {recursive: true});

	var found = {};
	var failed = 0;
	var done = 0;
	var started = Date.now();

	(function next() {
		if(done == runs) {
			write(profileName + ": " + runs + " runs, " + failed + " failed, " + Object.keys(found).length + " different failures, " + Math.round((Date.now()-started)/1000) + "s\n");
			Object.keys(found).forEach(function report(sig) { write("  " + found[sig].count + "x " + sig + "  (" + found[sig].file + ")\n"); });
			process.exit(0);
		}
		var seed = firstSeed + done++;
		var script = generate(profileName, seed);
		execute(script, function ran(failure) {
			if(!failure) return next();
			failed++;
			var sig = signature(failure);
			if(found[sig]) {
				found[sig].count++;
				return next();
			}
			var file = path.join(out, profileName + "-" + seed + ".txt");
			found[sig] = {count: 1, file: file};
			write("seed " + seed + ": " + sig + "\n");
			shrink(script, sig, function shrunk(small) {
				execute(small, function again(last) {
					var comment = ["# " + profileName + " seed " + seed, "# " + sig].concat(((last || failure).message).split("\n").map(function c(l) { return "# " + l; }));
					var stack = ((last || failure).stack || "").split("\n").filter(function inEditor(l) { return l.indexOf("client/") != -1; }).slice(0, 6).map(function c(l) { return "# " + l.trim(); });
					fs.writeFileSync(file, comment.concat(stack, small.header, small.body).join("\n") + "\n");
					next();
				});
			});
		});
	})();
}

process.on("uncaughtException", function uncaught(err) {
	write("Uncaught in the fuzzer: " + (err && err.stack || err) + "\n");
	process.exit(1);
});

main();
