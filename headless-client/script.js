/*

	A small script language for controlling editors. Used by drive.js and fuzz.js, so that a failure the
	fuzzer finds is a script that can be run again (and edited by hand) with drive.js.

	One command per line, # starts a comment line. Strings and file contents are JSON strings ("a\nb").
	Rows and columns in commands are 0 based. (Screen dumps show line numbers starting at 1)
	'text' is a string without escapes (handy for code), and <<END as the last word takes the lines until END:
		file /home/ltest1/a.js <<END
		var a = "b";
		END

	With one editor (the default) just write the commands:
		file /home/ltest1/a.txt "hello\n"
		open /home/ltest1/a.txt
		click 0 5
		type " world"
		screen

	Setup (must come first):
		clients ada bob                        # Only needed for several users
		file /home/ltest1/a.txt "content"      # A file on the fake server
		generate /home/ltest1/big.txt 40000 "row %d\n"   # A text many times (%d is the number, starting at 1), after what the file already has
		copyfile client/UTIL.js /home/ltest1/UTIL.js   # A file on the fake server with the content of a file in this repository
		open /home/ltest1/a.txt                # All clients open the file
		backend virtual                        # Run the commands with server/user_worker.js instead of fakeServer.js, with a virtual disk
		backend virtual npm                    # Same, for scripts that need npm modules (eg. to convert the encoding of a file), see drive.js
		backend real [heapMb]                  # Same, but as a process of its own with a real disk. Needed for hg, git, terminals ...
		                                       # (needs npm modules, see drive.js)

	Editing. With several clients each command starts with the client name (with one it's optional):
		ada open /path
		ada type "text"
		ada key ctrl+z [times]                 # left, shift+right, ctrl+a, enter, backspace, delete, tab, ...
		ada click row col [shift] [ctrl]
		ada doubleclick row col
		ada drag fromRow fromCol toRow toCol
		ada copy | cut | paste ["text"]        # paste without text pastes what that client copied
		ada press "Label"                      # Button in a dialog or in the layout
		ada menu ["Screen/code casting"]       # Pick a window menu entry (without a label: print them)
		ada fill inputId "value"
		ada screen [styles]                    # Print what the client shows
		ada canvas                             # Print what is drawn on the canvas right now
		ada layout [header leftColumn rightColumn footer]
		ada text                               # Print the file content as a JSON string
		ada wheel 3                            # Turn the mouse wheel 3 steps down (-3 = up)
		ada scroll row col                     # Scroll so that row and col is in the upper left corner
		ada resize 800 300                     # Resize the window
		ada focus inputId                      # Click in an input field: keys go there until the text is clicked
		ada display                            # Print all rows with the indentation that is shown
		ada reload                             # Reload the page (F5). What is saved in the browser and on the server is kept
		messages ["part of the message"]       # Print what has been sent to (=>) and from (<=) the server since the last time
		serverlog ["part of the line"]         # backend virtual: print what the server has logged since the last time
		ada disconnect                         # Lose the connection (it reconnects after a few seconds)
		ada eval "EDITOR.changeWorkingDir('/tmp/')"   # Run code in the editor, for things that have no command
		ada print "EDITOR.currentFile.path"    # Run code and print the result

	The client name in net up/down, expect, check undoredo and check ownundo is also optional with one client.

	Network (all messages are delivered after each command, unless "net manual"):
		net manual | net auto
		net up ada [count]                     # The server receives messages from ada
		net down ada [count]                   # ada receives messages from the server
		net flush                              # Deliver everything
		net latency 300                        # Messages arrive 300 ms after they were sent, while the clock advances (0 = net auto)
		server sends '{"terminal": {...}}'     # All clients get this message from the server, as if something happened there
		disk delay /mnt/nas/ 2000              # backend virtual: each operation on files that start with this path needs 2000 ms
		disk error /home/ltest1/a.txt EACCES   # backend virtual: operations on files that start with this path fail ("none": they work again)
		dismiss                                # All clients press OK on notices (eg. "bob joined your session")
		join carl                              # A new client logs in
		advance 1000                           # Milliseconds on the virtual clock
		wait 1000                              # Real milliseconds, for the real backend (eg. output from a process)

	Checks (a failed check, or an error in an editor, stops the script):
		check converged                        # Delivers everything, then all open copies of a file must be equal
		check sane                             # Caret, selection and row index are valid
		check selection                        # The selected text is what is between where it started and the caret
		check selection characters             # Same, but missing white space at the ends is OK
		check parsed                           # Functions, quotes, comments and indentation are the same as when the file is opened again
		check rendered                         # The canvas is the same as after a full render
		check undoredo ada                     # ctrl+z as long as something changes gives the original file, ctrl+y gives it back (one client)
		check ownundo ada "A-Z"                # ada undoing everything removes all A-Z (that only ada typed) and nothing else
		expect ada "content"                   # Delivers everything, then compares
		expect display ada <<END               # Compares all rows, with the indentation that is shown (one tab per level)
		expect disk /path "content"            # The file on the (fake) server
		expect dialog "part of the message"    # A dialog with this text is open
		expect nodialog "part of the message"  # No dialog with this text is open ("" = no dialog at all)
		check js 'EDITOR.input' true           # Runs code in the editor and compares the result with the JSON value
		allow error "part of the message"      # Do not stop on errors containing this

	Scripts that reproduce a bug fail as long as the bug is there. See repro/README.md

*/

