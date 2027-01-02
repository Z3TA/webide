/*

	The script language of drive.js. Each line is a command, see COMMANDS below (or node headless-client/drive.js --help).

		file ~/a.js <<END
		function foo() {
		}
		END
		open ~/a.js
		click 0 9
		type "bar"
		expect js EDITOR.currentFile.parsed.functions[0].name => "barfoo"

	- Strings are JSON ("a\nb"). Words without spaces don't need quotes. <<END as the last word takes the lines until END.
	- Code (eval, print, expect js) is the rest of the line, without quotes around it.
	- ~/ is the home directory of the user.
	- Rows and columns start at 0 (but screen dumps show the line numbers, that start at 1).
	- # starts a comment line.
	- With several editors, commands for an editor start with its name: "ada type "hi"". See the command clients.

	After each command, time passes until everything that it started has finished. After "net hold", "net latency" or "disk delay",
	time only passes with "advance" and "settle", so that things can be done while something is slow. "auto" goes back.

	### Bugs

	A script for a bug says what should happen. The line that fails because of the bug is followed by how it fails now:

		key right
		expect js EDITOR.currentFile.caret.col => 7
		!! 8

	For "expect js", "expect text" etc it's the value it has now, exactly. For other commands (and "expect sane" etc) it's a part of the error
	message, or HANG. Results:

		BUG      it failed on that line, in that way
		FIXED    nothing failed
		BROKEN   something else failed: the script or the editor has changed

	FIXED has to mean something, so there has to be an expect on, or after, the line that fails.

*/

var fs = require("fs");
var path = require("path");
var createSession = require("./session.js");
var checks = require("./checks.js");
var screen = require("./screen.js");

var ROOT = path.join(__dirname, "..");

