/*

	Things that should always be true for an editor, whatever the user has done. Used by "expect sane" etc in scripts, and
	by the fuzzer. Each function returns what's wrong, or null.

*/

var screen = require("./screen.js");

function sane(client) {
	// Caret, selection and row index of all open files
	var EDITOR = client.context.EDITOR;
	var problems = [];
	Object.keys(EDITOR.files).forEach(function checkFile(filePath) {
		var file = EDITOR.files[filePath];
		if(!file.rows || !file.caret) return;
		var caret = file.caret;
		function problem(text) { problems.push(filePath + ": " + text); }

		if(!(caret.index >= 0 && caret.index <= file.text.length)) problem("caret.index=" + caret.index + " outside text length=" + file.text.length);
		if(!(caret.row >= 0 && caret.row < file.rows.length)) problem("caret.row=" + caret.row + " of rows=" + file.rows.length);
		else {
			var start = file.rows[caret.row].startIndex;
			if(caret.index != start + caret.col) problem("caret.index=" + caret.index + " does not match row=" + caret.row + " col=" + caret.col + " (row starts at " + start + ")");
		}
		file.rows.forEach(function checkIndentation(row, i) {
			var hidden = file.text.slice(row.startIndex - row.indentationLength, row.startIndex);
			if(/\S/.test(hidden)) problem("row " + i + " has text in the indentation characters: " + JSON.stringify(hidden));
		});
		var previousEnd = -1;
		(file.selected || []).forEach(function checkRange(range) {
			if(!(range.start >= 0 && range.end >= range.start && range.end < file.text.length)) problem("bad selection " + JSON.stringify(range));
			if(range.start <= previousEnd) problem("selection ranges overlap");
			previousEnd = range.end;
		});
		try {
			file.checkRows();
		}
		catch(err) {
			problem(err.message);
		}
	});
	return problems.join("\n") || null;
}

function selected(client) {
	// The caret is at one of the ends of the selection (not counting white space), or it has lost (or got) characters
	var file = client.context.EDITOR.currentFile;
	if(!file || !file.selected || file.selected.length == 0) return null;
	var start = file.selected[0].start;
	var end = file.selected[file.selected.length-1].end + 1;
	var caret = file.caret.index;
	var between = caret < start ? file.text.slice(caret, start) : caret > end ? file.text.slice(end, caret) : caret == start || caret == end ? "" : "inside";
	return /\S/.test(between) ? "the caret is at index " + caret + " but " + start + "-" + end + " is selected: " + JSON.stringify(file.text.slice(start, end)) : null;
}

function rendered(client) {
	// What has been drawn bit by bit is the same as if everything is drawn again
	if(!client.context.EDITOR.currentFile) return null;
	var drawn = screen.canvasRows(client.context, client.view);
	client.view.cells = {};
	screen.fullRender(client.context);
	var full = screen.canvasRows(client.context, client.view);
	return drawn.join("\n") === full.join("\n") ? null : "stale: drawn " + JSON.stringify(drawn) + "\n  but everything drawn again is " + JSON.stringify(full);
}

function describeParsed(file) {
	var parsed = file.parsed || {};
	function functions(list) {
		return (list || []).map(function describe(fn) {
			return {name: fn.name, arguments: fn.arguments, start: fn.start, end: fn.end, lineNumber: fn.lineNumber, endRow: fn.endRow, variables: Object.keys(fn.variables || {}).sort(), subFunctions: functions(fn.subFunctions)};
		});
	}
	function ranges(list) { return (list || []).map(function range(r) { return r.start + "-" + r.end; }); }
	return {
		functions: functions(parsed.functions), quotes: ranges(parsed.quotes), comments: ranges(parsed.comments), xmlTags: ranges(parsed.xmlTags),
		indentation: file.rows.map(function indentation(row) { return row.indentation; })
	};
}

