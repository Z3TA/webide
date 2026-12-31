/*

	Tests for the tools that control the editor (session.js, screen.js, script.js). No server needed.
	They check that the tools work, not that the editor is free from bugs (see repro/ for those)

	node headless-client/session.test.js

*/

if(!process.execArgv.includes("--experimental-vm-modules")) {
	var child_process = require('child_process');
	var args = ["--experimental-vm-modules", "--no-warnings"].concat(process.execArgv).concat(process.argv.slice(1));
	var result = child_process.spawnSync(process.execPath, args, {stdio: "inherit"});
	process.exit(result.status === null ? 1 : result.status);
}

var assert = require("assert");
var createRunner = require("./script.js");

var write = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.error = function quiet() {};

var SETUP = ['clients ada bob', 'file /home/ltest1/a.txt "hello\\nworld"', 'open /home/ltest1/a.txt', 'dismiss'];

function run(lines, callback) {
	runScript(SETUP.concat(lines), function ran(err, failure, out, session) {
		if(err) throw err;
		callback(failure, out, session);
	});
}

function runScript(lines, callback) {
	var printed = [];
	var runner = createRunner({print: function print(str) { printed.push(str); }});
	runner.run(lines, function ran(err, failure) {
		callback(err, failure, printed.join("\n"), runner.session());
	});
}

function noFailure(failure) {
	assert.strictEqual(failure, null, failure && failure.message);
}

var tests = [
	function typedTextIsShownWithCaret(done) {
		run(['ada click 1 5', 'ada type "!"', 'ada screen'], function(failure, out) {
			noFailure(failure);
			assert(out.indexOf("  2 |world!\n    |      ^") != -1, out);
			done();
		});
	},
	function wideCharactersDoNotBreakTheColumns(done) {
		run(['ada type "a😀é"', 'ada screen'], function(failure, out) {
			noFailure(failure);
			assert(out.indexOf("  1 |a□□hello") != -1, out); // The editor gives the emoji one column
			assert(out.indexOf("U+1F600") != -1, out);
			done();
		});
	},
	function selectionIsListed(done) {
		run(['ada key shift+right 3', 'ada screen'], function(failure, out) {
			noFailure(failure);
			assert(out.indexOf('0-2 "hel"') != -1, out);
			done();
		});
	},
	function clipboardAndUndo(done) {
		run(['ada drag 0 0 0 5', 'ada cut', 'expect ada "\\nworld"', 'expect bob "\\nworld"', 'ada paste', 'ada paste', 'expect bob "hellohello\\nworld"', 'ada key ctrl+z', 'expect ada "hello\\nworld"'], function(failure) {
			noFailure(failure);
			done();
		});
	},
	function manualNetworkHoldsMessages(done) {
		run(['net manual', 'ada type "X"', 'bob text', 'net up ada', 'bob text', 'net down bob', 'bob text'], function(failure, out) {
			noFailure(failure);
			assert.deepStrictEqual(out.split("\n"), ['bob "hello\\nworld"', 'bob "hello\\nworld"', 'bob "Xhello\\nworld"']);
			done();
		});
	},
	function canvasShowsWhatWasDrawn(done) {
		run(['bob type "Z"', 'ada canvas', 'check rendered'], function(failure, out) {
			noFailure(failure);
			assert(out.indexOf("Zhello\nworld") != -1, out);
			done();
		});
	},
	function dialogsAreShownAndBlockTyping(done) {
		run(['bob disconnect', 'ada screen', 'ada type "ignored"', 'expect ada "hello\\nworld"', 'ada press "OK"', 'ada type "X"', 'expect ada "Xhello\\nworld"'], function(failure, out) {
			noFailure(failure);
			assert(out.indexOf("bob client disconnected.") != -1 && out.indexOf("[OK]") != -1, out);
			done();
		});
	},
	function layoutAndWindowMenu(done) {
		run(['ada menu "Screen/code casting"', 'ada layout footer'], function(failure, out) {
			noFailure(failure);
			assert(out.indexOf("Start playback") != -1, out);
			done();
		});
	},
	function thirdClientCanJoin(done) {
		run(['ada type "X"', 'join carl', 'dismiss', 'carl open /home/ltest1/a.txt', 'expect carl "Xhello\\nworld"'], function(failure) {
			noFailure(failure);
			done();
		});
	},
	function failedChecksAreReported(done) {
		run(['ada type "X"', 'expect bob "something else"', 'ada type "not run"'], function(failure) {
			assert(failure && failure.kind == "check" && failure.line == SETUP.length + 2, JSON.stringify(failure));
			done();
		});
	},
	function clientNameIsOptionalWithOneClient(done) {
		var script = ['file /home/ltest1/a.txt "hello"', 'open /home/ltest1/a.txt', 'click 0 5', 'net manual', 'type " world"', 'net up', 'net down 1', 'A type "!"', 'expect "hello world!"', 'check undoredo', 'check ownundo "a-z!"'];
		runScript(script, function ran(err, failure) {
			assert.ifError(err);
			// ownundo fails here: the file had lower case letters before we typed any
			assert(failure && failure.line == script.length, JSON.stringify(failure));
			done();
		});
	},
	function clientNameIsRequiredWithSeveralClients(done) {
		runScript(SETUP.concat('type "x"'), function ran(err) {
			assert(err && err.message.indexOf("Which client? There are several: ada, bob") != -1, String(err));
			done();
		});
	},
	function undeclaredClientsAndUnknownCommandsAreExplained(done) {
		runScript(['B type "x"'], function ran(err) {
			assert(err && err.message.indexOf("clients A B") != -1, String(err));
			runScript(['typ "x"'], function ran(err) {
				assert(err && err.message.indexOf("Unknown command: typ") != -1, String(err));
				done();
			});
		});
	},
	function errorsInTheEditorAreReported(done) {
		run(['ada eval "setTimeout(function fail() { throw new Error(\'boom\'); }, 1)"', 'advance 10'], function(failure) {
			assert(failure && failure.kind == "error" && failure.message == "boom", JSON.stringify(failure));
			done();
		});
	}
];

var passed = 0;
var index = 0;
(function next() {
	if(index == tests.length) {
		write("\n" + passed + "/" + tests.length + " passed\n");
		process.exit(passed == tests.length ? 0 : 1);
	}
	var test = tests[index++];
	try {
		test(function done() {
			write("ok   " + test.name + "\n");
			passed++;
			setImmediate(next);
		});
	}
	catch(err) {
		write("FAIL " + test.name + ": " + err.stack + "\n");
		setImmediate(next);
	}
})();

process.on("uncaughtException", function failed(err) {
	write("FAIL " + tests[index-1].name + ": " + (err && err.message || err) + "\n");
	setImmediate(function skip() {
		if(index < tests.length) return;
		write("\n" + passed + "/" + tests.length + " passed\n");
		process.exit(1);
	});
});