/*
	name: [arguments, description, function(context, args, callback)]
	A ? after an argument: it can be left out. The argument "code" is the rest of the line.
	context: {session, client, script}. callback(err, result): result.problem (string) or {actual, expected} if an expectation failed
*/
var COMMANDS = {
	// The world. These come before the commands for the editors
	"machine real": ["", "Real disk, programs and time, for things that need hg, git, a terminal ... (runs in the test container if npm modules are missing)", null],
	"machine npm": ["", "Runs in the test container if npm modules are missing, eg. for character encodings", null],
	clients: ["name ...", "Several editors, logged in as the same user", null],

	file: ["path content", "Writes a file to the disk of the server, like another program would do", function file(context, args, callback) {
		context.session.machine.disk.writeFile(args[0], args[1] || "");
		callback(null);
	}],
	generate: ["path count text", "Adds a text many times to the end of a file. %d in it is the number (from 1)", function generate(context, args, callback) {
		var disk = context.session.machine.disk;
		var parts = [disk.readFile(args[0]) || ""];
		for (var i=1; i<=number(args[1]); i++) parts.push(args[2].replace(/%d/g, i));
		disk.writeFile(args[0], parts.join(""));
		callback(null);
	}],
	copyfile: ["repositoryPath path", "Copies a file in this repository, eg. client/UTIL.js, to the disk of the server", function copyfile(context, args, callback) {
		context.session.machine.disk.writeFile(args[1], fs.readFileSync(path.join(ROOT, args[0])));
		callback(null);
	}],
	"disk delay": ["path ms", "Operations on everything that starts with this path are slow", function diskDelay(context, args, callback) {
		context.session.machine.disk.setDelay(args[0], number(args[1]));
		context.script.isManual = true;
		callback(null);
	}],
	"disk error": ["path code", "Operations on everything that starts with this path fail, eg. EACCES or ENOSPC. \"none\": they work again", function diskError(context, args, callback) {
		context.session.machine.disk.setError(args[0], args[1] == "none" ? null : args[1]);
		callback(null);
	}],

	// Time and network
	advance: ["ms", "Time passes", function advance(context, args, callback) { context.session.passTime(number(args[0]), callback); }],
	settle: ["", "Time passes until everything has finished", function settle(context, args, callback) { context.session.settle(callback); }],
	auto: ["", "Everything is delivered, and after this time passes after each command", function auto(context, args, callback) {
		context.script.isManual = false;
		context.session.network.latency = 1;
		context.session.network.release();
		context.session.settle(callback);
	}],
	"net latency": ["ms", "Messages take this long in each direction", function netLatency(context, args, callback) {
		context.session.network.latency = number(args[0]);
		context.script.isManual = true;
		callback(null);
	}],
	"net hold": ["", "Messages are only delivered by net up, net down and auto", function netHold(context, args, callback) {
		context.session.network.isHeld = true;
		context.script.isManual = true;
		callback(null);
	}],
	"net up": ["client? count?", "The server gets the oldest messages from the editor", function netUp(context, args, callback) { deliver(context, "up", args, callback); }],
	"net down": ["client? count?", "The editor gets the oldest messages from the server", function netDown(context, args, callback) { deliver(context, "down", args, callback); }],
	join: ["name", "One more editor is opened", function join(context, args, callback) { context.session.addClient(args[0], function joined(err) { callback(err); }); }],
	dismiss: ["", "Presses OK on all \"bob joined your session\" etc", function dismiss(context, args, callback) {
		var clients = context.session.clients.slice();
		(function next() {
			var client = clients.filter(hasNotice)[0];
			if(!client) return callback(null);
			client.user.press("OK", function pressed(err) {
				if(err) return callback(err);
				context.session.passTime(20, next);
			});
		})();
		function hasNotice(client) { return client.context.EDITOR.openDialogs.some(function isNotice(dialog) { return dialog.code == "COLLABORATION_NOTICE"; }); }
	}],

	// The user
	open: ["path", "Opens a file (in all editors, if the line does not start with a name)", forEditor(function open(context, args, callback) { context.client.user.open(args[0], callback); }, true)],
	type: ["text", "Types a text. \\n is enter and \\t is tab", forEditor(function type(context, args, callback) { context.client.user.type(args[0], callback); })],
	key: ["key times?", "left, shift+right, ctrl+a, enter, backspace, delete, tab, f5 ...", forEditor(function key(context, args, callback) { context.client.user.key(args[0], args[1] === undefined ? 1 : number(args[1]), callback); })],
	click: ["row col shift? ctrl?", "Clicks in the text", forEditor(function click(context, args, callback) { clickInText(context, args, 1, callback); })],
	doubleclick: ["row col", "", forEditor(function doubleclick(context, args, callback) { clickInText(context, args, 2, callback); })],
	drag: ["row col toRow toCol", "Selects with the mouse", forEditor(function drag(context, args, callback) { context.client.user.drag(number(args[0]), number(args[1]), number(args[2]), number(args[3]), callback); })],
	wheel: ["steps", "Turns the mouse wheel (negative: up)", forEditor(function wheel(context, args, callback) { context.client.user.wheel(number(args[0]), callback); })],
	copy: ["", "", forEditor(function copy(context, args, callback) { context.client.user.clipboard("copy", callback); })],
	cut: ["", "", forEditor(function cut(context, args, callback) { context.client.user.clipboard("cut", callback); })],
	paste: ["text?", "Without a text: what was copied", forEditor(function paste(context, args, callback) { context.client.user.paste(args[0], callback); })],
	press: ["label", "Clicks on a button, or something else with this text. Dialogs first", forEditor(function press(context, args, callback) { context.client.user.press(args[0], callback); })],
	menu: ["label?", "Picks an entry in the window menu. Without a label: prints them", forEditor(function menu(context, args, callback) {
		if(args.length) return context.client.user.menu(args[0], callback);
		context.print(context.client.user.menuLabels().join(", "));
		callback(null);
	})],
	fill: ["input value", "Changes the value of an input field, found by id or class. Checkbox: on or off", forEditor(function fill(context, args, callback) { context.client.user.fill(args[0], args[1], callback); })],
	focus: ["input", "Clicks in an input field. Keys go there until something else is clicked", forEditor(function focus(context, args, callback) { context.client.user.focus(args[0], callback); })],
	resize: ["width height", "Changes the size of the window", forEditor(function resize(context, args, callback) { context.client.user.resize(number(args[0]), number(args[1]), callback); })],
	reload: ["", "F5", forEditor(function reload(context, args, callback) { context.session.reloadClient(context.client, function reloaded(err) { callback(err); }); })],
	disconnect: ["", "The connection is lost. The editor connects again after a few seconds", forEditor(function disconnect(context, args, callback) {
		context.session.network.disconnect(context.client.name);
		callback(null);
	})],
	"eval": ["code", "Runs code in the editor", forEditor(function evaluate(context, args, callback) { run(context, args[0]); callback(null); })],

	// Output
	print: ["code", "Prints the result of some code", forEditor(function print(context, args, callback) { context.print(JSON.stringify(run(context, args[0]))); callback(null); })],
	screen: ["styles?", "Prints what the editor shows: text, caret, selection and dialogs", forEditor(function printScreen(context, args, callback) { context.print(context.client.screen({styles: args[0] == "styles"})); callback(null); })],
	canvas: ["", "Prints what has been drawn", forEditor(function canvas(context, args, callback) { context.print(screen.canvasRows(context.client.context, context.client.view).join("\n")); callback(null); })],
	layout: ["region ...", "Prints the HTML elements in header, leftColumn, rightColumn, footer (default: all)", forEditor(function layout(context, args, callback) {
		context.print(screen.layoutScreen(context.client.editor.globalElements, args.length ? args : ["header", "leftColumn", "rightColumn", "footer"]));
		callback(null);
	})],
	messages: ["filter?", "Prints the messages to (=>) and from (<=) the server since the last time", function messages(context, args, callback) {
		context.print(context.session.network.log.splice(0).filter(function matches(m) { return !args[0] || m.text.indexOf(args[0]) != -1; }).map(function describe(m) {
			return m.client + " " + (m.text.length > 300 ? m.text.slice(0, 300) + "… (" + m.text.length + " characters)" : m.text);
		}).join("\n"));
		callback(null);
	}],
	serverlog: ["filter?", "Prints what the server has logged since the last time", function serverlog(context, args, callback) {
		context.print(context.session.machine.log.splice(0).filter(function matches(line) { return !args[0] || line.indexOf(args[0]) != -1; }).join("\n"));
		callback(null);
	}],

	// Expectations
	"expect js": ["code => json", "The result of some code", forEditor(function expectJs(context, args, callback) { callback(null, {actual: run(context, args[0]), expected: args[1]}); })],
	"expect text": ["text", "The text of the file", forEditor(function expectText(context, args, callback) { callback(null, {actual: currentFile(context).text, expected: args[0]}); })],
	"expect display": ["rows", "All rows, with one tab for each level of indentation that is shown", forEditor(function expectDisplay(context, args, callback) { callback(null, compareRows(displayedRows(currentFile(context)), args[0].split("\n"))); })],
	"expect selection": ["text", "The selected text", forEditor(function expectSelection(context, args, callback) { callback(null, {actual: currentFile(context).getSelectedText(), expected: args[0]}); })],
	"expect clipboard": ["text", "What was copied", forEditor(function expectClipboard(context, args, callback) { callback(null, {actual: context.client.clipboard, expected: args[0]}); })],
	"expect disk": ["path content", "A file on the disk of the server", function expectDisk(context, args, callback) { callback(null, {actual: context.session.machine.disk.readFile(args[0]), expected: args[1]}); }],
	"expect dialog": ["text", "A dialog with this in the text is open. \"\": no dialog at all", forEditor(function expectDialog(context, args, callback) {
		var open = context.client.context.EDITOR.openDialogs.map(function message(dialog) { return String(dialog.message); });
		var isAsExpected = args[0] == "" ? open.length == 0 : open.some(function contains(message) { return message.indexOf(args[0]) != -1; });
		callback(null, isAsExpected ? null : {problem: "open dialogs: " + JSON.stringify(open)});
	})],
	"expect converged": ["", "All editors have the same text", function expectConverged(context, args, callback) { callback(null, {problem: checks.converged(context.session.clients)}); }],
	"expect sane": ["", "Caret, selection and row index are valid", forEditor(function expectSane(context, args, callback) { callback(null, {problem: checks.sane(context.client)}); }, true)],
	"expect selected": ["", "The selection ends at the caret", forEditor(function expectSelected(context, args, callback) { callback(null, {problem: checks.selected(context.client)}); }, true)],
	"expect rendered": ["", "The canvas is the same as when everything is drawn again", forEditor(function expectRendered(context, args, callback) { callback(null, {problem: checks.rendered(context.client)}); }, true)],
	"expect parsed": ["", "Functions, quotes, comments and indentation are the same as when everything is parsed again", forEditor(function expectParsed(context, args, callback) { checks.parsed(context.client, context.session, asProblem(callback)); }, true)],
	"expect undoable": ["", "Undoing everything gives the saved file, and redoing everything gives the text back", forEditor(function expectUndoable(context, args, callback) { checks.undoable(context.client, context.session, asProblem(callback)); })],
	"expect ownundoable": ["characters", "Undoing everything removes the characters (eg. A-Z) that only this editor has typed, and nothing else", forEditor(function expectOwnUndoable(context, args, callback) { checks.ownUndoable(context.client, args[0], context.session, asProblem(callback)); })]
};
var WORLD_COMMANDS = ["machine real", "machine npm", "clients", "file", "generate", "copyfile", "disk delay", "disk error"]; // They don't need an editor

