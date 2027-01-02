/*

	Turns what an editor shows into text.

	text: The rows of the render buffer after the pre-renders, captured by a renderer that the editor calls like any other.
	      Indentation, tabs and wide characters take as many columns as the editor gives them.
	canvas: What has actually been drawn with fillText/fillRect, including partial redraws (finds stale pixels)
	dialogs, layout: From the fake DOM

*/

var PLACEHOLDER = "□";

function setup(context) {
	// Must be called once for each editor, after it has loaded
	var EDITOR = context.EDITOR;
	var view = {buffer: null, cells: {}};

	// Runs last, so it sees what the other renderers were given
	EDITOR.addRender(function headlessCaptureRender(ctx, buffer, file, screenStartRow) {
		view.buffer = buffer;
	}, 1000000);

	recordCanvas(EDITOR, view);

	return view;
}

function recordCanvas(EDITOR, view) {
	// Keeps a grid of characters in sync with what is drawn on the main canvas
	var ctx = EDITOR.canvasContext;
	if(!ctx) return;
	var fillText = ctx.fillText;
	var fillRect = ctx.fillRect;
	var drawImage = ctx.drawImage;

	ctx.fillText = function recordText(text, x, y) {
		var gridWidth = EDITOR.settings.gridWidth;
		var row = Math.floor((y - EDITOR.settings.topMargin) / EDITOR.settings.gridHeight);
		var col = Math.round((x - EDITOR.settings.leftMargin) / gridWidth);
		if(!view.cells[row]) view.cells[row] = {};
		var chars = Array.from(String(text));
		for (var i=0; i<chars.length; i++) view.cells[row][col+i] = chars[i];
		return fillText.apply(this, arguments);
	};

	ctx.drawImage = function recordCopy(image, sx, sy, sWidth, sHeight, dx, dy) {
		// When scrolling, the editor copies the part of the canvas that stays visible up or down
		if(image === EDITOR.canvas && arguments.length == 9) {
			var gridHeight = EDITOR.settings.gridHeight;
			var ratio = EDITOR.view.canvasWidth ? sWidth / EDITOR.view.canvasWidth : 1; // The source is in real pixels
			var moveRows = Math.round((dy - sy / ratio) / gridHeight);
			var firstRow = Math.floor((sy / ratio - EDITOR.settings.topMargin) / gridHeight + 0.5);
			var lastRow = firstRow + Math.ceil(sHeight / ratio / gridHeight);
			var moved = {};
			for (var row=firstRow; row<=lastRow; row++) moved[row + moveRows] = Object.assign({}, view.cells[row]);
			Object.keys(moved).forEach(function paste(row) { view.cells[row] = moved[row]; });
		}
		return drawImage.apply(this, arguments);
	};

	ctx.fillRect = function recordRect(x, y, width, height) {
		var rect = [x, y, width, height];
		var gridWidth = EDITOR.settings.gridWidth;
		var gridHeight = EDITOR.settings.gridHeight;
		// The last row and column can be partly outside the canvas
		if(x + width >= EDITOR.view.canvasWidth) width += gridWidth;
		if(y + height >= EDITOR.view.canvasHeight) height += gridHeight;
		// Only rectangles that cover whole cells clear them (eg. not the caret or underlines)
		if(width >= gridWidth && height >= gridHeight) {
			Object.keys(view.cells).forEach(function clearRow(row) {
				var top = EDITOR.settings.topMargin + row * gridHeight;
				if(top < y - 1 || top + gridHeight > y + height + 1) return;
				Object.keys(view.cells[row]).forEach(function clearCell(col) {
					var left = EDITOR.settings.leftMargin + col * gridWidth;
					if(left >= x - 1 && left + gridWidth <= x + width + 1) delete view.cells[row][col];
				});
			});
		}
		return fillRect.apply(this, rect);
	};
}

function fullRender(context) {
	var EDITOR = context.EDITOR;
	if(!EDITOR.currentFile) return;
	if(EDITOR.shouldResize) EDITOR.resize();
	EDITOR.render(EDITOR.currentFile, undefined, undefined, undefined, undefined, undefined, true);
}

