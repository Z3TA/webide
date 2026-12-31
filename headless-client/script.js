/*

	A small script language for controlling editors. Used by drive.js and fuzz.js, so that a failure the
	fuzzer finds is a script that can be run again (and edited by hand) with drive.js.

	One command per line, # starts a comment line. Strings and file contents are JSON strings ("a\nb").
	Rows and columns in commands are 0 based. (Screen dumps show line numbers starting at 1)

	Setup (must come first):
		clients ada bob                        # default: A
		file /home/ltest1/a.txt "content"      # A file on the fake server
		open /home/ltest1/a.txt                # All clients open the file

	Editing (start with the client name):
		ada open /path
		ada type "text"
		ada key ctrl+z [times]                 # left, shift+right, ctrl+a, enter, backspace, delete, tab, ...
		ada click row col [shift] [ctrl]
		ada doubleclick row col
		ada drag fromRow fromCol toRow toCol
		ada copy | cut | paste ["text"]        # paste without text pastes what that client copied
		ada press "Label"                      # Button in a dialog or in the layout
		ada menu "Screen/code casting"         # Window menu entry
		ada fill inputId "value"
		ada screen [styles]                    # Print what the client shows
		ada canvas                             # Print what is drawn on the canvas right now
		ada layout [header leftColumn rightColumn footer]
		ada text                               # Print the file content as a JSON string
		ada disconnect                         # Lose the connection (it reconnects after a few seconds)
		ada eval "EDITOR.changeWorkingDir('/tmp/')"   # Run code in the editor, for things that have no command
		ada print "EDITOR.currentFile.path"    # Run code and print the result

	Network (all messages are delivered after each command, unless "net manual"):
		net manual | net auto
		net up ada [count]                     # The server receives messages from ada
		net down ada [count]                   # ada receives messages from the server
		net flush                              # Deliver everything
		dismiss                                # All clients press OK on notices (eg. "bob joined your session")
		join carl                              # A new client logs in
		advance 1000                           # Milliseconds on the virtual clock

	Checks (a failed check, or an error in an editor, stops the script):
		check converged                        # Delivers everything, then all open copies of a file must be equal
		check sane                             # Caret, selection and row index are valid
		check rendered                         # The canvas is the same as after a full render
		check undoredo ada                     # ctrl+z as long as something changes gives the original file, ctrl+y gives it back (one client)
		check ownundo ada "A-Z"                # ada undoing everything removes all A-Z (that only ada typed) and nothing else
		expect ada "content"                   # Delivers everything, then compares
		allow error "part of the message"      # Do not stop on errors containing this

*/

var createSession = require("./session.js");

function tokenize(line) {
	var tokens = [];
	var re = /\s*("(?:[^"\\]|\\.)*"|[^\s"]+)/g;
	var match;
	while((match = re.exec(line)) !== null) {
		tokens.push(match[1].charAt(0) == '"' ? JSON.parse(match[1]) : match[1]);
	}
	return tokens;
}

function number(str) {
	var n = Number(str);
	if(str === undefined || isNaN(n)) throw new Error("Not a number: " + str);
	return n;
}

function caretProblems(client) {
	var EDITOR = client.context.EDITOR;
	var problems = [];
	Object.keys(EDITOR.files).forEach(function checkFile(path) {
		var file = EDITOR.files[path];
		if(!file.rows || !file.caret) return;
		var caret = file.caret;
		var where = client.name + " " + path + ": ";
		if(!(caret.index >= 0 && caret.index <= file.text.length)) problems.push(where + "caret.index=" + caret.index + " outside text length=" + file.text.length);
		if(!(caret.row >= 0 && caret.row < file.rows.length)) problems.push(where + "caret.row=" + caret.row + " of rows=" + file.rows.length);
		else {
			var start = file.rows[caret.row].startIndex;
			if(caret.index != start + caret.col) problems.push(where + "caret.index=" + caret.index + " does not match row=" + caret.row + " col=" + caret.col + " (row starts at " + start + ")");
		}
		var previousEnd = -1;
		(file.selected || []).forEach(function checkRange(range) {
			if(!(range.start >= 0 && range.end >= range.start && range.end < file.text.length)) problems.push(where + "bad selection " + JSON.stringify(range));
			if(range.start <= previousEnd) problems.push(where + "selection ranges overlap");
			previousEnd = range.end;
		});
		try {
			file.checkRows();
		}
		catch(err) {
			problems.push(where + err.message);
		}
	});
	return problems;
}

