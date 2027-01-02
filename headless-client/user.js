/*

	What a user can do in an editor: keyboard, mouse, clipboard, dialogs and forms.

	All functions have a callback, because some of them take time (eg. a double click is two clicks within a short time).
	They fire the same events as a browser: first on the element, then on its parents and the window.

*/

var screen = require("./screen.js");

var KEYS = {
	backspace: 8, tab: 9, enter: 13, escape: 27, esc: 27, space: 32, pageup: 33, pagedown: 34, end: 35, home: 36,
	left: 37, up: 38, right: 39, down: 40, insert: 45, "delete": 46, del: 46,
	f1: 112, f2: 113, f3: 114, f4: 115, f5: 116, f6: 117, f7: 118, f8: 119, f9: 120, f10: 121, f11: 122, f12: 123
};
var MODIFIER_KEYS = [["ctrlKey", 17], ["shiftKey", 16], ["altKey", 18], ["metaKey", 91]];
var NO_MODIFIERS = {ctrlKey: false, shiftKey: false, altKey: false, metaKey: false};
var NOT_TEXT_INPUTS = ["button", "submit", "checkbox", "radio", "file"];
var DOUBLE_CLICK_TIME = 1000;

function parseKey(str) {
	// "ctrl+shift+z", "left", "a"
	var parts = str.split("+");
	var name = parts.pop();
	if(name === "") name = "+";
	var key = Object.assign({}, NO_MODIFIERS);
	parts.forEach(function addModifier(part) {
		var modifier = {ctrl: "ctrlKey", shift: "shiftKey", alt: "altKey", meta: "metaKey", cmd: "metaKey"}[part.toLowerCase()];
		if(!modifier) throw new Error("Unknown modifier: " + part);
		key[modifier] = true;
	});
	if(KEYS.hasOwnProperty(name.toLowerCase())) {
		key.keyCode = key.charCode = KEYS[name.toLowerCase()];
		key.isPrintable = key.keyCode == 32 || key.keyCode == 13;
	}
	else if(name.length == 1) {
		key.keyCode = name.toUpperCase().charCodeAt(0);
		key.charCode = name.charCodeAt(0);
		key.isPrintable = true;
	}
	else throw new Error("Unknown key: " + str);
	return key;
}