function parsed(client, session, callback) {
	// The parsers update what they know about a file while it's edited. It should be the same as after parsing everything.
	var EDITOR = client.context.EDITOR;
	var file = EDITOR.currentFile;
	if(!file || !file.parsed) return callback(null, null);
	var updated = describeParsed(file);
	var copyPath = "/parse-again" + (file.path.match(/\.\w+$/) || [""])[0];
	var copy = null;
	EDITOR.openFile(copyPath, file.text, function opened(err, f) { copy = f; });
	session.settle(function copyIsParsed(err) {
		if(err || !copy) return callback(err || new Error("Not able to open a copy of " + file.path));
		var again = describeParsed(copy);
		EDITOR.closeFile(copyPath, true);
		EDITOR.showFile(file);
		var different = Object.keys(updated).filter(function isDifferent(name) { return JSON.stringify(updated[name]) !== JSON.stringify(again[name]); })[0];
		session.settle(function isBack(err) {
			callback(err, different ? different + " is " + JSON.stringify(updated[different]) + "\n  but after parsing everything again it is " + JSON.stringify(again[different]) : null);
		});
	});
}

function converged(clients) {
	// All open copies of a file are the same
	var texts = {};
	var problem = null;
	clients.forEach(function each(client) {
		var files = client.context.EDITOR.files;
		Object.keys(files).forEach(function eachFile(filePath) {
			var first = texts[filePath];
			if(!first) texts[filePath] = {client: client.name, text: files[filePath].text};
			else if(first.text !== files[filePath].text && !problem) {
				problem = filePath + "\n  " + first.client + ": " + JSON.stringify(first.text) + "\n  " + client.name + ": " + JSON.stringify(files[filePath].text);
			}
		});
	});
	return problem;
}

function pressUntilUnchanged(client, key, session, callback) {
	var file = client.context.EDITOR.currentFile;
	var unchanged = 0;
	(function press(left) {
		if(left == 0 || unchanged == 3) return callback(null, file.text);
		var before = file.text;
		client.user.key(key, 1, function pressed() {
			session.settle(function settled(err) {
				if(err) return callback(err);
				unchanged = file.text === before ? unchanged + 1 : 0;
				press(left-1);
			});
		});
	})(2000);
}

function undoable(client, session, callback) {
	// Undoing everything gives the saved file, and redoing everything gives the text back. (For one client)
	var before = client.context.EDITOR.currentFile.text;
	var saved = session.machine.disk.readFile(client.context.EDITOR.currentFile.path);
	pressUntilUnchanged(client, "ctrl+z", session, function undone(err, text) {
		if(err) return callback(err);
		if(text !== saved) return callback(null, "undoing everything gave " + JSON.stringify(text) + " instead of " + JSON.stringify(saved));
		pressUntilUnchanged(client, "ctrl+y", session, function redone(err, text) {
			callback(err, text === before ? null : "redoing everything gave " + JSON.stringify(text) + " instead of " + JSON.stringify(before));
		});
	});
}

function ownUndoable(client, characters, session, callback) {
	// Undoing everything removes the characters that only this client has typed (eg. "A-Z"), and nothing else
	var own = new RegExp("[" + characters + "]");
	var ignore = new RegExp("[" + characters + "\\s]", "g"); // White space too: enter indents automatically
	var before = client.context.EDITOR.currentFile.text;
	pressUntilUnchanged(client, "ctrl+z", session, function undone(err, text) {
		if(err) return callback(err);
		if(own.test(text)) return callback(null, "own characters are left after undoing everything: " + JSON.stringify(text) + " (before: " + JSON.stringify(before) + ")");
		callback(null, text.replace(ignore, "") === before.replace(ignore, "") ? null : "undo changed what others wrote: " + JSON.stringify(text) + " (before: " + JSON.stringify(before) + ")");
	});
}

module.exports = {sane: sane, selected: selected, rendered: rendered, parsed: parsed, converged: converged, undoable: undoable, ownUndoable: ownUndoable};
