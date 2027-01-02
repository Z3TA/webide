/*

	One or more editors connected to a fake server, controlled like a user controls the editor.

	createSession({clients: ["ada", "bob"], files: {"/home/ltest1/a.txt": "hi\n"}}, function(err, session) {
		var ada = session.client("ada");
		ada.open("/home/ltest1/a.txt");
		ada.type("hello");
		console.log(ada.screen());
	});

	Everything is deterministic: timers only run when the virtual clock is advanced, and the network only
	delivers when told to. With session.auto = true (default) each action is followed by settle(), which
	delivers everything and advances the clock. With auto = false messages stay queued until deliver()/flush().

	With {backend: {isVirtual: true}} the commands are run by the real server/user_worker.js, inside this process with a
	virtual disk (see virtualBackend.js). With {backend: {heapMb: 200}} it's a process of its own (see realBackend.js), and
	settle() then also waits for it to answer, in real time.

*/

var path = require("path");
var fs = require("fs");

var createEditor = require("./editorVm.js");
var createFakeServer = require("./fakeServer.js");
var createClock = require("./clock.js");
var createRealBackend = require("./realBackend.js");
var createVirtualBackend = require("./virtualBackend.js");
var screen = require("./screen.js");

var ROOT = path.join(__dirname, "..");
var CLIENT_DIR = path.join(ROOT, "client");

var KEYS = {
	backspace: 8, tab: 9, enter: 13, escape: 27, esc: 27, space: 32, pageup: 33, pagedown: 34, end: 35, home: 36,
	left: 37, up: 38, right: 39, down: 40, insert: 45, "delete": 46, del: 46,
	f1: 112, f2: 113, f3: 114, f4: 115, f5: 116, f6: 117, f7: 118, f8: 119, f9: 120, f10: 121, f11: 122, f12: 123
};

function parseKey(str) {
	// "ctrl+shift+z", "left", "a"
	var parts = str.split("+");
	var name = parts.pop();
	if(name === "") name = "+";
	var key = {ctrlKey: false, shiftKey: false, altKey: false, metaKey: false};
	parts.forEach(function modifier(part) {
		part = part.toLowerCase();
		if(part == "ctrl") key.ctrlKey = true;
		else if(part == "shift") key.shiftKey = true;
		else if(part == "alt") key.altKey = true;
		else if(part == "meta" || part == "cmd") key.metaKey = true;
		else throw new Error("Unknown modifier: " + part);
	});
	if(KEYS.hasOwnProperty(name.toLowerCase())) {
		key.keyCode = KEYS[name.toLowerCase()];
		key.printable = key.keyCode == 32 || key.keyCode == 13;
		key.charCode = key.keyCode;
	}
	else if(name.length == 1) {
		key.keyCode = name.toUpperCase().charCodeAt(0);
		key.charCode = name.charCodeAt(0);
		key.printable = true;
	}
	else throw new Error("Unknown key: " + str);
	return key;
}