function canvasRows(context, view) {
	var EDITOR = context.EDITOR;
	var rows = [];
	for (var row=0; row<EDITOR.view.visibleRows; row++) {
		var cells = view.cells[row] || {};
		var cols = Object.keys(cells).map(Number).filter(function onScreen(col) {
			return col >= 0 && EDITOR.settings.leftMargin + col * EDITOR.settings.gridWidth < EDITOR.view.canvasWidth;
		});
		var str = "";
		var max = cols.length ? Math.max.apply(null, cols) : -1;
		for (var col=0; col<=max; col++) str += cells[col] === undefined ? " " : cells[col];
		rows.push(str.replace(/\s+$/, ""));
	}
	while(rows.length && rows[rows.length-1] == "") rows.pop();
	return rows;
}

function layoutRow(context, bufferRow, caretCol) {
	// Turns one row of the render buffer into the columns the editor gives it
	var EDITOR = context.EDITOR;
	var UTIL = context.UTIL;
	var indentationColumns = bufferRow.indentation * EDITOR.settings.tabSpace;
	var str = new Array(indentationColumns + 1).join(" ");
	var special = [];
	var caretX = null;
	var caretInside = false;
	var marks = {}; // column: {color, bgColor, wave, circle}
	var previousCol = -1;

	var walker = EDITOR.textWalker(bufferRow.text);
	while(!walker.done) {
		walker.next();
		if(walker.col >= bufferRow.text.length) break;
		var x = indentationColumns + walker.col + walker.extraSpace;
		if(caretCol !== null) {
			if(walker.col == caretCol) caretX = x;
			else if(previousCol < caretCol && walker.col > caretCol) {
				caretX = x;
				caretInside = true;
			}
		}
		previousCol = walker.col;

		var char = walker.char;
		var width = walker.charWidth;
		var shown = char;
		if(char == "\t") shown = "→" + new Array(Math.max(width, 1)).join(" ");
		else if(!/^[ -~]$/.test(char)) {
			shown = new Array(Math.max(width, 0) + 1).join(PLACEHOLDER);
			special.push({col: walker.col, x: x, char: char, width: width});
		}
		while(Array.from(str).length < x) str += " ";
		str += shown;

		["color", "bgColor", "wave", "circle"].forEach(function addMark(name) {
			var value = bufferRow[name] && bufferRow[name][walker.col];
			if(value) {
				if(!marks[x]) marks[x] = {};
				marks[x][name] = {value: value, width: width};
			}
		});
	}

	if(caretCol !== null && caretX === null) {
		caretX = Array.from(str).length;
		if(previousCol >= 0 && caretCol < bufferRow.text.length) caretInside = true;
	}

	return {text: str, special: special, caretX: caretX, caretInside: caretInside, marks: marks, indentationColumns: indentationColumns};
}

function codepoints(str) {
	return Array.from(str).map(function codepoint(c) {
		var hex = c.codePointAt(0).toString(16).toUpperCase();
		while(hex.length < 4) hex = "0" + hex;
		return "U+" + hex;
	}).join(" ");
}

function padLeft(str, length) {
	str = String(str);
	while(str.length < length) str = " " + str;
	return str;
}