// ### Helpers for the commands

function forEditor(fun, allowsAll) {
	fun.isForEditor = true;
	fun.allowsAll = allowsAll; // Without a name it's done in all editors
	return fun;
}

function asProblem(callback) {
	return function gotProblem(err, problem) { callback(err, {problem: problem}); };
}

function number(str) {
	var n = Number(str);
	if(str === undefined || isNaN(n)) throw new ScriptError("Not a number: " + str);
	return n;
}

function run(context, code) {
	return require("vm").runInContext(code, context.client.context, {filename: "script"});
}

function currentFile(context) {
	var file = context.client.context.EDITOR.currentFile;
	if(!file) throw new ScriptError("No file is open");
	return file;
}

function clickInText(context, args, times, callback) {
	context.client.user.click(number(args[0]), number(args[1]), {shiftKey: args.indexOf("shift") != -1, ctrlKey: args.indexOf("ctrl") != -1}, times, callback);
}

function deliver(context, direction, args, callback) {
	var clients = context.session.clients;
	var hasName = clients.some(function isName(client) { return client.name == args[0]; });
	if(!hasName && clients.length > 1) throw new ScriptError("For which client?");
	var count = args[hasName ? 1 : 0];
	context.session.network.deliver(hasName ? args[0] : clients[0].name, direction, count === undefined ? undefined : number(count));
	context.session.passTime(20, callback);
}