module.exports = function createUser(client, session) {
	// session: {passTime, clock, run}
	var context = client.context;
	var EDITOR = context.EDITOR;
	var document = context.document;
	var elements = client.editor.globalElements;
	var lastClick = -Infinity;

	// ### Events

	function fire(type, event) {
		// Returns false if a listener prevented what the browser would do
		var isPrevented = false;
		var isStopped = false;
		event.type = type;
		event.preventDefault = function preventDefault() { isPrevented = true; };
		event.stopPropagation = event.stopImmediatePropagation = function stopPropagation() { isStopped = true; };

		function call(fun, self) {
			session.run(function callListener() { if(fun.call(self, event) === false) isPrevented = true; }, client.name);
		}

		// (The canvas has no listeners for these events)
		for (var el = event.target; el && el !== EDITOR.canvas && !isStopped; el = el.parentNode) {
			(el.eventListeners && el.eventListeners[type] || []).slice().forEach(function callListener(fun) { call(fun, el); });
			if(typeof el["on" + type] == "function") call(el["on" + type], el);
		}
		if(!isStopped) (client.editor.globalEvents[type] || []).slice().forEach(function callGlobal(fun) { call(fun, context); });
		return !isPrevented;
	}

	// ### Focus

	function isTextInput(el) {
		return !!el && (el.tagName == "TEXTAREA" || el.tagName == "INPUT" && NOT_TEXT_INPUTS.indexOf(el.type) == -1);
	}

	function isOnPage(el) {
		// The regions (header, footer, etc) are not attached to the body in the fake DOM
		for (var parent = el; parent; parent = parent.parentNode) {
			if(parent.style && parent.style.display == "none") return false;
			if([elements.header, elements.leftColumn, elements.rightColumn, elements.footer, elements.body, elements.content].indexOf(parent) != -1) return true;
		}
		return false;
	}

	function focusedElement() {
		// Keys go to the input field that has the focus. If the editor thinks that it has the focus at the same time, that's a bug
		var el = document.activeElement;
		if(isTextInput(el) && isOnPage(el)) return el;
		return EDITOR.input ? EDITOR.canvas : el || EDITOR.canvas;
	}

	function focusText() {
		// The text was clicked. But a dialog has the focus until it's closed
		if(isTextInput(document.activeElement)) document.activeElement = EDITOR.canvas;
		if(EDITOR.openDialogs.length == 0) EDITOR.input = true;
	}

	// ### Keyboard

	function keyEvent(key, charCode, keyCode) {
		return Object.assign({charCode: charCode, keyCode: keyCode, which: keyCode || charCode, target: focusedElement()},
			{ctrlKey: key.ctrlKey, shiftKey: key.shiftKey, altKey: key.altKey, metaKey: key.metaKey});
	}

	function editInput(el, text, inputType) {
		// What the browser does with a key in an input field
		var start = el.selectionStart;
		var end = el.selectionEnd;
		if(inputType == "deleteContentBackward" && start == end) start = Math.max(0, start-1);
		if(inputType == "deleteContentForward" && start == end) end++;
		el.value = el.value.slice(0, start) + text + el.value.slice(end);
		el.selectionStart = el.selectionEnd = start + text.length;
		fire("input", {target: el, data: text || null, inputType: inputType});
	}

	function submitForm(el) {
		for (var form = el.parentNode; form; form = form.parentNode) {
			if(form.tagName == "FORM") return fire("submit", {target: form});
		}
	}

	function pressKey(key) {
		MODIFIER_KEYS.forEach(function press(modifier) { if(key[modifier[0]]) fire("keydown", keyEvent(key, 0, modifier[1])); });
		var hasShortcut = key.ctrlKey || key.metaKey || key.altKey;
		var focused = focusedElement();
		var isInput = isTextInput(focused);
		if(fire("keydown", keyEvent(key, 0, key.keyCode)) && !hasShortcut) {
			if(key.isPrintable) {
				var isTyped = fire("keypress", keyEvent(key, key.charCode, 0));
				if(isTyped && isInput && key.keyCode == 13 && focused.tagName == "INPUT") submitForm(focused);
				else if(isTyped && isInput) editInput(focused, key.keyCode == 13 ? "\n" : String.fromCharCode(key.charCode), "insertText");
			}
			else if(isInput && key.keyCode == KEYS.backspace) editInput(focused, "", "deleteContentBackward");
			else if(isInput && key.keyCode == KEYS["delete"]) editInput(focused, "", "deleteContentForward");
		}
		fire("keyup", keyEvent(key, 0, key.keyCode));
		MODIFIER_KEYS.forEach(function release(modifier) { if(key[modifier[0]]) fire("keyup", keyEvent(NO_MODIFIERS, 0, modifier[1])); });
	}

	function typeCharacter(char) {
		if(char == "\n") return pressKey(parseKey("enter"));
		if(char == "\t") return pressKey(parseKey("tab"));
		var key = Object.assign({}, NO_MODIFIERS, {shiftKey: char != char.toLowerCase()});
		var event = keyEvent(key, char.charCodeAt(0), 0);
		if(fire("keypress", event) && isTextInput(event.target)) editInput(event.target, char, "insertText");
		// Input fields look at the value when the key is released, eg. to start searching
		if(isTextInput(event.target)) fire("keyup", keyEvent(key, 0, char.toUpperCase().charCodeAt(0)));
	}

	// ### Mouse

	function mouseEvent(position, modifiers) {
		return Object.assign({button: 0, target: EDITOR.canvas, clientX: position.x, clientY: position.y, offsetX: position.x, offsetY: position.y, pageX: position.x, pageY: position.y}, NO_MODIFIERS, modifiers);
	}

	function positionOnCanvas(row, col) {
		// row and col in the current file (0 based)
		var file = EDITOR.currentFile;
		if(!file) throw new Error("No file is open");
		screen.fullRender(context);
		var visual = col;
		if(row >= 0 && row < file.rows.length) {
			var text = file.rowText(row, false);
			var indentation = file.rows[row].indentation * EDITOR.settings.tabSpace;
			var walker = EDITOR.textWalker(text);
			var found = false;
			while(!walker.done && !found) {
				walker.next();
				if(walker.col >= text.length) break;
				found = walker.col >= col;
			}
			visual = found ? indentation + walker.col + walker.extraSpace : indentation + walker.totalWidth + col;
		}
		return {
			x: Math.round(EDITOR.settings.leftMargin + (visual - file.startColumn) * EDITOR.settings.gridWidth + 1),
			y: Math.round(EDITOR.settings.topMargin + (row - file.startRow) * EDITOR.settings.gridHeight + EDITOR.settings.gridHeight / 2)
		};
	}

	function afterLastClick(callback) {
		// Or it would be a double click
		var wait = lastClick + DOUBLE_CLICK_TIME - session.clock.now();
		if(wait <= 0) return callback(null);
		session.passTime(wait, callback);
	}

	function clickElement(el) {
		var event = {target: el, button: 0, screenX: 1, screenY: 1};
		if(fire("click", event) && el.type == "submit") submitForm(el);
	}

	// ### Finding things

	function regions() {
		// Dialogs are in front of everything else
		return EDITOR.openDialogs.map(function getDiv(dialog) { return dialog.div; }).concat([elements.header, elements.leftColumn, elements.rightColumn, elements.footer, elements.body]);
	}

	function find(matches) {
		var all = regions();
		for (var i=0; i<all.length; i++) {
			var found = screen.findAll(all[i], matches, []);
			if(found.length) return found[0];
		}
		return null;
	}

	function findInput(name) {
		// By id or class
		var el = find(function matches(el) {
			return (el.tagName == "INPUT" || el.tagName == "TEXTAREA" || el.tagName == "SELECT") && (el.getAttribute("id") == name || el.className.split(" ").indexOf(name) != -1);
		});
		if(!el) throw new Error("No input with id or class " + name);
		return el;
	}

	function menuEntries() {
		// All entries in the window menu, also in menus that are not open
		var entries = [];
		(function search(el) {
			if(el.nodeType != 1) return;
			if(el.tagName == "A" && screen.label(el)) entries.push(el);
			(el.childNodes || []).forEach(search);
		})(elements.header);
		return entries;
	}

	return {
		open: function open(filePath, callback) {
			var isOpened = false;
			var error = null;
			EDITOR.openFile(filePath, undefined, function opened(err) {
				isOpened = true;
				error = err;
			});
			(function wait(left) {
				if(isOpened) {
					if(!error) focusText();
					return callback(error);
				}
				if(left == 0) return callback(new Error("EDITOR.openFile did not call back: " + filePath));
				session.passTime(10, function waited(err) { if(err) callback(err); else wait(left-1); });
			})(6000);
		},
		type: function type(text, callback) {
			// Characters outside the BMP (eg. emojis) give one keypress per UTF-16 code unit, like in Chrome
			text.split("").forEach(typeCharacter);
			callback(null);
		},
		key: function key(name, times, callback) {
			for (var i=0; i<times; i++) pressKey(parseKey(name));
			callback(null);
		},
		click: function click(row, col, modifiers, times, callback) {
			afterLastClick(function clickNow(err) {
				if(err) return callback(err);
				var position = positionOnCanvas(row, col);
				fire("mousemove", mouseEvent(position, modifiers));
				for (var i=0; i<times; i++) ["mousedown", "mouseup", "click"].forEach(function each(type) { fire(type, mouseEvent(position, modifiers)); });
				if(times == 2) fire("dblclick", mouseEvent(position, modifiers));
				lastClick = session.clock.now();
				focusText();
				callback(null);
			});
		},
		drag: function drag(fromRow, fromCol, toRow, toCol, callback) {
			afterLastClick(function dragNow(err) {
				if(err) return callback(err);
				var to = positionOnCanvas(toRow, toCol);
				fire("mousedown", mouseEvent(positionOnCanvas(fromRow, fromCol)));
				fire("mousemove", mouseEvent(to));
				session.passTime(50, function release(err) {
					fire("mouseup", mouseEvent(to));
					lastClick = session.clock.now();
					focusText();
					callback(err);
				});
			});
		},
		wheel: function wheel(steps, callback) {
			// Positive is down
			(function turn(left) {
				if(left == 0) return callback(null);
				var delta = steps > 0 ? 53 : -53;
				fire("mousewheel", Object.assign(mouseEvent({x: 300, y: 200}), {deltaX: 0, deltaY: delta, wheelDelta: -delta, wheelDeltaX: 0, wheelDeltaY: -delta, detail: 0}));
				session.passTime(100, function next(err) { if(err) callback(err); else turn(left-1); });
			})(Math.abs(steps));
		},
		clipboard: function clipboard(type, callback) {
			// copy or cut
			var data = null;
			fire(type, {clipboardData: {setData: function setData(format, value) { data = value; }, getData: function getData() { return data; }}, target: EDITOR.canvas});
			if(data !== null) client.clipboard = data;
			callback(null);
		},
		paste: function paste(text, callback) {
			EDITOR.mock("paste", {data: text === undefined ? client.clipboard : text});
			callback(null);
		},
		press: function press(label, callback) {
			var el = find(function matches(el) { return screen.isClickable(el) && (screen.label(el) == label || screen.ownText(el) == label); });
			if(!el) return callback(new Error("Nothing to press with the label " + JSON.stringify(label)));
			clickElement(el);
			callback(null);
		},
		menuLabels: function menuLabels() { return menuEntries().map(screen.label); },
		menu: function menu(label, callback) {
			// The menus don't have to be opened first
			var entry = menuEntries().filter(function hasLabel(el) { return screen.label(el) == label; })[0];
			for (var el = entry; el && !el.onclick && !(el.eventListeners.click && el.eventListeners.click.length); el = el.parentNode) {}
			if(!el) return callback(new Error("No window menu entry " + JSON.stringify(label) + ", there are: " + menuEntries().map(screen.label).join(", ")));
			clickElement(el);
			// What was opened might have taken the focus, eg. "Save as"
			if(!isTextInput(document.activeElement)) focusText();
			callback(null);
		},
		fill: function fill(name, value, callback) {
			// Changes the value of an input field (or a checkbox: "on" or "off")
			var el = findInput(name);
			if(el.type == "checkbox" || el.type == "radio") el.checked = value == "on";
			else el.value = value;
			fire("input", {target: el, data: null, inputType: "insertFromPaste"});
			fire("change", {target: el});
			callback(null);
		},
		focus: function focus(name, callback) {
			// Clicks in an input field. Keys go there until something else is clicked
			var el = findInput(name);
			document.activeElement = el;
			EDITOR.input = false;
			fire("focus", {target: el});
			callback(null);
		},
		resize: function resize(width, height, callback) {
			context.window.innerWidth = context.innerWidth = width;
			context.window.innerHeight = context.innerHeight = height;
			fire("resize", {});
			callback(null);
		}
	};
};