function textScreen(context, view, options) {
	options = options || {};
	var EDITOR = context.EDITOR;
	var file = EDITOR.currentFile;
	if(!file) return "(no file open)";

	view.buffer = null;
	fullRender(context);

	var out = [];
	var caret = file.caret;
	out.push("file=" + file.path + " caret=" + (caret.row+1) + ":" + caret.col + " index=" + caret.index + (caret.eol ? " eol" : "") + (caret.eof ? " eof" : "") +
		" scroll=" + file.startRow + "," + file.startColumn + " rows=" + file.rows.length + " changed=" + !!file.changed + " saved=" + !!file.isSaved);

	if(!view.buffer) {
		out.push("(nothing rendered)");
		return out.join("\n");
	}

	var styleRows = [];
	var legend = {};
	var specials = [];
	var styleLetters = "abcdefghijklmnopqrstuvwxyz";

	function letterFor(value) {
		if(!legend[value]) legend[value] = styleLetters.charAt(Object.keys(legend).length % styleLetters.length);
		return legend[value];
	}

	var visibleStart = file.startColumn;
	var visibleEnd = file.startColumn + EDITOR.view.visibleColumns;

	view.buffer.forEach(function eachRow(bufferRow) {
		var isCaretRow = bufferRow.row == caret.row;
		var row = layoutRow(context, bufferRow, isCaretRow ? caret.col : null);
		var chars = Array.from(row.text);
		var text = row.text;
		var shift = 0; // Columns added by the markers in front of a position
		if(chars.length > visibleEnd) text = chars.slice(0, visibleEnd).join("") + "⟩" + chars.slice(visibleEnd).join("");
		if(visibleStart > 0 && chars.length > 0) {
			var parts = Array.from(text);
			text = parts.slice(0, visibleStart).join("") + "⟨" + parts.slice(visibleStart).join("");
			shift = 1;
		}
		var prefix = padLeft(bufferRow.lineNumber, 3) + " |";
		out.push(prefix + text);
		if(isCaretRow) {
			var x = row.caretX + (row.caretX >= visibleStart ? shift : 0) + (row.caretX >= visibleEnd && chars.length > visibleEnd ? 1 : 0);
			out.push("    |" + new Array(x + 1).join(" ") + "^" + (row.caretInside ? " (caret is INSIDE a character)" : ""));
		}
		row.special.forEach(function addSpecial(s) {
			specials.push(" " + bufferRow.lineNumber + ":" + s.col + " at column " + s.x + " = " + codepoints(s.char) + " (width " + s.width + ")");
		});
		if(options.styles) {
			var line = [];
			Object.keys(row.marks).forEach(function mark(x) {
				var m = row.marks[x];
				var value = [m.color && ("color:" + m.color.value), m.bgColor && ("bg:" + m.bgColor.value), m.wave && "wave", m.circle && "circle"].filter(Boolean).join(" ");
				var width = (m.color || m.bgColor || m.wave || m.circle).width;
				for (var i=0; i<width; i++) line[Number(x)+i] = letterFor(value);
			});
			var str = "";
			for (var i=0; i<line.length; i++) str += line[i] || " ";
			if(str.trim()) styleRows.push(prefix + str);
		}
	});

	if(specials.length) out.push("--- non-ascii", specials.join("\n"));

	if(file.selected && file.selected.length) {
		out.push("--- selection");
		file.selected.forEach(function addSelection(range) {
			out.push(" " + range.start + "-" + range.end + " " + JSON.stringify(file.text.slice(range.start, range.end+1)));
		});
	}

	if(options.styles) {
		out.push("--- styles", styleRows.join("\n"));
		out.push("--- legend", Object.keys(legend).map(function entry(value) { return " " + legend[value] + " = " + value; }).join("\n"));
	}

	return out.join("\n");
}

// ### DOM

function isHidden(el) {
	return el.style && el.style.display == "none";
}