function displayedRows(file) {
	return file.rows.map(function showIndentation(row, i) { return new Array(Math.max(0, row.indentation) + 1).join("\t") + file.rowText(i, false); });
}

function compareRows(actual, expected) {
	for (var i=0; i<Math.max(actual.length, expected.length); i++) {
		if(actual[i] !== expected[i]) return {actual: "row " + i + ": " + actual[i], expected: "row " + i + ": " + expected[i]};
	}
	return null;
}

function ScriptError(message) {
	// The script is wrong, not the editor
	this.message = message;
}

// ### Parsing

function splitWords(text) {
	var words = [];
	var re = /\s*("(?:[^"\\]|\\.)*"|[^\s"]\S*)/y;
	var match;
	while(re.lastIndex < text.length && (match = re.exec(text)) !== null) words.push(match[1].charAt(0) == '"' ? JSON.parse(match[1]) : match[1]);
	return words;
}

function parseScript(source) {
	// Returns {statements: [{line, text, name, client, args, bug}], clients, isReal, needsNpm}
	var lines = source.split(/\r?\n/);
	var script = {statements: [], clients: ["editor"], isReal: false, needsNpm: false};
	for (var i=0; i<lines.length; i++) {
		var text = lines[i].trim();
		if(text == "" || text.charAt(0) == "#") continue;
		var previous = script.statements[script.statements.length-1];
		if(text.slice(0, 2) == "!!") {
			if(!previous) throw new ScriptError("Line " + (i+1) + ": there is no command before !!");
			previous.bug = text.slice(2).trim();
			continue;
		}
		var statement;
		try {
			statement = parseStatement(text, script);
		}
		catch(err) {
			throw new ScriptError("Line " + (i+1) + ": " + err.message);
		}
		statement.line = i + 1;
		var last = statement.args[statement.args.length-1];
		if(!statement.isCode && /^<<\w+$/.test(last)) {
			var content = [];
			while(++i < lines.length && lines[i].trim() != last.slice(2)) content.push(lines[i]);
			if(i == lines.length) throw new ScriptError("Line " + statement.line + ": there is no " + last.slice(2) + " after " + last);
			statement.args[statement.args.length-1] = content.join("\n");
		}
		if(statement.name == "clients") script.clients = statement.args;
		else if(statement.name == "machine real") script.isReal = script.needsNpm = true;
		else if(statement.name == "machine npm") script.needsNpm = true;
		else script.statements.push(statement);
	}
	var bugs = script.statements.filter(function hasBug(s) { return s.bug !== undefined; });
	if(bugs.length) {
		var after = script.statements.slice(script.statements.indexOf(bugs[0]));
		if(!after.some(function isExpectation(s) { return s.name.indexOf("expect ") == 0; })) throw new ScriptError("The script has no expect on, or after, the line that fails. So how do we know that the bug is fixed?");
	}
	return script;
}

