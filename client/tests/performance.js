/*
	Performance tests (benchmarks)
	==============================

	Measures how long common editor operations take, so that two versions of the editor
	(for example with and without the grid structure in File.js) can be compared.

	The benchmarks are only registered when "perf" is in the query string,
	so they do not slow down the normal test run.

	Run them in the headless client:
	node --expose-gc headless-client/index.js -q "user=ltest1&pw=123&perf=1&testName=perf_suite&maxWait=1800000"

	Or compare two checkouts (runs the line above in each folder, several times, and prints a table):
	node dev-scripts/perf-run-worktrees.js ../webide ../webide-no-grid-optimization

	Query string options:
	perfOnly=open,typing     Only run benchmarks whose name contain one of these words
	perfSkip=disk            Skip benchmarks whose name contain one of these words
	perfLines=1000,30000     File sizes (lines) for the open and memory benchmarks. Default 1000,10000,30000 (30k LOC is just below EDITOR.settings.bigFileSize)
	perfEditLines=1000,10000 File sizes (lines) for the editing benchmarks. Default 1000,10000
	perfLongLine=5000        Length of the single line (minified code) in the long line editing benchmarks
	perfOps=1                Multiply the number of operations per round (eg. 0.5 for a quicker but more noisy run)
	                         Many edit operations get slower the bigger the file is, so for files larger than 2000 lines
	                         the expensive edit benchmarks do fewer operations per round (see scaleOps)
	perfRounds=3             Measured rounds per benchmark (one extra warmup round is always run first)
	perfSettle=150           Milliseconds to wait between rounds, so async work (parsers etc) from one round does not end up in the next
	perfDevMode=1            Keep EDITOR.settings.devMode on while benchmarking. By default it's turned off during the benchmarks,
	                         because in devMode File runs full sanity checks (file.checkGrid) after each operation, and users don't run in devMode

	perfSave=0               Do not save the report to perflog/
	
	Every benchmark prints one line, and when all are done a JSON line starting with PERF_JSON is printed
	(dev-scripts/perf-run-worktrees.js reads it).
	
	The report is also sent to the server, which saves it in the perflog/ folder (only in a development checkout),
	named by date and version (EDITOR.gitVersion, eg. main@18.0.0-419-g3114fec2), so that you can look for performance regressions over time.
	Only compare reports from the same machine, and the same browser/headless client!
	List and compare the saved reports with: node dev-scripts/perflog-compare.js

	Only the public File/EDITOR API and simulated key presses are used, so that the benchmarks keep working
	when the internals of File (eg. file.grid) change.
	
	Groups of benchmarks (use perfOnly=core_ etc to run one group):
	core_*         Only the File object: new File() and File methods with file.noChangeEvents=true and no moveCaret listeners, so no plugins run.
	               This is the cost of the text + grid data structures, and the best place to see the grid/no grid difference.
	               Should be about the same in all environments (except for the speed of the CPU and JS engine)
	render_logic_* EDITOR.render with a canvas context that does not draw anything (measureText is real).
	               The work the editor (and render plugins) do to render, without the browser's drawing
	api_*          File methods with all plugins listening (eg. the JS parser re-parses on every change)
	open_*, type_*, key_*, paste_*, copy_*, render_scroll_*, type_and_render_*
	               Like a user: through EDITOR.openFile, key bindings and plugins. Includes rendering where the editor renders
	               (key presses render right away), and in a browser the real canvas drawing, so it depends on the size of the window/canvas.
	               In the headless client the DOM and canvas are fake (and cheap).

*/