function decodeMarkup(str) {
	return String(str).replace(/<br[^>]*>/gi, "\n").replace(/<[^>]*>/g, "")
		.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

function textOf(el) {
	// The text directly in this element
	if(el.__innerHTML !== null && el.__innerHTML !== undefined) return decodeMarkup(el.__innerHTML);
	var nodes = el.childNodes || [];
	if(nodes.length == 0) return el.innerText ? String(el.innerText) : "";
	return nodes.filter(function isText(node) { return node.nodeType == 3; }).map(function data(node) { return node.data; }).join("");
}

function fullText(el) {
	if(el.nodeType == 3) return el.data;
	if(el.__innerHTML !== null && el.__innerHTML !== undefined) return decodeMarkup(el.__innerHTML);
	if((el.childNodes || []).length == 0) return textOf(el);
	return el.childNodes.map(fullText).join("");
}

function links(el, found) {
	// Links made by assigning markup to innerHTML (the fake DOM does not parse it)
	if(el.__innerHTML) {
		var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
		var match;
		while((match = re.exec(el.__innerHTML)) !== null) {
			var href = match[1].match(/href=("([^"]*)"|'([^']*)')/);
			found.push({text: decodeMarkup(match[2]), href: href ? (href[2] || href[3]) : ""});
		}
	}
	(el.childNodes || []).forEach(function child(node) { if(node.nodeType == 1) links(node, found); });
	return found;
}

function findAll(el, test, found) {
	if(el.nodeType == 1 && !isHidden(el)) {
		if(test(el)) found.push(el);
		(el.childNodes || []).forEach(function child(node) { findAll(node, test, found); });
	}
	return found;
}

function isClickable(el) {
	return el.tagName == "BUTTON" || el.tagName == "A" || el.tagName == "INPUT" || el.tagName == "SELECT" || el.onclick ||
		(el.eventListeners && el.eventListeners.click && el.eventListeners.click.length > 0);
}

function label(el) {
	return (fullText(el).trim() || el.value || el.title || el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("id") || "").replace(/\s+/g, " ").trim();
}

function outline(el, depth, lines) {
	if(el.nodeType != 1 || isHidden(el) || el.tagName == "CANVAS" || el.tagName == "SCRIPT") return;
	var id = el.getAttribute("id");
	var className = el.className;
	var text = textOf(el).replace(/\s+/g, " ").trim();
	if(text.length > 60) text = text.slice(0, 60) + "…";
	var isInput = el.tagName == "INPUT" || el.tagName == "TEXTAREA" || el.tagName == "SELECT";

	// Elements that don't say anything by themselves are left out, and their children move up
	var interesting = text || id || isInput || el.tagName == "BUTTON" || el.tagName == "LI";
	var children = [];
	(el.childNodes || []).forEach(function child(node) { outline(node, interesting ? depth+1 : depth, children); });
	if(interesting) {
		var name = el.tagName.toLowerCase();
		if(id) name += "#" + id;
		if(className) name += "." + className.split(/\s+/).join(".");
		lines.push(new Array(depth + 1).join(" ") + name + (text ? ' "' + text + '"' : "") +
			(isInput ? " value=" + JSON.stringify(el.value || "") : "") + (el.checked ? " checked" : "") + (el.disabled ? " disabled" : ""));
	}
	Array.prototype.push.apply(lines, children);
}

function dialogsScreen(context) {
	var out = [];
	context.EDITOR.openDialogs.forEach(function eachDialog(dialog, i) {
		out.push("--- dialog " + (i+1) + " [code=" + dialog.code + (dialog.escapeable ? "" : ", not escapeable") + "]");
		(dialog.div.childNodes || []).forEach(function eachChild(child) {
			if(child.className == "message") out.push(" " + decodeMarkup(dialog.message).replace(/\n/g, "\n "));
		});
		var controls = findAll(dialog.div, function clickable(el) { return el !== dialog.div && isClickable(el) && el.className != "send"; }, []);
		if(controls.length) out.push(" " + controls.map(function show(el) {
			if(el.tagName == "INPUT" || el.tagName == "TEXTAREA") return "input(" + JSON.stringify(el.value || "") + ")";
			return "[" + label(el) + "]";
		}).join(" "));
		links(dialog.div, []).forEach(function showLink(link) { out.push(" link [" + link.text + "] -> " + link.href); });
	});
	return out.join("\n");
}

function layoutScreen(elements, names) {
	var out = [];
	names.forEach(function eachRegion(name) {
		var lines = [];
		(elements[name].childNodes || []).forEach(function child(node) { outline(node, 0, lines); });
		out.push("--- " + name + (isHidden(elements[name]) ? " (hidden)" : ""));
		if(lines.length) out.push(lines.join("\n"));
	});
	return out.join("\n");
}

module.exports = {
	setup: setup,
	fullRender: fullRender,
	textScreen: textScreen,
	canvasRows: canvasRows,
	dialogsScreen: dialogsScreen,
	layoutScreen: layoutScreen,
	findAll: findAll,
	isClickable: isClickable,
	label: label,
	ownText: function ownText(el) { return textOf(el).replace(/\s+/g, " ").trim(); } // Without the text of its children
};