function createSession(options, callback) {
	options = options || {};
	process.chdir(ROOT); // The editor is loaded with paths relative to the root

	var clients = {};
	var order = [];
	var latency = 0;
	var clock = createClock(function timerError(err) {
		session.errors.push({client: null, where: "timer", message: String(err && err.message || err), stack: String(err && err.stack || "")});
	});

	var backend = null;
	if(options.backend) backend = options.backend.isVirtual ? createVirtualBackend({files: options.files, clock: clock}) : createRealBackend({files: options.files, heapMb: options.backend.heapMb});
	var server = createFakeServer({files: options.files, now: function now() { return clock.now(); }, backend: backend});
	var realBackend = backend && !backend.isVirtual ? backend : null;

	var session = {
		auto: true, // false: messages are delivered by hand, or after the latency while the clock advances
		setLatency: function setLatency(ms) {
			latency = ms;
			session.auto = ms == 0;
		},
		server: server,
		clock: clock,
		errors: [], // {client, where, message, stack}
		trace: [], // Actions, for reproducing
		client: function getClient(name) {
			if(!clients[name]) throw new Error("No client named " + name);
			return clients[name];
		},
		clients: function allClients() {
			return order.map(function get(name) { return clients[name]; });
		},
		addClient: addClient,
		reloadClient: reloadClient,
		waitForBackend: waitForBackend,
		deliver: deliver,
		flush: flush,
		settle: settle,
		pending: pending,
		advance: function advance(ms) {
			if(!latency && (!backend || !session.auto)) return clock.advance(ms);
			// The real backend doesn't know about the virtual clock. Let it answer in between, or it would look very slow
			var step = latency ? 10 : 50;
			for (var left=ms; left>0; left-=step) {
				clock.advance(Math.min(step, left));
				if(latency) deliverOld();
				else flush();
			}
		}
	};

	var names = options.clients || ["A"];
	var index = 0;
	(function addNext(err) {
		if(err) return callback(err);
		if(index == names.length) return callback(null, session);
		addClient(names[index++], addNext);
	})();

	function addClient(name, ready, localStorage) {
		// A new editor that logs in to the same account (like opening another browser tab)
		if(clients[name]) throw new Error("There is already a client named " + name);

		var client = {name: name, connections: [], log: [], clipboard: "", editor: null, view: null};

		function report(where, err) {
			session.errors.push({client: name, where: where, message: String(err && err.message || err), stack: String(err && err.stack || "")});
		}

		function guard(where, fun) {
			if(typeof fun != "function") return fun;
			return function guarded() {
				if(client.closed) return; // The page is gone, and its timers too
				try {
					return fun.apply(this, arguments);
				}
				catch(err) {
					report(where, err);
				}
			};
		}

		function logger(level) {
			return function logMessage(msg) {
				client.log.push(level + ": " + (msg && msg.stack ? msg.stack : msg));
				if(client.log.length > 2000) client.log.shift();
				if(options.verbose) process.stdout.write(name + " " + level + ": " + msg + "\n");
			};
		}

		var editor = createEditor({
			queryString: "user=ltest1&pw=123" + (options.query ? "&" + options.query : ""),
			deviceAlias: name,
			localStorage: localStorage,
			skipModules: !options.modules,
			console: {log: logger("log"), warn: logger("warn"), error: logger("error"), time: function time() {}, timeEnd: function timeEnd() {}},
			timers: {
				setTimeout: function clientTimeout(fun, ms) { return clock.timers.setTimeout(guard("timer", fun), ms); },
				setInterval: function clientInterval(fun, ms) { return clock.timers.setInterval(guard("timer", fun), ms); },
				clearTimeout: clock.timers.clearTimeout,
				clearInterval: clock.timers.clearInterval
			},
			prepare: function prepareContext(context) {
				context.SockJS = context.window.SockJS = server.createSocket(client.connections);
				installDate(context);
				context.fetch = function fetchLocalFile(file) {
					var filePath = path.join(CLIENT_DIR, "tree-sitter", file);
					return Promise.resolve(new Response(fs.readFileSync(filePath), {headers: {"Content-Type": "application/wasm"}}));
				};
				context.XMLHttpRequest = context.window.XMLHttpRequest = createLocalXhr(clock);
				context.window.open = context.open = function openWindow(url) {
					client.windows.push({url: String(url || "")});
					return null;
				};
			}
		});

		client.windows = [];
		client.editor = editor;
		client.context = editor.context;
		clients[name] = client;
		order.push(name);

		try {
			editor.start();
		}
		catch(err) {
			return ready(err);
		}

		var tries = 0;
		(function waitForLogin() {
			clock.advance(250);
			flush();
			var EDITOR = editor.context.EDITOR;
			if(editor.isLoaded() && EDITOR.user && EDITOR.storage.ready()) {
				// Like in a browser after a while: the "beforeload" classes are gone
				Object.keys(editor.globalElements).forEach(function removeClass(id) {
					editor.globalElements[id].classList.remove("beforeload");
				});
				EDITOR.changeWorkingDir("/home/ltest1/");
				settle();
				EDITOR.input = true;
				try {
					client.view = screen.setup(editor.context);
					addActions(client, report);
				}
				catch(err) {
					return ready(err);
				}
				settle(3000);
				return ready(null);
			}
			if(++tries > 400) return ready(new Error("Editor " + name + " did not get ready: " + editor.loadState() + " user=" + !!EDITOR.user +
				" errors=" + JSON.stringify(session.errors.slice(0, 3))));
			setImmediate(waitForLogin); // ES modules load async
		})();
	}

	function installDate(context) {
		// new Date() and Date.now() follow the virtual clock
		var vm = require("vm");
		var makeDate = vm.runInContext("(function makeDate(now) { var RealDate = Date; " +
			"return class Date extends RealDate { constructor(a, b, c, d, e, f, g) { if(arguments.length == 0) super(now()); " +
			"else if(arguments.length == 1) super(a); else super(a, b, arguments.length > 2 ? c : 1, d || 0, e || 0, f || 0, g || 0); } " +
			"static now() { return now(); } }; })", context);
		context.Date = makeDate(clock.now);
		context.window.performance.now = function virtualNow() { return clock.now(); };
		context.performance = context.window.performance;
	}

	function addActions(client, report) {
		var context = client.context;
		var EDITOR = context.EDITOR;
		var events = client.editor.globalEvents;

		function fire(type, event) {
			// Calls the listeners of the element (event.target) and its parents, then those of the window
			var prevented = false;
			var stopped = false;
			event.type = type;
			event.preventDefault = function preventDefault() { prevented = true; };
			event.stopPropagation = event.stopImmediatePropagation = function stopPropagation() { stopped = true; };

			function call(fun, element) {
				try {
					if(fun.call(element, event) === false) prevented = true;
				}
				catch(err) {
					report(type, err);
				}
			}

			// (The canvas has no listeners for these events)
			for (var el = event.target; el && el !== EDITOR.canvas && !stopped; el = el.parentNode) {
				(el.eventListeners && el.eventListeners[type] || []).slice().forEach(function callListener(fun) { call(fun, el); });
				if(typeof el["on" + type] == "function") call(el["on" + type], el);
			}
			if(!stopped) (events[type] || []).slice().forEach(function callGlobal(fun) { call(fun, context); });
			return !prevented;
		}

		function isTextInput(el) {
			return !!el && (el.tagName == "TEXTAREA" || el.tagName == "INPUT" && ["button", "submit", "checkbox", "radio", "file"].indexOf(el.type) == -1);
		}

		function focusedElement() {
			// Keys go to the input field that has the focus. The editor might think that it has the focus at the same time (that is a bug)
			var el = context.document.activeElement;
			if(isTextInput(el) && client.editor.globalElements.body.contains(el) || isTextInput(el) && isShown(el)) return el;
			return EDITOR.input ? EDITOR.canvas : el || EDITOR.canvas;
		}

		function isShown(el) {
			// The regions (header, footer, etc) are not attached to the body in the fake DOM
			var elements = client.editor.globalElements;
			for (var parent = el; parent; parent = parent.parentNode) {
				if(parent.style && parent.style.display == "none") return false;
				if([elements.header, elements.leftColumn, elements.rightColumn, elements.footer, elements.body, elements.content].indexOf(parent) != -1) return true;
			}
			return false;
		}

		function editInput(el, char, key) {
			// What the browser does with a key in an input field
			var start = el.selectionStart;
			var end = el.selectionEnd;
			var value = el.value;
			if(key == "backspace" && start == end) start = Math.max(0, start-1);
			if(key == "delete" && start == end) end++;
			el.value = value.slice(0, start) + (char || "") + value.slice(end);
			el.selectionStart = el.selectionEnd = start + (char || "").length;
			fire("input", {target: el, data: char || null, inputType: key == "backspace" ? "deleteContentBackward" : key == "delete" ? "deleteContentForward" : "insertText"});
		}

		function action(description, fun) {
			// Runs one user action, and records it so it can be repeated
			session.trace.push({client: client.name, action: description});
			try {
				var result = fun();
			}
			catch(err) {
				report(JSON.stringify(description), err);
			}
			if(session.auto) settle();
			return result;
		}

		function keyEvent(key, charCode, keyCode) {
			return {
				charCode: charCode, keyCode: keyCode, which: keyCode || charCode, ctrlKey: key.ctrlKey, shiftKey: key.shiftKey,
				altKey: key.altKey, metaKey: key.metaKey, target: focusedElement()
			};
		}

		function mouseEvent(x, y, button, modifiers) {
			return {
				clientX: x, clientY: y, offsetX: x, offsetY: y, pageX: x, pageY: y, button: button || 0, target: EDITOR.canvas,
				ctrlKey: !!modifiers.ctrlKey, shiftKey: !!modifiers.shiftKey, altKey: !!modifiers.altKey, metaKey: !!modifiers.metaKey
			};
		}

		function position(row, col) {
			// Canvas coordinates of a row and column (0 based) in the current file
			var file = EDITOR.currentFile;
			screen.fullRender(context);
			var visual = col;
			if(row >= 0 && row < file.rows.length) {
				var walker = EDITOR.textWalker(file.rowText(row, false));
				var x = file.rows[row].indentation * EDITOR.settings.tabSpace;
				var found = false;
				while(!walker.done) {
					walker.next();
					if(walker.col >= file.rowText(row, false).length) break;
					if(walker.col >= col) {
						visual = x + walker.col + walker.extraSpace;
						found = true;
						break;
					}
				}
				if(!found) visual = x + walker.totalWidth + file.rowText(row, false).length + (col - file.rowText(row, false).length);
			}
			return {
				x: Math.round(EDITOR.settings.leftMargin + (visual - file.startColumn) * EDITOR.settings.gridWidth + 1),
				y: Math.round(EDITOR.settings.topMargin + (row - file.startRow) * EDITOR.settings.gridHeight + EDITOR.settings.gridHeight / 2)
			};
		}

		function focusEditor() {
			// An input field loses the focus when something else is clicked
			if(isTextInput(context.document.activeElement)) context.document.activeElement = EDITOR.canvas;
			// A dialog has the focus until it's closed
			if(EDITOR.openDialogs.length == 0) EDITOR.input = true;
		}

		client.open = function open(filePath, content) {
			return action(["open", filePath, content], function openFile() {
				if(content !== undefined) server.writeFile(filePath, content);
				var done = false;
				EDITOR.openFile(filePath, undefined, function opened(err) {
					if(err) report("open " + filePath, err);
					done = true;
				});
				for (var i=0; i<100 && !done; i++) settle(100);
				if(!done) report("open " + filePath, new Error("openFile did not call back"));
				focusEditor();
			});
		};

		client.type = function type(text) {
			return action(["type", text], function typeText() {
				// Characters outside the BMP (eg. emojis) give one keypress per UTF-16 code unit, like in Chrome
				text.split("").forEach(function typeChar(char) {
					if(char == "\n") return pressKey(parseKey("enter"));
					if(char == "\t") return pressKey(parseKey("tab"));
					var code = char.charCodeAt(0);
					var key = {ctrlKey: false, shiftKey: char != char.toLowerCase(), altKey: false, metaKey: false};
					var event = keyEvent(key, code, 0);
					if(fire("keypress", event) && isTextInput(event.target)) editInput(event.target, char);
					// Listeners for keyup look at the value, eg. to start searching
					if(isTextInput(event.target)) fire("keyup", keyEvent(key, 0, char.toUpperCase().charCodeAt(0)));
				});
			});
		};

		var MODIFIER_KEYS = [["ctrlKey", 17], ["shiftKey", 16], ["altKey", 18], ["metaKey", 91]];

		function pressModifiers(key, type) {
			// Like a real keyboard: the modifier keys have their own keydown and keyup
			MODIFIER_KEYS.forEach(function each(modifier) {
				if(key[modifier[0]]) fire(type, keyEvent(key, 0, modifier[1]));
			});
		}

		function pressKey(key) {
			pressModifiers(key, "keydown");
			var target = key.ctrlKey || key.metaKey || key.altKey;
			var focused = focusedElement();
			var allowDefault = fire("keydown", keyEvent(key, 0, key.keyCode));
			if(allowDefault && key.printable && !target) {
				var typed = fire("keypress", keyEvent(key, key.charCode, 0));
				if(typed && key.keyCode == 13 && isTextInput(focused) && focused.tagName == "INPUT") submitForm(focused);
				if(typed && isTextInput(focused) && (key.keyCode != 13 || focused.tagName == "TEXTAREA")) editInput(focused, key.keyCode == 13 ? "\n" : String.fromCharCode(key.charCode));
			}
			else if(allowDefault && !target && isTextInput(focused) && (key.keyCode == 8 || key.keyCode == 46)) editInput(focused, "", key.keyCode == 8 ? "backspace" : "delete");
			fire("keyup", keyEvent(key, 0, key.keyCode));
			MODIFIER_KEYS.forEach(function release(modifier) {
				if(key[modifier[0]]) fire("keyup", keyEvent({ctrlKey: false, shiftKey: false, altKey: false, metaKey: false}, 0, modifier[1]));
			});
		}

		client.key = function key(str, times) {
			return action(["key", str, times || 1], function pressKeys() {
				for (var i=0; i<(times || 1); i++) pressKey(parseKey(str));
			});
		};

		client.paste = function paste(text) {
			return action(["paste", text], function pasteText() {
				EDITOR.mock("paste", {data: text === undefined ? client.clipboard : text});
			});
		};

		function clipboardAction(type) {
			return function copyOrCut() {
				return action([type], function fireClipboard() {
					var data = null;
					fire(type, {clipboardData: {setData: function setData(format, value) { data = value; }, getData: function getData() { return data; }}, target: EDITOR.canvas});
					if(data !== null) client.clipboard = data;
					return data;
				});
			};
		}
		client.copy = clipboardAction("copy");
		client.cut = clipboardAction("cut");

		client.click = function click(row, col, modifiers, times) {
			// row and col are 0 based positions in the file
			return action(["click", row, col, modifiers || {}, times || 1], function clickCanvas() {
				clock.advance(1000); // Not a double click with the previous click
				var pos = position(row, col);
				// A mouse moves to the place before it clicks
				fire("mousemove", mouseEvent(pos.x, pos.y, 0, modifiers || {}));
				for (var i=0; i<(times || 1); i++) {
					fire("mousedown", mouseEvent(pos.x, pos.y, 0, modifiers || {}));
					fire("mouseup", mouseEvent(pos.x, pos.y, 0, modifiers || {}));
					fire("click", mouseEvent(pos.x, pos.y, 0, modifiers || {}));
				}
				if(times == 2) fire("dblclick", mouseEvent(pos.x, pos.y, 0, modifiers || {}));
				focusEditor();
			});
		};

		client.drag = function drag(fromRow, fromCol, toRow, toCol) {
			return action(["drag", fromRow, fromCol, toRow, toCol], function dragMouse() {
				clock.advance(1000);
				var from = position(fromRow, fromCol);
				var to = position(toRow, toCol);
				fire("mousedown", mouseEvent(from.x, from.y, 0, {}));
				fire("mousemove", mouseEvent(to.x, to.y, 0, {}));
				clock.advance(50);
				fire("mouseup", mouseEvent(to.x, to.y, 0, {}));
				focusEditor();
			});
		};

		client.wheel = function wheel(steps) {
			// Mouse wheel over the text. Positive: down
			return action(["wheel", steps], function turnWheel() {
				var pos = {x: 300, y: 200};
				for (var i=0; i<Math.abs(steps); i++) {
					var event = mouseEvent(pos.x, pos.y, 0, {});
					event.deltaY = steps > 0 ? 53 : -53;
					event.wheelDelta = event.wheelDeltaY = -event.deltaY;
					event.wheelDeltaX = event.deltaX = 0;
					event.detail = 0;
					fire("mousewheel", event);
					clock.advance(100);
				}
			});
		};

		client.scroll = function scroll(row, col) {
			// Scrolls so that row and col is in the upper left corner
			return action(["scroll", row, col], function scrollTo() {
				EDITOR.currentFile.scrollTo(col, row);
				EDITOR.renderNeeded();
			});
		};

		client.resize = function resize(width, height) {
			return action(["resize", width, height], function resizeWindow() {
				context.window.innerWidth = context.innerWidth = width;
				context.window.innerHeight = context.innerHeight = height;
				fire("resize", {});
				clock.advance(1000);
			});
		};

		client.dialogs = function dialogs() {
			return EDITOR.openDialogs;
		};

		function submitForm(el) {
			// What the browser does when a submit button is clicked, or enter is pressed in an input field
			for (var form = el.parentNode; form; form = form.parentNode) {
				if(form.tagName == "FORM") return fire("submit", {target: form});
			}
		}

		function clickElement(el) {
			var prevented = false;
			var event = {type: "click", target: el, button: 0, screenX: 1, screenY: 1, preventDefault: function preventDefault() { prevented = true; }, stopPropagation: function stopPropagation() {}};
			var listeners = (el.eventListeners && el.eventListeners.click || []).slice();
			listeners.forEach(function call(fun) {
				try { fun.call(el, event); }
				catch(err) { report("click " + screen.label(el), err); }
			});
			if(typeof el.onclick == "function") {
				try { if(el.onclick(event) === false) prevented = true; }
				catch(err) { report("click " + screen.label(el), err); }
			}
			if(!prevented && el.type == "submit") submitForm(el);
		}

		client.press = function press(text) {
			// Clicks a button (or other clickable element) with this label. Dialogs are searched first.
			return action(["press", text], function pressButton() {
				var roots = EDITOR.openDialogs.map(function div(dialog) { return dialog.div; });
				var elements = client.editor.globalElements;
				roots = roots.concat([elements.header, elements.leftColumn, elements.rightColumn, elements.footer, elements.body]);
				for (var i=0; i<roots.length; i++) {
					var found = screen.findAll(roots[i], function match(el) { return screen.isClickable(el) && (screen.label(el) == text || screen.ownText(el) == text); }, []);
					if(found.length) {
						clickElement(found[0]);
						clock.advance(200);
						return true;
					}
				}
				throw new Error("Nothing to press with the label " + JSON.stringify(text));
			});
		};

		client.menuEntries = function menuEntries() {
			// The labels of all entries in the window menu, also in menus that are not open
			var labels = [];
			(function search(el) {
				if(el.nodeType != 1) return;
				if(el.tagName == "A" && screen.label(el)) labels.push(screen.label(el));
				(el.childNodes || []).forEach(search);
			})(client.editor.globalElements.header);
			return labels;
		};

		client.menu = function menu(text) {
			// Picks an entry in the window menu (top bar), without having to open the menus first
			return action(["menu", text], function pickMenuEntry() {
				var found = null;
				(function search(el) {
					if(found || el.nodeType != 1) return;
					if(el.tagName == "A" && screen.label(el) == text) {
						for (var parent = el; parent; parent = parent.parentNode) {
							if(parent.onclick || (parent.eventListeners && parent.eventListeners.click)) return found = parent;
						}
					}
					(el.childNodes || []).forEach(search);
				})(client.editor.globalElements.header);
				if(!found) throw new Error("No window menu entry " + JSON.stringify(text) + ", there are: " + client.menuEntries().join(", "));
				clickElement(found);
				clock.advance(200);
				// (What was opened might have taken the focus, eg. "Save as")
				if(!isTextInput(context.document.activeElement)) focusEditor();
			});
		};

		client.fill = function fill(selector, value) {
			// Sets the value of an input element, found by id or class
			return action(["fill", selector, value], function fillInput() {
				var elements = client.editor.globalElements;
				var roots = EDITOR.openDialogs.map(function div(dialog) { return dialog.div; }).concat([elements.header, elements.footer, elements.body]);
				for (var i=0; i<roots.length; i++) {
					var found = screen.findAll(roots[i], function match(el) {
						return (el.tagName == "INPUT" || el.tagName == "TEXTAREA") && (el.getAttribute("id") == selector || el.className.split(" ").indexOf(selector) != -1);
					}, []);
					if(found.length) {
						found[0].value = value;
						fire("input", {target: found[0], data: null, inputType: "insertFromPaste"});
						fire("change", {target: found[0]});
						return true;
					}
				}
				throw new Error("No input with id or class " + selector);
			});
		};

		function findInput(selector) {
			var elements = client.editor.globalElements;
			var roots = EDITOR.openDialogs.map(function div(dialog) { return dialog.div; }).concat([elements.header, elements.leftColumn, elements.rightColumn, elements.footer, elements.body]);
			for (var i=0; i<roots.length; i++) {
				var found = screen.findAll(roots[i], function match(el) {
					return (el.tagName == "INPUT" || el.tagName == "TEXTAREA") && (el.getAttribute("id") == selector || el.className.split(" ").indexOf(selector) != -1);
				}, []);
				if(found.length) return found[0];
			}
			throw new Error("No input with id or class " + selector);
		}

		client.focus = function focus(selector) {
			// Clicks in an input field: what is typed after this goes there, until something else is clicked
			return action(["focus", selector], function focusInput() {
				var el = findInput(selector);
				context.document.activeElement = el;
				EDITOR.input = false;
				if(typeof el.onfocus == "function") el.onfocus({type: "focus", target: el});
				(el.eventListeners.focus || []).slice().forEach(function call(fun) { fun.call(el, {type: "focus", target: el}); });
			});
		};

		client.eval = function evaluate(code) {
			return action(["eval", code], function run() {
				return require("vm").runInContext(code, context);
			});
		};

		client.text = function text() {
			return EDITOR.currentFile ? EDITOR.currentFile.text : null;
		};

		client.screen = function screenDump(dumpOptions) {
			var out = screen.textScreen(context, client.view, dumpOptions);
			var dialogs = screen.dialogsScreen(context);
			if(dialogs) out += "\n" + dialogs;
			return out;
		};

		client.canvas = function canvas() {
			// What is drawn right now, without rendering again
			return screen.canvasRows(context, client.view);
		};

		client.fullRender = function fullRender() {
			client.view.cells = {};
			screen.fullRender(context);
		};

		client.layout = function layout(regions) {
			return screen.layoutScreen(client.editor.globalElements, regions || ["header", "leftColumn", "rightColumn", "footer"]);
		};

		client.disconnect = function disconnect() {
			// CLIENT.js reconnects and logs in again after a couple of seconds on the virtual clock
			return action(["disconnect"], function lose() {
				client.connections.forEach(function each(conn) {
					if(conn.socket.readyState != 3) server.disconnect(conn);
				});
			});
		};
	}

	function reloadClient(name, ready) {
		// Like F5 in the browser: a new editor that logs in again. localStorage and what is saved on the server is kept
		var client = clients[name];
		session.trace.push({client: name, action: ["reload"]});
		["beforeunload", "unload"].forEach(function leavePage(type) {
			(client.editor.globalEvents[type] || []).slice().forEach(function call(fun) {
				try { fun({type: type}); }
				catch(err) { session.errors.push({client: name, where: type, message: String(err && err.message || err), stack: String(err && err.stack || "")}); }
			});
		});
		flush();
		client.closed = true;
		client.connections.forEach(function close(conn) {
			conn.socket.onclose = null;
			if(conn.socket.readyState != 3) server.disconnect(conn);
		});
		delete clients[name];
		order.splice(order.indexOf(name), 1);
		addClient(name, ready, client.context.localStorage.items);
	}

	function backendCrashed(err) {
		session.errors.push({client: null, where: "backend", message: err.message, stack: ""});
	}

	function waitForBackend(ms) {
		// Lets the real backend work for some time (real time, not the virtual clock), eg. for output from a process
		if(!realBackend) throw new Error("There is nothing to wait for without \"backend real\"");
		var until = Date.now() + ms;
		while(Date.now() < until) {
			realBackend.wait(Math.max(1, Math.min(100, until - Date.now())));
			if(session.onBusy) session.onBusy();
			flush();
			clock.advance(20);
		}
	}

	function connectionsOf(name) {
		var list = name ? [clients[name]] : session.clients();
		var all = [];
		list.forEach(function add(client) {
			client.connections.forEach(function addConn(conn) { all.push({client: client, conn: conn}); });
		});
		return all;
	}

	function deliverError(client) {
		return function onError(err) {
			session.errors.push({client: client.name, where: "message from server", message: String(err && err.message || err), stack: String(err && err.stack || "")});
		};
	}

	function deliver(name, direction, count) {
		// direction: "up" (client to server) or "down" (server to client). Returns the number of messages delivered
		session.trace.push({client: name, action: ["deliver", direction, count]});
		var delivered = 0;
		connectionsOf(name).forEach(function each(entry) {
			while(count === undefined || delivered < count) {
				var ok = direction == "up" ? server.deliverToServer(entry.conn) : server.deliverToClient(entry.conn, deliverError(entry.client));
				if(!ok) break;
				delivered++;
			}
		});
		return delivered;
	}

	function deliverOld() {
		// Delivers the messages that have been on their way for as long as the latency
		connectionsOf().forEach(function each(entry) {
			while(server.deliverToServer(entry.conn, latency)) {}
			if(realBackend) waitForAnswers();
			else server.receiveFromBackend(backendCrashed);
			while(server.deliverToClient(entry.conn, deliverError(entry.client), latency)) {}
		});
	}

	function waitForAnswers() {
		// What the real backend needs is not part of the latency (except for commands that take long)
		var until = Date.now() + 1000;
		server.receiveFromBackend(backendCrashed);
		while(realBackend.pending().length > 0 && Date.now() < until) {
			realBackend.wait(100);
			server.receiveFromBackend(backendCrashed);
			if(session.onBusy) session.onBusy();
		}
		realBackend.forgetPending(); // Slow commands are still answered later
	}

	function flush() {
		// Delivers everything, including the messages sent while delivering
		var started = Date.now();
		var diskWaits = 0;
		var maxWait = options.backend && options.backend.maxWait || 10000;
		for (var round=0; round<10000; round++) {
			var delivered = 0;
			connectionsOf().forEach(function each(entry) {
				if(server.deliverToServer(entry.conn)) delivered++;
				if(server.deliverToClient(entry.conn, deliverError(entry.client))) delivered++;
			});
			delivered += server.receiveFromBackend(backendCrashed);
			if(delivered == 0) {
				if(!backend || backend.pending().length == 0) return;
				if(backend.isVirtual) {
					// The disk needs some time, except when the script wants to do something while it's slow
					if(backend.disk.hasDelays() || ++diskWaits > 500) return;
					clock.advance(1);
					continue;
				}
				if(Date.now() - started > maxWait) {
					session.errors.push({client: null, where: "backend", message: "The user worker did not answer within " + maxWait + " ms: " + backend.pending().join(", "), stack: ""});
					backend.forgetPending();
					return;
				}
				round = 0;
				realBackend.wait(100);
				if(session.onBusy) session.onBusy();
			}
		}
		throw new Error("The network did not become quiet. Are the clients sending messages back and forth forever?");
	}

	function settle(ms) {
		// Lets everything that is in flight finish
		flush();
		clock.advance(ms || 100);
		flush();
		clock.advance(20); // Renders
	}

	function pending() {
		return connectionsOf().reduce(function sum(n, entry) { return n + entry.conn.toServer.length + entry.conn.toClient.length; }, 0);
	}
}

function createLocalXhr(clock) {
	// Serves files from the client folder
	return function XMLHttpRequest() {
		var xhr = this;
		var url;
		xhr.readyState = 0;
		xhr.status = 0;
		xhr.responseText = "";
		xhr.open = function open(method, u) { url = String(u).replace(/^https?:\/\/[^\/]+/, "").replace(/^\/?(webide\/)?/, "").split("?")[0]; };
		xhr.setRequestHeader = function setRequestHeader() {};
		xhr.getResponseHeader = function getResponseHeader() { return null; };
		xhr.getAllResponseHeaders = function getAllResponseHeaders() { return ""; };
		xhr.abort = function abort() {};
		xhr.send = function send() {
			clock.timers.setTimeout(function respond() {
				var filePath = path.join(CLIENT_DIR, path.normalize("/" + url));
				var exists = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
				xhr.status = exists ? 200 : 404;
				xhr.responseText = exists ? fs.readFileSync(filePath, "utf8") : "";
				xhr.readyState = 4;
				if(xhr.onreadystatechange) xhr.onreadystatechange();
				if(xhr.onload) xhr.onload();
			}, 5);
		};
	};
}

createSession.parseKey = parseKey;
module.exports = createSession;