function createRunner(options) {
	/*
		options: {print: function(str), session options...}
		Returns {run: function(lines, callback)}. callback(err, result) where result is null or
		{line: number, command: string, kind: "error"|"check", message: string, stack: string}
	*/
	options = options || {};
	var print = options.print || function printToStdout(str) { process.stdout.write(str + "\n"); };

	var clientNames = ["A"];
	var files = {};
	var setupOpen = [];
	var session = null;
	var allowed = [];
	var errorsSeen = 0;

	function ensureSession(callback) {
		if(session) return callback(null);
		var sessionOptions = {clients: clientNames, files: files, query: options.query, verbose: options.verbose};
		createSession(sessionOptions, function sessionReady(err, s) {
			if(err) return callback(err);
			session = s;
			setupOpen.forEach(function openInAll(path) {
				session.clients().forEach(function openFile(client) { client.open(path); });
			});
			callback(null);
		});
	}

	function newError() {
		while(errorsSeen < session.errors.length) {
			var error = session.errors[errorsSeen++];
			var isAllowed = allowed.some(function contains(text) { return error.message.indexOf(text) != -1; });
			if(!isAllowed) return error;
		}
		return null;
	}

	function withNetworkOpen(fun) {
		var auto = session.auto;
		session.auto = true;
		session.settle(500);
		session.auto = auto;
		return fun();
	}

	function repeatUntilUnchanged(client, key) {
		var same = 0;
		for (var i=0; i<2000 && same < 3; i++) {
			var before = client.text();
			client.key(key);
			same = client.text() === before ? same+1 : 0;
		}
		return client.text();
	}

	function original(client) {
		return session.server.files[client.context.EDITOR.currentFile.path];
	}

	function check(what, args) {
		if(what == "undoredo") {
			return withNetworkOpen(function undoEverything() {
				var client = session.client(args[0]);
				var before = client.text();
				var undone = repeatUntilUnchanged(client, "ctrl+z");
				if(undone !== original(client)) return "undo: undoing everything gave " + JSON.stringify(undone) + " expected " + JSON.stringify(original(client));
				var redone = repeatUntilUnchanged(client, "ctrl+y");
				if(redone !== before) return "redo: redoing everything gave " + JSON.stringify(redone) + " expected " + JSON.stringify(before);
				return null;
			});
		}
		if(what == "ownundo") {
			return withNetworkOpen(function undoOwnChanges() {
				var client = session.client(args[0]);
				var own = new RegExp("[" + args[1] + "]", "g");
				var others = new RegExp("[" + args[1] + "\\s]", "g"); // Whitespace is ignored: enter indents automatically
				var before = client.text();
				var after = repeatUntilUnchanged(client, "ctrl+z");
				if(own.test(after)) return "ownundo: own characters are left after undoing everything: " + JSON.stringify(after) + " (before undo: " + JSON.stringify(before) + ")";
				if(after.replace(others, "") !== before.replace(others, "")) {
					return "ownundo: undo changed what others wrote: " + JSON.stringify(after) + " (before undo: " + JSON.stringify(before) + ")";
				}
				return check("converged");
			});
		}
		if(what == "converged") {
			return withNetworkOpen(function compare() {
				var texts = {};
				var problem = null;
				session.clients().forEach(function each(client) {
					if(client.disconnected) return;
					var EDITOR = client.context.EDITOR;
					Object.keys(EDITOR.files).forEach(function eachFile(path) {
						if(path.indexOf("/home/ltest1/") != 0) return;
						var text = EDITOR.files[path].text;
						if(!texts[path]) texts[path] = {client: client.name, text: text};
						else if(texts[path].text !== text && !problem) {
							problem = "not converged: " + path + "\n  " + texts[path].client + ": " + JSON.stringify(texts[path].text) + "\n  " + client.name + ": " + JSON.stringify(text);
						}
					});
				});
				return problem;
			});
		}
		if(what == "sane") {
			var problems = [];
			session.clients().forEach(function each(client) { problems = problems.concat(caretProblems(client)); });
			return problems.length ? "insane: " + problems.join("\n") : null;
		}
		if(what == "rendered") {
			return withNetworkOpen(function compareRender() {
				var problem = null;
				session.clients().forEach(function each(client) {
					if(!client.context.EDITOR.currentFile || problem) return;
					session.advance(100);
					var drawn = client.canvas();
					client.fullRender();
					var full = client.canvas();
					if(drawn.join("\n") !== full.join("\n")) {
						problem = "stale render: " + client.name + "\n  drawn: " + JSON.stringify(drawn) + "\n  full render: " + JSON.stringify(full);
					}
				});
				return problem;
			});
		}
		throw new Error("Unknown check: " + what);
	}

	function execute(tokens) {
		// Returns a string if a check failed
		var command = tokens[0];

		if(command == "allow" && tokens[1] == "error") {
			allowed.push(tokens[2]);
		}
		else if(command == "net") {
			if(tokens[1] == "manual") session.auto = false;
			else if(tokens[1] == "auto") { session.auto = true; session.settle(); }
			else if(tokens[1] == "flush") session.settle();
			else if(tokens[1] == "up" || tokens[1] == "down") {
				session.client(tokens[2]);
				session.deliver(tokens[2], tokens[1], tokens[3] === undefined ? undefined : number(tokens[3]));
				session.advance(20);
			}
			else throw new Error("Unknown net command: " + tokens[1]);
		}
		else if(command == "advance") session.advance(number(tokens[1]));
		else if(command == "check") return check(tokens[1], tokens.slice(2));
		else if(command == "dismiss") {
			withNetworkOpen(function pressOk() {
				session.clients().forEach(function each(client) {
					var notices = client.dialogs().filter(function isNotice(dialog) { return dialog.code == "COLLABORATION_NOTICE"; });
					notices.forEach(function ok() { client.press("OK"); });
				});
			});
		}
		else if(command == "expect") {
			return withNetworkOpen(function compare() {
				var text = session.client(tokens[1]).text();
				return text === tokens[2] ? null : "expected " + JSON.stringify(tokens[2]) + " but " + tokens[1] + " has " + JSON.stringify(text);
			});
		}
		else {
			var client = session.client(command);
			var verb = tokens[1];
			var args = tokens.slice(2);
			if(verb == "open") client.open(args[0]);
			else if(verb == "type") client.type(args[0]);
			else if(verb == "key") client.key(args[0], args[1] === undefined ? 1 : number(args[1]));
			else if(verb == "click" || verb == "doubleclick") {
				client.click(number(args[0]), number(args[1]), {shiftKey: args.indexOf("shift") != -1, ctrlKey: args.indexOf("ctrl") != -1}, verb == "doubleclick" ? 2 : 1);
			}
			else if(verb == "drag") client.drag(number(args[0]), number(args[1]), number(args[2]), number(args[3]));
			else if(verb == "copy") client.copy();
			else if(verb == "cut") client.cut();
			else if(verb == "paste") client.paste(args[0]);
			else if(verb == "press") client.press(args[0]);
			else if(verb == "menu") client.menu(args[0]);
			else if(verb == "fill") client.fill(args[0], args[1]);
			else if(verb == "screen") print("=== " + client.name + " ===\n" + client.screen({styles: args[0] == "styles"}));
			else if(verb == "canvas") print("=== " + client.name + " canvas ===\n" + client.canvas().join("\n"));
			else if(verb == "layout") print("=== " + client.name + " layout ===\n" + client.layout(args.length ? args : undefined));
			else if(verb == "text") print(client.name + " " + JSON.stringify(client.text()));
			else if(verb == "disconnect") client.disconnect();
			else if(verb == "eval") client.eval(args[0]);
			else if(verb == "print") print(client.name + " " + JSON.stringify(client.eval(args[0])));
			else throw new Error("Unknown command: " + verb);
		}
		return null;
	}

	function runLine(line, callback) {
		// callback(err, failure). err: the script is wrong. failure: the editor did something wrong
		var trimmed = line.trim();
		if(trimmed == "" || trimmed.charAt(0) == "#") return callback(null, null);
		var tokens;
		try {
			tokens = tokenize(trimmed);
		}
		catch(err) {
			return callback(new Error("Unable to parse: " + line + " (" + err.message + ")"));
		}

		if(!session && tokens[0] == "clients") {
			clientNames = tokens.slice(1);
			return callback(null, null);
		}
		if(!session && tokens[0] == "file") {
			files[tokens[1]] = tokens[2] === undefined ? "" : tokens[2];
			return callback(null, null);
		}
		if(!session && tokens[0] == "open") {
			setupOpen.push(tokens[1]);
			return callback(null, null);
		}

		ensureSession(function ready(err) {
			if(err) return callback(err);
			if(tokens[0] == "join") return session.addClient(tokens[1], function joined(err) {
				if(err) return callback(err);
				done(null);
			});
			var problem = null;
			try {
				problem = execute(tokens);
			}
			catch(err) {
				return callback(err);
			}
			done(problem);
		});

		function done(problem) {
			var error = newError();
			if(error) return callback(null, {command: trimmed, kind: "error", client: error.client, message: error.message, stack: error.stack});
			if(problem) return callback(null, {command: trimmed, kind: "check", message: problem, stack: ""});
			callback(null, null);
		}
	}

	return {
		runLine: runLine,
		session: function getSession() {
			return session;
		},
		run: function run(lines, callback) {
			var i = 0;
			(function next() {
				if(i >= lines.length) return callback(null, null);
				var index = i++;
				runLine(lines[index], function ran(err, failure) {
					if(err) return callback(new Error("Line " + (index+1) + ": " + err.message));
					if(failure) {
						failure.line = index + 1;
						return callback(null, failure);
					}
					// Keep the stack flat
					if(i % 20 == 0) setImmediate(next);
					else next();
				});
			})();
		}
	};
}

module.exports = createRunner;