(function performanceTests() {
	"use strict";

	if(!QUERY_STRING["perf"]) return;

	var KEY_BACKSPACE = 8;
	var KEY_ENTER = 13;
	var KEY_PAGE_UP = 33;
	var KEY_PAGE_DOWN = 34;
	var KEY_END = 35;
	var KEY_HOME = 36;
	var KEY_LEFT = 37;
	var KEY_UP = 38;
	var KEY_RIGHT = 39;
	var KEY_DOWN = 40;
	var KEY_DELETE = 46;
	var KEY_A = 65;

	var settleMs = parseInt(QUERY_STRING["perfSettle"] || "150", 10);
	var measuredRounds = parseInt(QUERY_STRING["perfRounds"] || "3", 10);
	var lineCounts = listFromQuery("perfLines", "1000,10000,30000").map(toInt);
	var editLineCounts = listFromQuery("perfEditLines", "1000,10000").map(toInt);
	var opsFactor = parseFloat(QUERY_STRING["perfOps"] || "1");
	var longLine = toInt(QUERY_STRING["perfLongLine"] || "5000");
	var onlyWords = listFromQuery("perfOnly", "");
	var skipWords = listFromQuery("perfSkip", "");

	var largest = Math.max.apply(Math, lineCounts);

	var keepDevMode = !!QUERY_STRING["perfDevMode"];
	var saveReport = QUERY_STRING["perfSave"] !== "0";
	
	var fileCounter = 0;
	
	var timerResolutionMs = 0;
	var LOW_PRECISION_FACTOR = 50; // A round needs to take at least this many timer ticks to be measured with ~2% precision

	EDITOR.addTest(false, function perf_suite(testCallback) {

		/*
			When more then one client (browser tab, device, headless client) is logged in as the same user, the collaboration plugin
			is in collaboration mode: every file change is sent to the other clients, which would be measured too,
			and the benchmarks would edit the files of the other clients!
		*/
		if(otherClientsConnected()) {
			throw new Error("PERF: " + CLIENT.connectedClientIds.length + " clients are logged in as " + (EDITOR.user && EDITOR.user.name) + 
			" (connection ids " + CLIENT.connectedClientIds.join(", ") + ", this is " + CLIENT.connectionId + "), so collaboration mode is on. " + 
			"Close the other browser tabs/clients logged in as the same user and run the benchmarks again.");
		}
		CLIENT.on("clientJoin", clientJoinedDuringBenchmarks);
		
		var benchmarks = createBenchmarks().filter(function selected(bench) {
			if(onlyWords.length > 0 && !containsAny(bench.name, onlyWords)) return false;
			if(skipWords.length > 0 && containsAny(bench.name, skipWords)) return false;
			return true;
		});

		if(benchmarks.length == 0) throw new Error("No benchmarks selected! perfOnly=" + onlyWords + " perfSkip=" + skipWords);

		var results = [];
		var suiteStart = now();
		
		var devModeBefore = EDITOR.settings.devMode;
		if(!keepDevMode) EDITOR.settings.devMode = false;
		
		timerResolutionMs = measureTimerResolution();
		if(timerResolutionMs >= 0.1) console.warn("PERF: The timer only has a resolution of " + timerResolutionMs + " ms (eg. Firefox reduces the precision of performance.now). " + 
		"Benchmarks that take less than " + (LOW_PRECISION_FACTOR * timerResolutionMs) + " ms per round will be marked as lowPrecision");

		console.log("PERF: Running " + benchmarks.length + " benchmarks, " + measuredRounds + " rounds each (+1 warmup). devMode: " + EDITOR.settings.devMode + 
		" Timer: " + timerName() + " (resolution " + timerResolutionMs + " ms) Memory: " + (canMeasureMemory() ? "yes" : "no (run node with --expose-gc)"));

		runNext(0);

		function runNext(i) {
			if(i >= benchmarks.length) return allDone();

			runBenchmark(benchmarks[i], function benchmarkDone(err, result) {
				if(err) throw err;
				results.push(result);
				console.log("PERF: " + formatResult(result));
				setTimeout(function nextBenchmark() {
					runNext(i+1);
				}, settleMs);
			});
		}

		function allDone() {
			CLIENT.removeEvent("clientJoin", clientJoinedDuringBenchmarks);
			EDITOR.settings.devMode = devModeBefore;
			var totalSeconds = Math.round((now() - suiteStart) / 100) / 10;
			console.log("PERF: All benchmarks done in " + totalSeconds + "s");
			var report = {
				version: EDITOR.gitVersion, // Version of the client code
				date: new Date().toISOString(),
				totalSeconds: totalSeconds,
				displayMode: (typeof DISPLAY_MODE != "undefined") ? DISPLAY_MODE : "",
				connectedClients: CLIENT.connectedClientIds ? CLIENT.connectedClientIds.length : null, // Should be 1, more means collaboration mode
				clientMachine: clientMachine(), // The server adds serverMachine. They are not the same machine when using a browser on another computer
				timer: timerName(),
				timerResolutionMs: timerResolutionMs,
				devMode: !keepDevMode ? false : devModeBefore,
				rounds: measuredRounds,
				lines: lineCounts,
				editLines: editLineCounts,
				opsFactor: opsFactor,
				userAgent: (typeof navigator != "undefined" && navigator.userAgent) || "",
				results: results
			};
			console.log("PERF_JSON " + JSON.stringify(report));
			
			if(!saveReport) return testCallback(true);
			
			// The server compares sentAt with its own clock, to know how much the clocks differ (report.clientClockOffsetMs)
			// Use report.saved (server time) when sorting reports from different machines
			report.sentAt = new Date().toISOString();
			CLIENT.cmd("savePerfLog", {report: report}, function perfLogSaved(err, resp) {
				if(err) console.warn("PERF: Unable to save the report: " + err.message);
				else console.log("PERF: Report saved to " + resp.path + " (in " + EDITOR.installDirectory + ")");
				testCallback(true);
			});
		}
	});


	// ### Benchmarks ###

	function createBenchmarks() {
		var list = [];

		// Opening files. The text is passed to EDITOR.openFile so that the network does not add noise
		lineCounts.forEach(function openBenchmarks(lines) {
			list.push(openBench("open_txt_" + lines, "txt", generateText(lines)));
			list.push(openBench("open_js_" + lines, "js", generateJs(lines)));
		});

		// One very long line, like minified code
		list.push(openBench("open_minified_js_300k_chars", "js", generateMinified(300000)));

		// Opening a file from disk includes the round trip to the server, so it's more noisy, but it's what the user experiences
		list.push(openFromDiskBench("open_disk_js_" + largest, generateJs(largest)));

		lineCounts.forEach(function memoryBenchmarks(lines) {
			list.push(memoryBench("memory_open_js_" + lines, "js", generateJs(lines)));
		});

		list.push(closeBench("close_js_" + largest, generateJs(largest)));

		editLineCounts.forEach(function editBenchmarks(lines) {
			var js = generateJs(lines);
			var txt = generateText(lines);
			
			function heavy(ops) {
				// For operations that gets slower the bigger the file is
				return scaleOps(ops, lines);
			}

			// Simulated key presses (goes through key bindings and plugins, like a real user)
			list.push(keysBench("type_chars_js_" + lines, "js", js, heavy(200), function typeChar(i) {
				EDITOR.mock("typing", "abcdefghij ".charAt(i % 11));
			}));
			list.push(keysBench("type_chars_txt_" + lines, "txt", txt, heavy(200), function typeChar(i) {
				EDITOR.mock("typing", "abcdefghij ".charAt(i % 11));
			}));
			list.push(keysBench("type_enter_js_" + lines, "js", js, heavy(50), function pressEnter() {
				EDITOR.mock("keydown", {charCode: KEY_ENTER});
			}));
			list.push(keysBench("type_enter_txt_" + lines, "txt", txt, heavy(100), function pressEnter() {
				EDITOR.mock("keydown", {charCode: KEY_ENTER});
			}));
			list.push(keysBench("key_backspace_js_" + lines, "js", js, heavy(200), function pressBackspace() {
				EDITOR.mock("keydown", {charCode: KEY_BACKSPACE});
			}));
			list.push(keysBench("key_delete_js_" + lines, "js", js, heavy(200), function pressDelete() {
				EDITOR.mock("keydown", {charCode: KEY_DELETE});
			}));
			list.push(keysBench("key_arrows_up_down_js_" + lines, "js", js, 400, function pressUpDown(i) {
				EDITOR.mock("keydown", {charCode: (Math.floor(i / 100) % 2) ? KEY_UP : KEY_DOWN});
			}));
			list.push(keysBench("key_arrows_left_right_js_" + lines, "js", js, 400, function pressLeftRight(i) {
				EDITOR.mock("keydown", {charCode: (Math.floor(i / 100) % 2) ? KEY_LEFT : KEY_RIGHT});
			}));
			list.push(keysBench("key_home_end_js_" + lines, "js", js, 200, function pressHomeEnd(i) {
				EDITOR.mock("keydown", {charCode: (i % 2) ? KEY_HOME : KEY_END});
				EDITOR.mock("keydown", {charCode: KEY_DOWN});
			}));
			list.push(keysBench("key_page_up_down_js_" + lines, "js", js, 40, function pressPageUpDown(i) {
				EDITOR.mock("keydown", {charCode: (Math.floor(i / 10) % 2) ? KEY_PAGE_UP : KEY_PAGE_DOWN});
			}));
			list.push(keysBench("key_shift_select_delete_js_" + lines, "js", js, heavy(20), function selectRowsAndDelete() {
				for (var j=0; j<5; j++) EDITOR.mock("keydown", {charCode: KEY_DOWN, shiftKey: true});
				EDITOR.mock("keydown", {charCode: KEY_DELETE});
			}));

			// What the user actually waits for: handle the key press, then render the screen
			list.push(keysBench("type_and_render_js_" + lines, "js", js, heavy(100), function typeAndRender(i, file) {
				EDITOR.mock("typing", "abcdefghij ".charAt(i % 11));
				render(file);
			}));

			// Clipboard
			list.push(pasteBench("paste_100_lines_js_" + lines, "js", js, generateJs(100), 5));
			list.push(pasteBench("paste_100_lines_txt_" + lines, "txt", txt, generateText(100), 5));
			list.push(copyCutBench("copy_cut_select_all_js_" + lines, "js", js));

			// File API (used by plugins)
			// Note: Random text indexes are only used in txt files. In js files (file.fullAutoIndentation) an index inside the indentation is not a valid caret position
			list.push(apiBench("api_insertText_js_" + lines, "js", js, heavy(100), function insertWord(file, rand) {
				caretAtEndOfRandomLine(file, rand, lines);
				file.insertText("foo ");
			}));
			list.push(apiBench("api_insertText_txt_" + lines, "txt", txt, heavy(300), function insertWord(file, rand) {
				file.moveCaretToIndex(rand.int(file.text.length));
				file.insertText("foo ");
			}));
			list.push(apiBench("api_insertText_multiline_js_" + lines, "js", js, heavy(20), function insertBlock(file, rand) {
				caretAtEndOfRandomLine(file, rand, lines);
				file.insertText("\nfunction inserted() {\nvar x = 1;\nreturn x;\n}\n");
			}));
			list.push(apiBench("api_putCharacter_txt_" + lines, "txt", txt, heavy(300), function putChar(file, rand, i) {
				if(i % 50 == 0) file.moveCaretToIndex(rand.int(file.text.length));
				file.putCharacter("x");
			}));
			list.push(apiBench("api_insertLineBreak_js_" + lines, "js", js, heavy(50), function lineBreak(file, rand) {
				caretAtEndOfRandomLine(file, rand, lines);
				file.insertLineBreak();
			}));
			list.push(apiBench("api_insertLineBreak_txt_" + lines, "txt", txt, heavy(100), function lineBreak(file, rand) {
				file.moveCaretToIndex(rand.int(file.text.length));
				file.insertLineBreak();
			}));
			list.push(apiBench("api_deleteCharacter_js_" + lines, "js", js, heavy(300), function deleteChar(file, rand, i) {
				if(i % 50 == 0) caretAtEndOfRandomLine(file, rand, lines - 100);
				if(!file.caret.eof) file.deleteCharacter();
			}));
			list.push(apiBench("api_deleteCharacter_txt_" + lines, "txt", txt, heavy(300), function deleteChar(file, rand, i) {
				if(i % 50 == 0) file.moveCaretToIndex(rand.int(file.text.length - 100));
				if(!file.caret.eof) file.deleteCharacter();
			}));
			list.push(apiBench("api_deleteTextRange_txt_" + lines, "txt", txt, heavy(100), function deleteRange(file, rand) {
				var start = rand.int(file.text.length - 200);
				file.deleteTextRange(start, start + 1 + rand.int(100));
			}));
			list.push(apiBench("api_moveCaretToIndex_txt_" + lines, "txt", txt, 1000, function moveCaret(file, rand) {
				file.moveCaretToIndex(rand.int(file.text.length));
			}));
			list.push(apiBench("api_gotoLine_js_" + lines, "js", js, 200, function gotoLine(file, rand) {
				file.gotoLine(1 + rand.int(lines - 1));
			}));
			list.push(apiBench("api_reload_js_" + lines, "js", js, 3, function reload(file) {
				file.reload(js);
			}));
			
			// Rendering (the canvas is fake in the headless client, so this measures the work of the editor, not the drawing)
			list.push(apiBench("render_scroll_js_" + lines, "js", js, 50, function renderAt(file, rand) {
				file.scrollToLine(1 + rand.int(lines - 1));
				render(file);
			}));
		});

		// ### Core: Only the File object, no plugins ###
		lineCounts.forEach(function coreOpenBenchmarks(lines) {
			list.push(coreNewFileBench("core_new_File_txt_" + lines, "txt", generateText(lines)));
			list.push(coreNewFileBench("core_new_File_js_" + lines, "js", generateJs(lines)));
		});
		list.push(coreNewFileBench("core_new_File_minified_js_300k_chars", "js", generateMinified(300000)));
		
		editLineCounts.forEach(function coreBenchmarks(lines) {
			var js = generateJs(lines);
			var txt = generateText(lines);
			
			list.push(coreBench("core_insertText_txt_" + lines, "txt", txt, 300, function insertWord(file, rand) {
				file.moveCaretToIndex(rand.int(file.text.length));
				file.insertText("foo ");
			}));
			list.push(coreBench("core_insertText_js_" + lines, "js", js, 300, function insertWord(file, rand) {
				caretAtEndOfRandomLine(file, rand, lines);
				file.insertText("foo ");
			}));
			list.push(coreBench("core_insertText_multiline_js_" + lines, "js", js, 50, function insertBlock(file, rand) {
				caretAtEndOfRandomLine(file, rand, lines);
				file.insertText("\nfunction inserted() {\nvar x = 1;\nreturn x;\n}\n");
			}));
			list.push(coreBench("core_putCharacter_txt_" + lines, "txt", txt, 500, function putChar(file, rand, i) {
				if(i % 50 == 0) file.moveCaretToIndex(rand.int(file.text.length));
				file.putCharacter("x");
			}));
			list.push(coreBench("core_insertLineBreak_txt_" + lines, "txt", txt, 200, function lineBreak(file, rand) {
				file.moveCaretToIndex(rand.int(file.text.length));
				file.insertLineBreak();
			}));
			list.push(coreBench("core_insertLineBreak_js_" + lines, "js", js, 200, function lineBreak(file, rand) {
				caretAtEndOfRandomLine(file, rand, lines);
				file.insertLineBreak();
			}));
			list.push(coreBench("core_deleteCharacter_txt_" + lines, "txt", txt, 500, function deleteChar(file, rand, i) {
				if(i % 50 == 0) file.moveCaretToIndex(rand.int(file.text.length - 100));
				if(!file.caret.eof) file.deleteCharacter();
			}));
			list.push(coreBench("core_deleteCharacter_js_" + lines, "js", js, 500, function deleteChar(file, rand, i) {
				if(i % 50 == 0) caretAtEndOfRandomLine(file, rand, lines - 100);
				if(!file.caret.eof) file.deleteCharacter();
			}));
			list.push(coreBench("core_deleteTextRange_txt_" + lines, "txt", txt, 200, function deleteRange(file, rand) {
				var start = rand.int(file.text.length - 200);
				file.deleteTextRange(start, start + 1 + rand.int(100));
			}));
			list.push(coreBench("core_moveCaretToIndex_txt_" + lines, "txt", txt, 1000, function moveCaret(file, rand) {
				file.moveCaretToIndex(rand.int(file.text.length));
			}));
			list.push(coreBench("core_moveCaretUpDown_js_" + lines, "js", js, 1000, function moveUpDown(file, rand, i) {
				if((Math.floor(i / 100) % 2) == 0) file.moveCaretDown();
				else file.moveCaretUp();
			}));
			list.push(coreBench("core_moveCaretLeftRight_js_" + lines, "js", js, 1000, function moveLeftRight(file, rand, i) {
				if((Math.floor(i / 100) % 2) == 0) file.moveCaretRight();
				else file.moveCaretLeft();
			}));
			
			// ### Render logic, without the drawing ###
			list.push(renderLogicBench("render_logic_js_" + lines, "js", js, lines));
			list.push(renderLogicBench("render_logic_txt_" + lines, "txt", txt, lines));
		});
		
		var minifiedCore = generateMinified(longLine);
		list.push(coreBench("core_putCharacter_minified_js_" + longLine + "_chars", "js", minifiedCore, 200, function putChar(file, rand, i) {
			if(i == 0) file.moveCaretToIndex(Math.floor(file.text.length / 2));
			file.putCharacter("x");
		}));
		list.push(coreBench("core_moveCaretLeftRight_minified_js_" + longLine + "_chars", "js", minifiedCore, 1000, function moveLeftRight(file, rand, i) {
			if(i == 0) file.moveCaretToIndex(Math.floor(file.text.length / 2));
			if((Math.floor(i / 100) % 2) == 0) file.moveCaretRight();
			else file.moveCaretLeft();
		}));
		list.push(renderLogicBench("render_logic_minified_js_" + longLine + "_chars", "js", minifiedCore, 1));
		
		// Editing a very long line (every key press seem to cost time proportional to the line length, so keep it shorter than in open_minified)
		var minified = generateMinified(longLine);
		list.push(keysBench("type_chars_minified_js_" + longLine + "_chars", "js", minified, 50, function typeChar(i) {
			EDITOR.mock("typing", "abcdefghij ".charAt(i % 11));
		}, {caretAt: "middle"}));
		list.push(keysBench("key_arrows_left_right_minified_js_" + longLine + "_chars", "js", minified, 100, function pressLeftRight(i) {
			EDITOR.mock("keydown", {charCode: (Math.floor(i / 25) % 2) ? KEY_LEFT : KEY_RIGHT});
		}, {caretAt: "middle"}));

		return list;
	}


	// ### Benchmark types ###

	function openBench(name, ext, text) {
		var lastFile;
		return {
			name: name,
			ops: 1,
			setup: function noSetup(cb) { cb(null, {}); },
			run: function openIt(ctx, done) {
				EDITOR.openFile(uniquePath(name, ext), text, function fileOpened(err, file) {
					if(err) throw err;
					lastFile = file;
					done();
				});
			},
			afterRound: function closeIt(ctx, cb) {
				closeFile(lastFile);
				cb();
			}
		};
	}

	function openFromDiskBench(name, text) {
		var path = UTIL.joinPaths(EDITOR.user && EDITOR.user.homeDir || EDITOR.workingDirectory, "perf_test_open_from_disk.js");
		var lastFile;
		return {
			name: name,
			ops: 1,
			setup: function saveFile(cb) {
				EDITOR.saveToDisk(path, text, function saved(err) {
					if(err) throw err;
					cb(null, {});
				});
			},
			run: function openIt(ctx, done) {
				EDITOR.openFile(path, function fileOpened(err, file) {
					if(err) throw err;
					lastFile = file;
					done();
				});
			},
			afterRound: function closeIt(ctx, cb) {
				closeFile(lastFile);
				cb();
			},
			teardown: function deleteIt(ctx, cb) {
				EDITOR.deleteFile(path, function deleted(err) {
					if(err) console.warn("PERF: Unable to delete " + path + ": " + err.message);
					cb();
				});
			}
		};
	}

	function memoryBench(name, ext, text) {
		/*
			How much memory an opened file takes (including what plugins keep about it, eg. parse results).
			Reported as MB in the "memoryMB" field. The timings are the same as for open_*
		*/
		var bench = openBench(name, ext, text);
		var heapBefore;
		var memory = [];
		bench.skip = !canMeasureMemory();
		bench.beforeRound = function measureBefore(ctx, cb) {
			heapBefore = heapUsed();
			cb();
		};
		var closeIt = bench.afterRound;
		bench.afterRound = function measureAfter(ctx, cb) {
			// Let async work (like parsing) finish, so that its memory is counted too
			setTimeout(function measure() {
				memory.push((heapUsed() - heapBefore) / 1024 / 1024);
				closeIt(ctx, cb);
			}, settleMs);
		};
		bench.extra = function memoryResult() {
			// The warmup round is not counted
			return {memoryMB: round(median(memory.slice(1)), 2)};
		};
		return bench;
	}

	function closeBench(name, text) {
		var file;
		return {
			name: name,
			ops: 1,
			setup: function noSetup(cb) { cb(null, {}); },
			beforeRound: function openIt(ctx, cb) {
				EDITOR.openFile(uniquePath(name, "js"), text, function fileOpened(err, openedFile) {
					if(err) throw err;
					file = openedFile;
					cb();
				});
			},
			run: function closeIt(ctx, done) {
				closeFile(file);
				done();
			}
		};
	}

	function keysBench(name, ext, text, ops, pressKeys, options) {
		/*
			Opens the file once, and puts the caret in the middle of the file before each round.
			pressKeys(i, file) is called ops times per round
		*/
		var caretAt = options && options.caretAt;
		ops = applyOpsFactor(ops);
		
		/*
			Check that the key presses did something, or we would only measure the key handling.
			eg. typed characters are ignored unless EDITOR.input is true (it's false when something else, like a menu, has focus)
			Editing keys should change the text, the others should move the caret (checked after a quarter of the key presses,
			since the benchmarks go back and forth)
		*/
		var expectsChange = /^(type_|paste_|key_backspace|key_delete|key_shift_select_delete)/.test(name);
		var checkAt = Math.floor(ops / 4);
		
		var bench = {
			name: name,
			ops: ops,
			setup: function openIt(cb) {
				openAndShow(uniquePath(name, ext), text, cb);
			},
			beforeRound: function placeCaret(ctx, cb) {
				showFile(ctx.file);
				if(caretAt == "middle") ctx.file.moveCaretToIndex(Math.floor(ctx.file.text.length / 2));
				else ctx.file.gotoLine(Math.max(1, Math.floor(totalRows(ctx.file) / 2)));
				ctx.file.deselect();
				ctx.inputBefore = EDITOR.input;
				EDITOR.input = true; // Like when the user has clicked in the file
				ctx.textBefore = ctx.file.text;
				ctx.caretBefore = ctx.file.caret.index;
				cb();
			},
			run: function pressAllKeys(ctx, done) {
				for (var i=0; i<ops; i++) {
					pressKeys(i, ctx.file);
					if(i == checkAt) ctx.caretAtCheck = ctx.file.caret.index;
				}
				done();
			},
			afterRound: function checkEffect(ctx, cb) {
				EDITOR.input = ctx.inputBefore;
				if(expectsChange && ctx.file.text == ctx.textBefore) bench.invalid = "The text did not change";
				else if(!expectsChange && ctx.caretAtCheck == ctx.caretBefore) bench.invalid = "The caret did not move";
				ctx.textBefore = null;
				cb();
			},
			teardown: function closeIt(ctx, cb) {
				closeFile(ctx.file);
				cb();
			}
		};
		return bench;
	}

	function apiBench(name, ext, text, ops, operation) {
		/*
			Opens the file once. operation(file, rand, i) is called ops times per round.
			rand is seeded with the same seed for every round and every editor version, so they do the same thing.
		*/
		ops = applyOpsFactor(ops);
		return {
			name: name,
			ops: ops,
			setup: function openIt(cb) {
				openAndShow(uniquePath(name, ext), text, cb);
			},
			beforeRound: function prepare(ctx, cb) {
				showFile(ctx.file);
				ctx.file.deselect();
				ctx.rand = createRandom(1234);
				cb();
			},
			run: function callOperation(ctx, done) {
				for (var i=0; i<ops; i++) operation(ctx.file, ctx.rand, i);
				done();
			},
			teardown: function closeIt(ctx, cb) {
				closeFile(ctx.file);
				cb();
			}
		};
	}

	function coreBench(name, ext, text, ops, operation) {
		/*
			Like apiBench, but no plugins are called, so only the File object does work:
			No file change event listeners (file.noChangeEvents) and no moveCaret event listeners
			(eg. the function list updates the DOM every time the caret moves, which is slow in browsers)
		*/
		var bench = apiBench(name, ext, text, ops, operation);
		var prepare = bench.beforeRound;
		bench.beforeRound = function muteListeners(ctx, cb) {
			prepare(ctx, function prepared() {
				ctx.file.noChangeEvents = true;
				ctx.moveCaretListeners = EDITOR.eventListeners.moveCaret;
				EDITOR.eventListeners.moveCaret = [];
				cb();
			});
		};
		bench.afterRound = function unmuteListeners(ctx, cb) {
			ctx.file.noChangeEvents = false;
			EDITOR.eventListeners.moveCaret = ctx.moveCaretListeners;
			cb();
		};
		return bench;
	}
	
	function coreNewFileBench(name, ext, text) {
		/*
			Only creating the File object (text + grid), not EDITOR.openFile, so no plugins (parsers etc) run
		*/
		var nr = 0;
		return {
			name: name,
			ops: 1,
			setup: function noSetup(cb) { cb(null, {}); },
			run: function createFile(ctx, done) {
				var file = new File(text, "perf_" + name + "_" + (++nr) + "." + ext, -1, false);
				if(!file.text) throw new Error("new File did not work for " + name);
				done();
			}
		};
	}
	
	function renderLogicBench(name, ext, text, lines) {
		/*
			EDITOR.render with a canvas context that does not draw (measureText is real, since the layout depends on it),
			to measure what the editor does to render, without the browser drawing on the canvas
		*/
		var ops = applyOpsFactor(50);
		var stubCtx;
		return {
			name: name,
			ops: ops,
			setup: function openIt(cb) {
				openAndShow(uniquePath(name, ext), text, function opened(err, ctx) {
					if(err) return cb(err);
					stubCtx = createNonDrawingContext(EDITOR.canvasContext);
					cb(null, ctx);
				});
			},
			beforeRound: function prepare(ctx, cb) {
				showFile(ctx.file);
				ctx.rand = createRandom(1234);
				cb();
			},
			run: function renderMany(ctx, done) {
				for (var i=0; i<ops; i++) {
					if(lines > 1) ctx.file.scrollToLine(1 + ctx.rand.int(lines - 1));
					EDITOR.shouldRender = true;
					EDITOR.render(ctx.file, undefined, undefined, undefined, EDITOR.canvas, stubCtx, true);
				}
				done();
			},
			teardown: function closeIt(ctx, cb) {
				closeFile(ctx.file);
				cb();
			}
		};
	}
	
	function createNonDrawingContext(realCtx) {
		// Has the same methods and properties as a canvas 2d context, but doesn't draw anything
		var stub = {};
		var methods = ["fillText", "strokeText", "fillRect", "strokeRect", "clearRect", "beginPath", "closePath", "moveTo", "lineTo", 
		"arc", "arcTo", "rect", "fill", "stroke", "clip", "save", "restore", "translate", "scale", "rotate", "setTransform", "resetTransform", "transform",
		"drawImage", "putImageData", "setLineDash", "quadraticCurveTo", "bezierCurveTo", "ellipse", "roundRect"];
		for (var key in realCtx) {
			if(typeof realCtx[key] == "function") methods.push(key);
			else stub[key] = realCtx[key];
		}
		methods.forEach(function addNoop(method) {
			stub[method] = function noDrawing() {};
		});
		stub.measureText = function measureText(text) {
			realCtx.font = stub.font;
			return realCtx.measureText(text);
		};
		stub.getLineDash = function getLineDash() { return []; };
		stub.createLinearGradient = stub.createRadialGradient = function createGradient() { return {addColorStop: function addColorStop() {}}; };
		stub.createPattern = function createPattern() { return null; };
		stub.getImageData = stub.createImageData = function imageData(x, y, w, h) {
			if(w == undefined) { w = x.width || x; h = x.height || y; }
			return {width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4))};
		};
		stub.isPointInPath = stub.isPointInStroke = function isPointIn() { return false; };
		stub.canvas = realCtx.canvas;
		return stub;
	}
	
	function pasteBench(name, ext, text, pasteText, ops) {
		var bench = keysBench(name, ext, text, ops, function pasteIt() {
			EDITOR.mock("paste", {data: pasteText});
		});
		return bench;
	}

	function copyCutBench(name, ext, text) {
		/*
			Select all, copy, cut, then paste back what was cut (so the next round has the same text)
		*/
		return {
			name: name,
			ops: 1,
			setup: function openIt(cb) {
				openAndShow(uniquePath(name, ext), text, cb);
			},
			beforeRound: function show(ctx, cb) {
				showFile(ctx.file);
				cb();
			},
			run: function selectCopyCutPaste(ctx, done) {
				EDITOR.mock("keydown", {charCode: KEY_A, ctrlKey: true});
				var copied = EDITOR.mock("copy");
				EDITOR.mock("cut");
				EDITOR.mock("paste", {data: copied || text});
				done();
			},
			teardown: function closeIt(ctx, cb) {
				closeFile(ctx.file);
				cb();
			}
		};
	}


	function scaleOps(ops, lines) {
		// Fewer operations for big files, so that the suite finishes in reasonable time. Same for every editor version
		if(lines <= 2000) return ops;
		return Math.max(5, Math.round(ops * 2000 / lines));
	}
	
	function applyOpsFactor(ops) {
		return Math.max(1, Math.round(ops * opsFactor));
	}
	
	
	// ### Runner ###

	function otherClientsConnected() {
		return CLIENT.connectedClientIds && CLIENT.connectedClientIds.length > 1;
	}
	
	function clientJoinedDuringBenchmarks(json) {
		if(!otherClientsConnected()) return;
		console.warn("PERF: Another client (" + json.alias + ") logged in as the same user during the benchmarks. Collaboration mode is now on, " + 
		"so the results from now on are not valid. Close the other client and run the benchmarks again.");
	}
	
	function runBenchmark(bench, callback) {
		/*
			setup -> (beforeRound -> run [timed] -> afterRound -> wait) * (rounds+1) -> teardown
			The first round is a warmup round and is not counted
		*/

		if(bench.skip) return callback(null, {name: bench.name, skipped: true});

		var times = [];
		var totalRounds = measuredRounds + 1;

		bench.setup(function setupDone(err, ctx) {
			if(err) return callback(err);

			waitThen(function startRounds() {
				runRound(0);
			});

			function runRound(nr) {
				if(nr >= totalRounds) return finish();

				if(otherClientsConnected()) bench.invalid = "Another client was logged in as the same user (collaboration mode)";
				
				call(bench.beforeRound, function beforeRoundDone() {
					var start = now();
					bench.run(ctx, function runDone() {
						var time = now() - start;
						if(nr > 0) times.push(time);
						if(otherClientsConnected()) bench.invalid = "Another client was logged in as the same user (collaboration mode)";
						call(bench.afterRound, function afterRoundDone() {
							waitThen(function nextRound() {
								runRound(nr+1);
							});
						});
					});
				});
			}

			function call(fun, cb) {
				if(fun) fun(ctx, cb);
				else cb();
			}

			function finish() {
				call(bench.teardown, function teardownDone() {
					var result = {
						name: bench.name,
						ops: bench.ops,
						medianMs: round3(median(times)),
						minMs: round3(Math.min.apply(Math, times)),
						maxMs: round3(Math.max.apply(Math, times)),
						opMicroSec: round3(median(times) / bench.ops * 1000),
						times: times.map(round3)
					};
					if(bench.invalid) {
						// The numbers are meaningless, eg. the key presses were ignored
						result.invalid = bench.invalid;
						console.warn("PERF: " + bench.name + " did not do what it should: " + bench.invalid + " The result is not valid!");
					}
					// Too short to be measured precisely with this timer
					if(timerResolutionMs > 0 && median(times) < LOW_PRECISION_FACTOR * timerResolutionMs) result.lowPrecision = true;
					if(bench.extra) {
						var extra = bench.extra();
						for(var key in extra) result[key] = extra[key];
					}
					callback(null, result);
				});
			}
		});
	}

	function waitThen(fun) {
		// Let pending timers (render, parsers etc) run before we continue
		if(canMeasureMemory()) gc();
		setTimeout(fun, settleMs);
	}

	function formatResult(result) {
		if(result.skipped) return padRight(result.name, 48) + " skipped";
		var str = padRight(result.name, 48) +
		" median " + padLeft(result.medianMs.toFixed(2), 10) + " ms" +
		"  min " + padLeft(result.minMs.toFixed(2), 10) + " ms";
		if(result.ops > 1) str += "  " + padLeft(result.opMicroSec.toFixed(1), 10) + " us/op (" + result.ops + " ops)";
		if(result.memoryMB != undefined) str += "  " + result.memoryMB + " MB";
		if(result.lowPrecision) str += "  (low precision)";
		if(result.invalid) str += "  NOT VALID: " + result.invalid;
		return str;
	}


	// ### Editor helpers ###

	function openAndShow(path, text, cb) {
		EDITOR.openFile(path, text, {show: true}, function fileOpened(err, file) {
			if(err) throw err;
			showFile(file);
			cb(null, {file: file});
		});
	}

	function showFile(file) {
		if(EDITOR.currentFile != file) EDITOR.showFile(file);
	}

	function closeFile(file) {
		if(file && EDITOR.files.hasOwnProperty(file.path)) EDITOR.closeFile(file.path);
	}

	function render(file) {
		EDITOR.shouldRender = true;
		EDITOR.render(file, undefined, undefined, undefined, undefined, undefined, true);
	}

	function caretAtEndOfRandomLine(file, rand, lines) {
		file.gotoLine(1 + rand.int(lines - 1));
		file.moveCaretToEndOfLine();
	}
	
	function totalRows(file) {
		// Counted from the text, not the grid, so it works without the grid
		var count = 1;
		var lb = file.lineBreak;
		var index = file.text.indexOf(lb);
		while(index != -1) {
			count++;
			index = file.text.indexOf(lb, index + lb.length);
		}
		return count;
	}

	function uniquePath(name, ext) {
		return "perf_" + name + "_" + (++fileCounter) + "." + ext;
	}


	// ### Test data ###
	// The same for every run and every editor version

	function generateJs(lines) {
		var rand = createRandom(42);
		var out = [];
		var nr = 0;
		out.push("\"use strict\";");
		out.push("");
		while(out.length < lines) {
			nr++;
			out.push("/*");
			out.push("\tFunction number " + nr + " does something with " + randomWords(rand, 6));
			out.push("*/");
			out.push("function doSomething" + nr + "(options, callback) {");
			out.push("\tvar counter = 0; // " + randomWords(rand, 4));
			out.push("\tvar list = [" + rand.int(100) + ", " + rand.int(1000) + ", \"" + randomWords(rand, 2) + "\"];");
			out.push("\tif(options.enabled && options.value > " + rand.int(500) + ") {");
			out.push("\t\tfor (var i=0; i<list.length; i++) {");
			out.push("\t\t\tcounter += list[i] * " + rand.int(10) + ";");
			out.push("\t\t\tconsole.log(\"" + randomWords(rand, 3) + ": \" + counter);");
			out.push("\t\t}");
			out.push("\t}");
			out.push("\telse {");
			out.push("\t\tcallback(new Error(\"" + randomWords(rand, 5) + "\"));");
			out.push("\t\treturn;");
			out.push("\t}");
			out.push("\tvar obj = {name: \"doSomething" + nr + "\", count: counter, nested: {a: 1, b: [1, 2, 3]}};");
			out.push("\tcallback(null, obj);");
			out.push("}");
			out.push("");
		}
		return out.slice(0, lines).join("\n");
	}

	function generateText(lines) {
		var rand = createRandom(43);
		var out = [];
		while(out.length < lines) {
			if(rand.int(8) == 0) out.push("");
			else out.push(capitalize(randomWords(rand, 2 + rand.int(14))) + ".");
		}
		return out.slice(0, lines).join("\n");
	}

	function generateMinified(chars) {
		var rand = createRandom(44);
		var str = "";
		var nr = 0;
		while(str.length < chars) {
			nr++;
			str += "function f" + nr + "(a,b){var c=a+b*" + rand.int(100) + ";if(c>" + rand.int(1000) + "){return \"" + randomWords(rand, 2) + "\"}return c};";
		}
		return str.slice(0, chars - 1) + ";";
	}

	var WORDS = ["the", "editor", "grid", "text", "file", "caret", "row", "column", "render", "parse", "function", "value",
	"quick", "brown", "fox", "jumps", "over", "lazy", "dog", "lorem", "ipsum", "dolor", "sit", "amet", "consectetur"];

	function randomWords(rand, count) {
		var words = [];
		for (var i=0; i<count; i++) words.push(WORDS[rand.int(WORDS.length)]);
		return words.join(" ");
	}

	function capitalize(str) {
		return str.charAt(0).toUpperCase() + str.slice(1);
	}

	function createRandom(seed) {
		// Deterministic pseudo random numbers (Park-Miller), so every run does exactly the same thing
		var state = seed % 2147483647;
		if(state <= 0) state += 2147483646;
		return {
			int: function randomInt(max) {
				// 0 to max-1
				state = state * 16807 % 2147483647;
				return Math.floor((state - 1) / 2147483646 * max);
			}
		};
	}


	// ### Measuring ###

	function now() {
		if(typeof performance != "undefined" && performance.now) return performance.now();
		return Date.now();
	}

	function timerName() {
		return (typeof performance != "undefined" && performance.now) ? "performance.now" : "Date.now";
	}

	function measureTimerResolution() {
		/*
			The smallest step the timer takes (in ms). 
			About 0.001 ms or less in Chrome and Node.js, but Firefox (and Safari) reduce it to 1 ms or more (to make timing attacks harder),
			and even more with privacy.resistFingerprinting
		*/
		var smallest = Infinity;
		var steps = 0;
		var start = now();
		var last = start;
		while(steps < 20 && now() - start < 200) {
			var t = now();
			if(t != last) {
				if(t - last < smallest) smallest = t - last;
				last = t;
				steps++;
			}
		}
		if(smallest == Infinity) return 0;
		return round(smallest, 6);
	}
	
	function clientMachine() {
		/*
			What we can find out about the machine that runs the client (the browser, or the headless client)
			Browsers do not tell the CPU model, but the headless client does (see headless-client/index.js)
		*/
		var nav = (typeof navigator != "undefined") ? navigator : {};
		var info = {
			deviceAlias: UTIL.getCookie("deviceAlias") || null,
			platform: nav.platform || null,
			hardwareConcurrency: nav.hardwareConcurrency || null, // Number of logical CPU cores
			deviceMemoryGB: nav.deviceMemory || null, // Only in Chrome (and the headless client)
			language: nav.language || null,
			devicePixelRatio: (typeof window != "undefined" && window.devicePixelRatio) || null,
			// Rendering takes longer the bigger the canvas is
			canvasWidth: EDITOR.canvas ? EDITOR.canvas.width : null,
			canvasHeight: EDITOR.canvas ? EDITOR.canvas.height : null,
			jsHeapSizeLimitMB: (typeof performance != "undefined" && performance.memory && performance.memory.jsHeapSizeLimit) ? Math.round(performance.memory.jsHeapSizeLimit / 1024 / 1024) : null
		};
		// Only in the headless client
		if(nav.cpuModel) info.cpuModel = nav.cpuModel;
		if(nav.arch) info.arch = nav.arch;
		if(nav.osRelease) info.osRelease = nav.osRelease;
		if(nav.nodeVersion) info.nodeVersion = nav.nodeVersion;
		return info;
	}
	
	function canMeasureMemory() {
		// performance.memory exist in Chrome, and in the headless client. gc only if started with --expose-gc
		return typeof gc == "function" && typeof performance != "undefined" && performance.memory != undefined;
	}

	function heapUsed() {
		gc();
		return performance.memory.usedJSHeapSize;
	}

	function median(arr) {
		if(arr.length == 0) return NaN;
		var sorted = arr.slice().sort(function numeric(a, b) { return a - b; });
		var middle = Math.floor(sorted.length / 2);
		if(sorted.length % 2) return sorted[middle];
		return (sorted[middle-1] + sorted[middle]) / 2;
	}

	function round3(nr) {
		return round(nr, 3);
	}

	function round(nr, decimals) {
		var factor = Math.pow(10, decimals);
		return Math.round(nr * factor) / factor;
	}


	// ### Misc ###

	function listFromQuery(name, defaultValue) {
		var str = QUERY_STRING[name] || defaultValue;
		if(!str) return [];
		return str.split(",").filter(function notEmpty(s) { return s.length > 0; });
	}

	function containsAny(str, words) {
		for (var i=0; i<words.length; i++) {
			if(str.indexOf(words[i]) != -1) return true;
		}
		return false;
	}

	function toInt(str) {
		return parseInt(str, 10);
	}

	function padRight(str, len) {
		while(str.length < len) str += " ";
		return str;
	}

	function padLeft(str, len) {
		while(str.length < len) str = " " + str;
		return str;
	}

})();