function parseStatement(text, script) {
	var client = null;
	var firstWord = text.split(/\s/)[0];
	if(script.clients.indexOf(firstWord) != -1 || (findName(text) === null && findName(text.slice(firstWord.length).trim()) !== null)) {
		client = firstWord;
		text = text.slice(firstWord.length).trim();
	}
	var name = findName(text);
	if(name === null) throw new ScriptError("Unknown command: " + text);
	var rest = text.slice(name.length).trim();
	var isCode = COMMANDS[name][0].indexOf("code") == 0;
	var args;
	if(name == "expect js") {
		var arrow = rest.lastIndexOf("=>");
		if(arrow == -1) throw new ScriptError("expect js needs => and the JSON value");
		args = [rest.slice(0, arrow).trim(), JSON.parse(rest.slice(arrow + 2))];
	}
	else args = isCode ? [rest] : splitWords(rest);
	return {text: text, name: name, client: client, args: args, isCode: isCode, bug: undefined};
}

function findName(text) {
	var words = text.split(/\s+/);
	if(COMMANDS.hasOwnProperty(words[0] + " " + words[1])) return words[0] + " " + words[1];
	return COMMANDS.hasOwnProperty(words[0]) ? words[0] : null;
}

// ### Running

function runScript(source, options, callback) {
	/*
		options:
		print: function(text)
		query, verbose: see session.js
		onStatement: function(statement) called before each one
		onBusy: see session.js
		keepGoing: print errors and go on with the next command
		callback(result): {status: "OK" | "FAILED" | "BUG" | "FIXED" | "BROKEN", line, text, message, stack, isScriptError}
	*/
	var script;
	try {
		script = parseScript(source);
	}
	catch(err) {
		return callback({status: "BROKEN", message: err.message, isScriptError: true});
	}
	var session = createSession({isReal: script.isReal, query: options.query, verbose: options.verbose, onBusy: options.onBusy});
	var home = session.machine.home;
	var state = {isManual: false};
	var hasBug = script.statements.some(function isBug(s) { return s.bug !== undefined; });
	var hasStarted = false;
	var errorsSeen = 0;
	var index = 0;
	next();

	function finish(result) {
		session.close();
		callback(result);
	}

	function next() {
		if(index == script.statements.length) return finish({status: hasBug ? "FIXED" : "OK"});
		var statement = script.statements[index++];
		if(options.onStatement) options.onStatement(statement);
		if(hasStarted || WORLD_COMMANDS.indexOf(statement.name) != -1) return execute(statement);
		hasStarted = true;
		startClients(script.clients.slice(), function started(err) {
			if(err) return failed(statement, err);
			execute(statement);
		});
	}

	function startClients(names, done) {
		if(names.length == 0) return done(null);
		session.addClient(names.shift(), function added(err) {
			if(err) done(err);
			else startClients(names, done);
		});
	}

	function execute(statement) {
		var fun = COMMANDS[statement.name][2];
		var clients = [null];
		if(fun.isForEditor) {
			clients = session.clients.filter(function isWanted(client) { return statement.client === null || client.name == statement.client; });
			if(clients.length == 0) return failed(statement, new ScriptError("There is no client named " + statement.client));
			if(clients.length > 1 && !fun.allowsAll) return failed(statement, new ScriptError("Which one of " + script.clients.join(", ") + "? Start the line with the name"));
		}
		var args = statement.args.map(function expand(arg, i) {
			// Not in the content of files
			return typeof arg == "string" && !(i > 0 && ["file", "generate", "expect disk"].indexOf(statement.name) != -1) ? arg.replace(/~\//g, home) : arg;
		});

		(function nextClient() {
			if(clients.length == 0) return afterCommand(statement);
			var client = clients.shift();
			var isDone = false;
			var context = {session: session, client: client, script: state, print: function print(text) {
				options.print((session.clients.length > 1 && client ? "[" + client.name + "] " : "") + text.split(home).join("~/"));
			}};
			try {
				fun(context, args, done);
			}
			catch(err) {
				done(err);
			}

			function done(err, result) {
				if(isDone) return;
				isDone = true;
				if(err) return failed(statement, err);
				if(result) {
					var hasValues = result.hasOwnProperty("expected");
					var actual = hasValues && JSON.stringify(result.actual === undefined ? null : result.actual).split(home).join("~/");
					var expected = hasValues && JSON.stringify(result.expected).split(home).join("~/");
					if(hasValues && actual !== expected) return failed(statement, {message: actual + "\n  expected " + expected, actual: actual});
					if(!hasValues && result.problem) return failed(statement, {message: result.problem});
				}
				nextClient();
			}
		})();
	}

	function afterCommand(statement) {
		if(state.isManual || WORLD_COMMANDS.indexOf(statement.name) != -1 || statement.name.indexOf("expect ") == 0) return checkErrors();
		session.settle(function settled(err) {
			if(err) return failed(statement, err);
			checkErrors();
		});
		function checkErrors() {
			if(session.errors.length > errorsSeen) return failed(statement, session.errors[errorsSeen++]);
			// Keep the stack short
			setImmediate(next);
		}
	}

	function failed(statement, err) {
		errorsSeen = session.errors.length;
		var message = String(err && err.message || err).split(home).join("~/");
		var result = {
			line: statement.line, text: statement.text, isScriptError: err instanceof ScriptError, stack: err.stack || "",
			message: (err.client && (err.client == "server" || session.clients.length > 1) && err.client != "server" ? err.client + ": " : "") + message
		};
		if(!hasBug) result.status = "FAILED";
		else if(statement.bug === undefined || result.isScriptError) result.status = "BROKEN";
		else if(err.actual !== undefined) result.status = isSameValue(err.actual, statement.bug) ? "BUG" : "BROKEN";
		else if(statement.bug === "HANG") result.status = /^The server has not answered/.test(message) ? "BUG" : "BROKEN"; // (With machine real, the server hangs without us. Otherwise see hangDetector.js)
		else result.status = message.indexOf(statement.bug) != -1 ? "BUG" : "BROKEN";
		if(!options.keepGoing) return finish(result);
		options.print(describeResult(result));
		setImmediate(next);
	}
}

function isSameValue(json, bug) {
	try {
		return json === JSON.stringify(JSON.parse(bug));
	}
	catch(err) {
		return false; // The mark is not JSON
	}
}

function describeResult(result) {
	if(result.line === undefined) return result.status + (result.message ? ": " + result.message : "");
	var stack = (result.stack || "").split("\n").filter(function inEditorOrServer(line) { return /\b(client|server)\//.test(line) && line.indexOf("headless-client/") == -1; }).slice(0, 8);
	return result.status + " on line " + result.line + ": " + result.text.split("\n")[0] + "\n  " + result.message + (stack.length ? "\n" + stack.join("\n") : "");
}

function help() {
	return Object.keys(COMMANDS).map(function describe(name) {
		var usage = name + " " + COMMANDS[name][0];
		while(usage.length < 32) usage += " ";
		return usage + " " + COMMANDS[name][1];
	}).join("\n");
}

module.exports = {run: runScript, parse: parseScript, describe: describeResult, help: help};