var createSession = require("./session.js");
var createRealBackend = require("./realBackend.js");

// Words that can follow a client name
var CLIENT_COMMANDS = ["open", "type", "key", "click", "doubleclick", "drag", "copy", "cut", "paste", "press", "menu", "fill", "screen", "canvas", "layout", "text", "disconnect", "eval", "print", "wheel", "scroll", "resize", "focus", "display", "reload"];
var OTHER_COMMANDS = ["clients", "file", "net", "advance", "check", "dismiss", "join", "expect", "allow", "backend", "wait", "messages", "serverlog", "disk", "copyfile", "generate", "server"];

function tokenize(line) {
	var tokens = [];
	// The JSON value of "check js" is the rest of the line
	var checkJs = line.match(/^\s*check\s+js\s+(?:(\w+)\s+)?('[^']*'|"(?:[^"\\]|\\.)*")\s+(.+?)\s*$/);
	if(checkJs) {
		var code = checkJs[2].charAt(0) == "'" ? checkJs[2].slice(1, -1) : JSON.parse(checkJs[2]);
		return ["check", "js"].concat(checkJs[1] || [], code, checkJs[3]);
	}
	var re = /\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']\S*)/g;
	var match;
	while((match = re.exec(line)) !== null) {
		var first = match[1].charAt(0);
		tokens.push(first == '"' ? JSON.parse(match[1]) : first == "'" ? match[1].slice(1, -1) : match[1]);
	}
	return tokens;
}

function displayedRows(client) {
	// The rows with one tab for each level of indentation that the editor shows
	var file = client.context.EDITOR.currentFile;
	return file.rows.map(function showIndentation(row, i) {
		return new Array(Math.max(0, row.indentation) + 1).join("\t") + file.rowText(i, false);
	}).join("\n");
}

function firstDifference(expected, actual) {
	var expectedRows = expected.split("\n");
	var actualRows = actual.split("\n");
	for (var i=0; i<Math.max(expectedRows.length, actualRows.length); i++) {
		if(expectedRows[i] !== actualRows[i]) return "row " + i + ": expected " + JSON.stringify(expectedRows[i]) + " but got " + JSON.stringify(actualRows[i]);
	}
	return null;
}

function number(str) {
	var n = Number(str);
	if(str === undefined || isNaN(n)) throw new Error("Not a number: " + str);
	return n;
}

function caretProblems(client, label) {
	var EDITOR = client.context.EDITOR;
	var problems = [];
	Object.keys(EDITOR.files).forEach(function checkFile(path) {
		var file = EDITOR.files[path];
		if(!file.rows || !file.caret) return;
		var caret = file.caret;
		var where = (label ? client.name + " " : "") + path + ": ";
		if(!(caret.index >= 0 && caret.index <= file.text.length)) problems.push(where + "caret.index=" + caret.index + " outside text length=" + file.text.length);
		if(!(caret.row >= 0 && caret.row < file.rows.length)) problems.push(where + "caret.row=" + caret.row + " of rows=" + file.rows.length);
		else {
			var start = file.rows[caret.row].startIndex;
			if(caret.index != start + caret.col) problems.push(where + "caret.index=" + caret.index + " does not match row=" + caret.row + " col=" + caret.col + " (row starts at " + start + ")");
		}
		file.rows.forEach(function checkIndentation(row, i) {
			var characters = file.text.slice(row.startIndex - row.indentationLength, row.startIndex);
			if(/\S/.test(characters)) problems.push(where + "row " + i + " has text in the indentation characters: " + JSON.stringify(characters));
		});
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

function selectionProblem(client, label, ignoreWhitespace) {
	// The caret should be at one of the ends of the selection, or it has lost (or got) a character
	var file = client.context.EDITOR.currentFile;
	if(!file || !file.selected || file.selected.length == 0) return null;
	var start = file.selected[0].start;
	var end = file.selected[file.selected.length-1].end + 1;
	if(file.caret.index == start || file.caret.index == end) return null;
	if(ignoreWhitespace) {
		var between = file.caret.index < start ? file.text.slice(file.caret.index, start) : file.caret.index > end ? file.text.slice(end, file.caret.index) : "inside";
		if(/^\s+$/.test(between)) return null;
	}
	return label + "the caret is at index " + file.caret.index + " but " + start + "-" + end + " is selected: " + JSON.stringify(file.text.slice(start, end));
}

function parsedProblem(client, label, settle) {
	// Plugins update the parsed data while editing, without parsing everything again. It should be the same as after parsing everything
	var EDITOR = client.context.EDITOR;
	var file = EDITOR.currentFile;
	if(!file || !file.parsed) return null;

	function describe(f) {
		var parsed = f.parsed || {};
		function functions(list) {
			return (list || []).map(function describeFunction(fn) {
				return {name: fn.name, arguments: fn.arguments, start: fn.start, end: fn.end, lineNumber: fn.lineNumber, endRow: fn.endRow, variables: Object.keys(fn.variables || {}).sort(), subFunctions: functions(fn.subFunctions)};
			});
		}
		function ranges(list) {
			return (list || []).map(function range(r) { return r.start + "-" + r.end; });
		}
		return {
			functions: functions(parsed.functions), quotes: ranges(parsed.quotes), comments: ranges(parsed.comments), xmlTags: ranges(parsed.xmlTags),
			indentation: f.rows.map(function indentation(row) { return row.indentation; })
		};
	}

	var extension = file.path.match(/\.\w+$/);
	var copyPath = "/reparsed" + (extension ? extension[0] : "");
	var copy = null;
	var before = describe(file);
	EDITOR.openFile(copyPath, file.text, function opened(err, f) { copy = f; });
	settle();
	if(!copy) throw new Error("check parsed: not able to open a copy of " + file.path);
	var after = describe(copy);
	EDITOR.closeFile(copyPath, true);
	EDITOR.showFile(file);
	settle();

	var names = Object.keys(before);
	for (var i=0; i<names.length; i++) {
		var is = JSON.stringify(before[names[i]]);
		var shouldBe = JSON.stringify(after[names[i]]);
		if(is !== shouldBe) return label + names[i] + " is " + is + "\n  but after parsing the whole file it is " + shouldBe;
	}
	return null;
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
	var backend = undefined;
	var heredoc = null; // {tokens, end, lines} while reading the lines of a <<END
	var errorsSeen = 0;

	function ensureSession(callback) {
		if(session) return callback(null);
		var sessionOptions = {clients: clientNames, files: files, query: options.query, verbose: options.verbose, backend: backend};
		createSession(sessionOptions, function sessionReady(err, s) {
			if(err) return callback(err);
			session = s;
			session.onBusy = options.onBusy;
			setupOpen.forEach(function openInAll(path) {
				session.clients().forEach(function openFile(client) { client.open(path); });
			});
			callback(null);
		});
	}

	function findClient(name) {
		// name can be left out (undefined) when there is only one client
		var all = session.clients();
		var names = all.map(function getName(client) { return client.name; });
		if(name === undefined) {
			if(all.length == 1) return all[0];
			throw new Error("Which client? There are several: " + names.join(", "));
		}
		if(names.indexOf(name) == -1) throw new Error("Unknown client " + name + ". Declare clients at the top of the script: clients " + names.concat(name).join(" "));
		return session.client(name);
	}

	function prefix(client) {
		// Names are only shown when there is more than one client
		return session.clients().length == 1 ? "" : client.name + " ";
	}

	function heading(client, what) {
		var title = prefix(client) + (what || "");
		return title ? "=== " + title.trim() + " ===\n" : "";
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
		return session.server.readFile(client.context.EDITOR.currentFile.path);
	}

	function check(what, args) {
		if(what == "undoredo") {
			return withNetworkOpen(function undoEverything() {
				var client = findClient(args[0]);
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
				var client = findClient(args.length > 1 ? args[0] : undefined);
				var characters = args[args.length-1];
				var own = new RegExp("[" + characters + "]", "g");
				var others = new RegExp("[" + characters + "\\s]", "g"); // Whitespace is ignored: enter indents automatically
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
			session.clients().forEach(function each(client) { problems = problems.concat(caretProblems(client, prefix(client))); });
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
						problem = "stale render: " + prefix(client) + "\n  drawn: " + JSON.stringify(drawn) + "\n  full render: " + JSON.stringify(full);
					}
				});
				return problem;
			});
		}
		if(what == "selection") {
			var wrong = session.clients().map(function each(client) { return selectionProblem(client, prefix(client), args[0] == "characters"); }).filter(Boolean);
			return wrong.length ? "selection: " + wrong.join("\n") : null;
		}
		if(what == "parsed") {
			return withNetworkOpen(function compareParsed() {
				var wrong = session.clients().map(function each(client) { return parsedProblem(client, prefix(client), session.settle); }).filter(Boolean);
				return wrong.length ? "parsed: " + wrong.join("\n") : null;
			});
		}
		if(what == "js") {
			var inClient = findClient(args.length > 2 ? args[0] : undefined);
			var code = args[args.length-2];
			var wanted = JSON.stringify(JSON.parse(args[args.length-1]));
			return withNetworkOpen(function evaluate() {
				var result = JSON.stringify(inClient.eval(code));
				return result === wanted ? null : "js: " + code + " gave " + result + " expected " + wanted;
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
			if(tokens[1] == "manual") { session.setLatency(0); session.auto = false; }
			else if(tokens[1] == "auto") { session.setLatency(0); session.settle(); }
			else if(tokens[1] == "flush") session.settle();
			else if(tokens[1] == "latency") session.setLatency(number(tokens[2]));
			else if(tokens[1] == "up" || tokens[1] == "down") {
				// net up [client] [count]
				var rest = tokens.slice(2);
				var name = findClient(rest.length && isNaN(Number(rest[0])) ? rest.shift() : undefined).name;
				session.deliver(name, tokens[1], rest.length ? number(rest[0]) : undefined);
				session.advance(20);
			}
			else throw new Error("Unknown net command: " + tokens[1]);
		}
		else if(command == "advance") session.advance(number(tokens[1]));
		else if(command == "server") {
			if(tokens[1] != "sends") throw new Error("Unknown server command: " + tokens[1]);
			session.server.sendToAll(JSON.parse(tokens[2]));
			if(session.auto) session.settle();
		}
		else if(command == "disk") {
			if(!session.server.backend || !session.server.backend.isVirtual) throw new Error("disk commands need \"backend virtual\"");
			var disk = session.server.backend.disk;
			if(tokens[1] == "delay") disk.setDelay(tokens[2], number(tokens[3]));
			else if(tokens[1] == "error") disk.setError(tokens[2], tokens[3] == "none" ? null : tokens[3]);
			else throw new Error("Unknown disk command: " + tokens[1]);
		}
		else if(command == "serverlog") {
			if(!session.server.backend || !session.server.backend.isVirtual) throw new Error("serverlog needs \"backend virtual\"");
			print(session.server.backend.log.splice(0).filter(function matches(line) { return !tokens[1] || line.indexOf(tokens[1]) != -1; }).join("\n"));
		}
		else if(command == "messages") {
			var log = session.server.messageLog.splice(0);
			print(log.filter(function matches(m) { return !tokens[1] || m.text.indexOf(tokens[1]) != -1; }).map(function show(m) {
				return (session.clients().length > 1 ? "client " + m.cId + " " : "") + (m.text.length > 300 ? m.text.slice(0, 300) + "… (" + m.text.length + " characters)" : m.text);
			}).join("\n"));
		}
		else if(command == "wait") session.waitForBackend(number(tokens[1]));
		else if(command == "check") return check(tokens[1], tokens.slice(2));
		else if(command == "dismiss") {
			withNetworkOpen(function pressOk() {
				session.clients().forEach(function each(client) {
					var notices = client.dialogs().filter(function isNotice(dialog) { return dialog.code == "COLLABORATION_NOTICE"; });
					notices.forEach(function ok() { client.press("OK"); });
				});
			});
		}
		else if(command == "expect" && tokens[1] == "display") {
			var displaying = findClient(tokens.length > 3 ? tokens[2] : undefined);
			return withNetworkOpen(function compareDisplay() {
				var difference = firstDifference(tokens[tokens.length-1], displayedRows(displaying));
				return difference && "display: " + difference;
			});
		}
		else if(command == "expect" && tokens[1] == "disk") {
			return withNetworkOpen(function compareDisk() {
				var onDisk = session.server.readFile(tokens[2]);
				return onDisk === tokens[3] ? null : "disk: expected " + JSON.stringify(tokens[3]) + " but " + tokens[2] + " has " + JSON.stringify(onDisk);
			});
		}
		else if(command == "expect" && (tokens[1] == "dialog" || tokens[1] == "nodialog")) {
			var dialogClient = findClient(tokens.length > 3 ? tokens[2] : undefined);
			return withNetworkOpen(function lookForDialog() {
				var messages = dialogClient.dialogs().map(function message(dialog) { return String(dialog.message); });
				var isOpen = messages.some(function contains(message) { return message.indexOf(tokens[tokens.length-1]) != -1; });
				if(isOpen == (tokens[1] == "dialog")) return null;
				return (isOpen ? "dialog: did not expect a dialog with " : "dialog: expected a dialog with ") + JSON.stringify(tokens[tokens.length-1]) + ", open dialogs: " + JSON.stringify(messages);
			});
		}
		else if(command == "expect") {
			var expected = tokens[tokens.length-1];
			var expecting = findClient(tokens.length > 2 ? tokens[1] : undefined);
			return withNetworkOpen(function compare() {
				var text = expecting.text();
				return text === expected ? null : "expected " + JSON.stringify(expected) + " but " + (prefix(expecting) || "the file ") + "has " + JSON.stringify(text);
			});
		}
		else {
			var named = CLIENT_COMMANDS.indexOf(command) == -1;
			var verb = named ? tokens[1] : command;
			var args = tokens.slice(named ? 2 : 1);
			if(OTHER_COMMANDS.indexOf(command) != -1) throw new Error(command + " must come before the editing commands");
			if(CLIENT_COMMANDS.indexOf(verb) == -1) {
				// "ada typ" or just "typ"
				var isClient = session.clients().some(function hasName(c) { return c.name == command; });
				throw new Error("Unknown command: " + (isClient && verb || command));
			}
			var client = findClient(named ? command : undefined);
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
			else if(verb == "menu" && args.length == 0) print(heading(client, "window menu") + client.menuEntries().join(", "));
			else if(verb == "menu") client.menu(args[0]);
			else if(verb == "fill") client.fill(args[0], args[1]);
			else if(verb == "screen") print(heading(client) + client.screen({styles: args[0] == "styles"}));
			else if(verb == "canvas") print(heading(client, "canvas") + client.canvas().join("\n"));
			else if(verb == "layout") print(heading(client, "layout") + client.layout(args.length ? args : undefined));
			else if(verb == "text") print(prefix(client) + JSON.stringify(client.text()));
			else if(verb == "disconnect") client.disconnect();
			else if(verb == "wheel") client.wheel(number(args[0]));
			else if(verb == "scroll") client.scroll(number(args[0]), number(args[1]));
			else if(verb == "resize") client.resize(number(args[0]), number(args[1]));
			else if(verb == "focus") client.focus(args[0]);
			else if(verb == "display") print(heading(client, "display") + displayedRows(client));
			else if(verb == "eval") client.eval(args[0]);
			else if(verb == "print") print(prefix(client) + JSON.stringify(client.eval(args[0])));
		}
		return null;
	}

	function runLine(line, callback) {
		// callback(err, failure). err: the script is wrong. failure: the editor did something wrong
		if(heredoc) {
			if(line.trim() != heredoc.end) {
				heredoc.lines.push(line);
				return callback(null, null);
			}
			var complete = heredoc.tokens.concat(heredoc.lines.join("\n"));
			heredoc = null;
			return runTokens(complete, complete.slice(0, -1).join(" "), callback);
		}
		var trimmed = line.trim();
		if(trimmed == "" || trimmed.charAt(0) == "#") return callback(null, null);
		var tokens;
		try {
			tokens = tokenize(trimmed);
		}
		catch(err) {
			return callback(new Error("Unable to parse: " + line + " (" + err.message + ")"));
		}
		var last = tokens[tokens.length-1];
		if(/^<<\w+$/.test(last) && trimmed.slice(-last.length) == last) {
			heredoc = {tokens: tokens.slice(0, -1), end: last.slice(2), lines: []};
			return callback(null, null);
		}
		runTokens(tokens, trimmed, callback);
	}

	function runTokens(tokens, trimmed, callback) {
		if(!session && tokens[0] == "backend") {
			if(["real", "virtual", "fake"].indexOf(tokens[1]) == -1) return callback(new Error("backend virtual, backend real or backend fake"));
			if(tokens[2] == "npm" && !createRealBackend.isAvailable()) return callback(new Error("The npm modules of the server are not installed. Run drive.js with --container"));
			backend = {real: {heapMb: tokens[1] == "real" && tokens[2] ? number(tokens[2]) : undefined}, virtual: {isVirtual: true}}[tokens[1]];
			return callback(null, null);
		}
		if(!session && tokens[0] == "clients") {
			clientNames = tokens.slice(1);
			var reserved = clientNames.filter(function isCommand(name) { return CLIENT_COMMANDS.concat(OTHER_COMMANDS).indexOf(name) != -1; });
			if(reserved.length) return callback(new Error("A client can't be named " + reserved[0] + ", it's a command"));
			return callback(null, null);
		}
		if(!session && tokens[0] == "file") {
			files[tokens[1]] = tokens[2] === undefined ? "" : tokens[2];
			return callback(null, null);
		}
		if(!session && tokens[0] == "generate") {
			var parts = [];
			for (var i=1; i<=Number(tokens[2]); i++) parts.push(tokens[3].replace(/%d/g, i));
			files[tokens[1]] = (files[tokens[1]] || "") + parts.join("");
			return callback(null, null);
		}
		if(!session && tokens[0] == "copyfile") {
			files[tokens[2]] = require("fs").readFileSync(require("path").join(__dirname, "..", tokens[1]), "utf8");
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
			if(tokens[0] == "reload" || tokens[1] == "reload" && session.clients().some(function isNamed(c) { return c.name == tokens[0]; })) {
				return session.reloadClient(tokens[1] == "reload" ? tokens[0] : findClient().name, function reloaded(err) {
					if(err) return callback(err);
					done(null);
				});
			}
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
			var name = session.clients().length == 1 ? null : error && error.client;
			if(error) return callback(null, {command: trimmed, kind: "error", client: name, message: error.message, stack: error.stack});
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
