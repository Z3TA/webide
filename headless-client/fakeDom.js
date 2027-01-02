/*
	A minimal fake DOM for running the editor client in Node (see index.js).

	Usage:
		var createFakeDom = require("./fakeDom.js");
		var dom = createFakeDom({
			onScriptCreated: function(element) {},   // a <script> element was created
			onScriptSrc: function(src, element) {}   // a <script> element got its src set
		});
		dom.document.createElement("div");

	Each call to createFakeDom gives an independent DOM, so it can be tested in isolation.

	Known differences from a browser:
	- Elements are findable with getElementById/getElementsByClassName as soon as they are created,
	  even if they are never attached to a parent. They stop being findable when removed with removeChild,
	  and become findable again when re-attached.
	- Markup assigned to innerHTML is not parsed. It is kept as raw text and shown verbatim by innerHTML/outerHTML.
	- insertBefore with a reference node that is not a child appends instead of throwing,
	  because the editor's "global" elements (index.htm) are not attached to each other in the headless client.
	- removeChild with a node that is not a child returns undefined instead of throwing.
	- innerHTML/outerHTML getters return indented HTML, for debugging.
*/

"use strict";

var VOID_ELEMENTS = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"];
var HTML_INDENT = "  ";

var ELEMENT_NODE = 1;
var TEXT_NODE = 3;

function createFakeDom(options) {
	options = options || {};

	// Need to keep track of all elements so they can get returned by getElementById
	var allElements = [];

	// Browsers look up ids in a map. Searching all elements every time made document.getElementById
	// a big part of the time in the performance tests (eg. plugins that call it on every file change), which a browser would not have
	var idCache = Object.create(null);

	var document = {
		createElement: createElement,
		createTextNode: createTextNode,
		getElementById: getElementWithId,
		getElementsByClassName: function getElementsByClassName(className) {
			return allElements.filter(hasClassNames(className));
		},
		activeElement: null
	};

	return {
		document: document,
		createElement: createElement,
		createTextNode: createTextNode,
		Image: Image,
		getElementWithId: getElementWithId,
		allElements: allElements,
		findAllChildren: findAllChildren,
		serializeNode: serializeNode
	};


	function register(node) {
		if(!node || node.nodeType !== ELEMENT_NODE || node.__registered) return;
		allElements.push(node);
		node.__registered = true;
	}

	function unregister(node) {
		if(!node || !node.__registered) return;
		var index = allElements.indexOf(node);
		if(index != -1) allElements.splice(index, 1);
		node.__registered = false;
	}

	function hasId(el, id) {
		return el.getId() == id || el.id == id || el.attributes.id === id;
	}

	function getElementWithId(id) {
		var cached = idCache[id];
		if(cached && cached.__registered && hasId(cached, id)) return cached;
		for (var i=0; i<allElements.length; i++) {
			if(hasId(allElements[i], id)) {
				idCache[id] = allElements[i];
				return allElements[i];
			}
		}
		return null;
	}

	function createTextNode(data) {
		var textNode = {
			nodeType: TEXT_NODE,
			nodeName: "#text",
			childNodes: [],
			parentNode: null,
			data: String(data)
		};

		Object.defineProperty(textNode, "textContent", {
			get: function () { return textNode.data; },
			set: function (value) { textNode.data = value == null ? "" : String(value); },
			enumerable: false
		});
		Object.defineProperty(textNode, "nodeValue", {
			get: function () { return textNode.data; },
			set: function (value) { textNode.data = value == null ? "" : String(value); },
			enumerable: false
		});

		defineTreeAccessors(textNode);

		return textNode;
	}

	function createElement(elementType) {
		var lowerType = String(elementType).toLowerCase();

		var el = {
			tagName: String(elementType).toUpperCase(),
			nodeType: ELEMENT_NODE,
			attributes: {
				class: ""
			},
			childNodes: [],
			parentNode: null,
			// Listeners are stored so that session.js can click on things. Nothing calls them by itself.
			eventListeners: {},
			addEventListener: function addEventListener(event, fun) {
				if(!el.eventListeners[event]) el.eventListeners[event] = [];
				if(el.eventListeners[event].indexOf(fun) == -1) el.eventListeners[event].push(fun);
			},
			removeEventListener: function removeEventListener(event, fun) {
				var list = el.eventListeners[event];
				if(list && list.indexOf(fun) != -1) list.splice(list.indexOf(fun), 1);
			},
			dispatchEvent: function dispatchEvent(event) {
				return true;
			}
		}
		el.nodeName = el.tagName;

		if(lowerType == "audio" || lowerType == "video") {
			el.currentTime = 0;
			el.paused = true;
			el.play = function play() { el.paused = false; };
			el.pause = function pause() { el.paused = true; };
		}

		Object.defineProperty(el, "children", {
			get: function () {
				return el.childNodes.filter(function(node) { return !isTextNode(node); });
			},
			enumerable: false
		});

		Object.defineProperty(el, "firstChild", {
			get: function () {
				return el.childNodes.length > 0 ? el.childNodes[0] : null;
			},
			enumerable: false
		});

		Object.defineProperty(el, "lastChild", {
			get: function () {
				return el.childNodes.length > 0 ? el.childNodes[el.childNodes.length - 1] : null;
			},
			enumerable: false
		});

		defineTreeAccessors(el);

		Object.defineProperty(el, "className", {
			get: function () {
				return el.attributes.class == null ? "" : String(el.attributes.class);
			},
			set: function (value) {
				el.attributes.class = value == null ? "" : String(value);
			},
			enumerable: true
		});

		el.classList = {};
		el.classList.add = function add() {
			var classNames = getClassNames(el);
			for (var i=0; i<arguments.length; i++) {
				var name = String(arguments[i]);
				if(name != "" && classNames.indexOf(name) == -1) classNames.push(name);
			}
			el.attributes.class = classNames.join(" ");
		}
		el.classList.remove = function remove() {
			var toRemove = Array.prototype.map.call(arguments, String);
			el.attributes.class = getClassNames(el).filter(function(name) {
				return toRemove.indexOf(name) == -1;
			}).join(" ");
		}
		el.classList.contains = function contains(className) {
			return getClassNames(el).indexOf(String(className)) != -1;
		}
		el.classList.toggle = function toggle(className, force) {
			var has = el.classList.contains(className);
			var add = (force === undefined) ? !has : !!force;
			if(add) el.classList.add(className);
			else el.classList.remove(className);
			return add;
		}


		el.addAttribute = function(name) {
			el.attributes[name] = true;
		}
		el.removeAttribute = function(name) {
			delete el.attributes[name]
		}

		el.getElementsByClassName = function getElementsByClassName(className) {
			return findAllChildren([el]).filter(hasClassNames(className));
		}

		el.getElementsByTagName = function getElementsByTagName(tag) {
			var tagName = String(tag).toUpperCase();
			return findAllChildren([el]).filter(function(node) {
				if(node.tagName === undefined) return false;
				return tagName == "*" || node.tagName == tagName;
			});
		}

		el.setAttribute = function setAttribute(attribute, value) {
			el.attributes[attribute] = value;
			if(attribute == "id") el.id = value;
		}
		el.getAttribute = function getAttribute(attribute) {
			// Like a browser: null (not undefined) when the attribute is missing
			return el.attributes.hasOwnProperty(attribute) ? el.attributes[attribute] : null;
		}
		el.hasAttribute = function hasAttribute(attribute) {
			return el.attributes.hasOwnProperty(attribute);
		}

		el.style = {
		}

		el.offsetWidth = 0;
		el.offsetHeight = 0;
		el.clientWidth = 0;
		el.clientHeight = 0;

		el.appendChild = function appendChild(childElement) {
			checkHierarchy(el, childElement);
			detach(childElement);
			el.childNodes.push(childElement);
			childElement.parentNode = el;
			registerSubtree(childElement);
			return childElement;
		}

		el.insertBefore = function insertBefore(newNode, referenceNode) {
			if(referenceNode == null) return el.appendChild(newNode);
			if(newNode === referenceNode) return newNode;

			checkHierarchy(el, newNode);
			// Detach first: newNode might already be a child of el, which shifts the reference index
			detach(newNode);

			var index = el.childNodes.indexOf(referenceNode);
			// Not a child: a browser would throw, but the headless client's global elements
			// are not attached to each other like in index.htm, so append instead.
			if(index == -1) index = el.childNodes.length;

			el.childNodes.splice(index, 0, newNode);
			newNode.parentNode = el;
			registerSubtree(newNode);
			return newNode;
		}

		el.removeChild = function removeChild(childElement) {
			var index = el.childNodes.indexOf(childElement);
			if(index == -1) return;

			el.childNodes.splice(index, 1);
			childElement.parentNode = null;

			// Remove the node and all its children so that they can't be found with document.getElementById
			// But keep them in memory, just not in the DOM tree...
			unregister(childElement);
			findAllChildren([childElement]).forEach(unregister);

			return childElement;
		}

		el.contains = function contains(node) {
			if(node == null) return false;
			if(node === el) return true;
			return findAllChildren([el]).indexOf(node) != -1;
		}

		el.getId = function getId() {
			if(el.id !== undefined) return el.id;
			if(el.attributes["id"] !== undefined) return el.attributes["id"];
			return null;
		}

		el.focus = function() {
			document.activeElement = el;
		}

		el.blur = function() {
			if(document.activeElement === el) document.activeElement = document.body || null;
		}

		el.scrollIntoView = function scrollIntoView() {} // There is no layout, so nothing can be outside the view

		el.getBoundingClientRect = function() {
			return {
				x: 0,
				y: 0,
				width: 0,
				height: 0,
				top: 0,
				right: 0,
				bottom: 0,
				left: 0
			}
		}

		if(lowerType == "canvas") el = createCanvas(el);
		else if(lowerType == "script") {
			if(options.onScriptCreated) options.onScriptCreated(el);
			watchScriptSrc(el);
		}

		watchProperty(el, "innerText", "", function(newValue) {
			//console.log(el.tagName + "#" + el.id + " innerText: " + newValue);
		});

		// Raw (unparsed) markup assigned via innerHTML
		el.__innerHTML = null;

		Object.defineProperty(el, "innerHTML", {
			get: function () {
				// Formatted (indented) HTML of the child tree, for debugging.
				// Markup assigned via the setter is not parsed, so it's shown verbatim.
				return serializeChildren(el, 0);
			},
			set: function (value) {
				// Like a browser: assigning innerHTML replaces all children.
				removeAllChildren(el);
				el.innerText = "";
				var str = (value == null) ? "" : String(value);
				if(str == "") return;
				// Plain text can be represented exactly as a text node.
				// Anything with markup or entities is kept as raw text (we don't parse HTML).
				if(str.indexOf("<") == -1 && str.indexOf("&") == -1) el.appendChild(createTextNode(str));
				else el.__innerHTML = str;
			},
			enumerable: false
		});

		Object.defineProperty(el, "outerHTML", {
			get: function () {
				return serializeNode(el, 0);
			},
			enumerable: false
		});

		Object.defineProperty(el, "textContent", {
			get: function () {
				return getText(el);
			},
			set: function (value) {
				removeAllChildren(el);
				el.innerText = "";
				var str = (value == null) ? "" : String(value);
				if(str != "") el.appendChild(createTextNode(str));
			},
			enumerable: false
		});

		if(lowerType == "select") defineSelectProperties(el);
		else if(lowerType == "option") defineOptionProperties(el);
		else if(lowerType == "input" || lowerType == "textarea") defineTextInputProperties(el);
		else if(lowerType == "img") defineImageProperties(el);

		register(el);

		return el;
	}

	// new Image(width, height)
	function Image(width, height) {
		var img = createElement("img");
		if(width !== undefined) img.width = width;
		if(height !== undefined) img.height = height;
		return img;
	}

	function removeAllChildren(el) {
		while(el.childNodes.length > 0) el.removeChild(el.childNodes[0]);
		el.__innerHTML = null;
	}

	// Removes a node from its current parent (if any) without unregistering it,
	// used when a node is moved with appendChild/insertBefore.
	function detach(node) {
		var parent = node.parentNode;
		if(parent && Array.isArray(parent.childNodes)) {
			var index = parent.childNodes.indexOf(node);
			if(index != -1) parent.childNodes.splice(index, 1);
		}
		node.parentNode = null;
	}

	function registerSubtree(node) {
		register(node);
		if(node && Array.isArray(node.childNodes)) node.childNodes.forEach(registerSubtree);
	}

	function watchScriptSrc(element) {
		var src = element.src || "";
		Object.defineProperty(element, 'src', {
			get: function getSrc() { return src; },
			set: function setSrc(newValue) {
				src = newValue;
				if(options.onScriptSrc) options.onScriptSrc(src, element);
			},
			enumerable: true
		});
	}

	function createCanvas(element) {
		if(element == undefined) element = createElement("canvas");

		var canvas = element;
		var ctx = {
			restore: function() {},
			save: function() {},
			scale: function() {},
			fillRect: function() {},
			clearRect: function () {},
			moveTo: function () {},
			lineTo: function () {},
			stroke: function () {},
			fillText: function() {},
			measureText: function(str) {
				return {
					width: str.length * 10
				}
			},
			beginPath: function() {},
			closePath: function() {},
			drawImage: function() {},
			fill: function () {},
			rect: function() {},
			strokeRect: function() {},
			arc: function() {},
			quadraticCurveTo: function() {},
			translate: function() {},
			setLineDash: function() {},
			commit: function() {},
			createLinearGradient: function() {
				return {addColorStop: function() {}};
			},
			getImageData: function(x, y, width, height) {
				width = Math.max(0, width|0);
				height = Math.max(0, height|0);
				return {width: width, height: height, data: new Uint8ClampedArray(width * height * 4)};
			},
			getContextAttributes: function() {
				return {alpha: true};
			}
		};

		canvas.getContext = function() {
			return ctx;
		};

		return canvas;
	}
}


// Throws like a browser if node is el or one of its ancestors (would create a cycle)
function checkHierarchy(el, node) {
	for (var parent = el; parent; parent = parent.parentNode) {
		if(parent === node) throw new Error("HierarchyRequestError: The new child element (" + node.tagName + ") contains the parent (" + el.tagName + ")");
	}
}

// Setting a (non empty) src calls onload asynchronously, like a browser does when the image has loaded.
// Nothing is actually loaded, so the image has no size.
function defineImageProperties(img) {
	var src = "";
	img.width = 0;
	img.height = 0;
	img.naturalWidth = 0;
	img.naturalHeight = 0;
	img.complete = true;
	Object.defineProperty(img, "src", {
		get: function () { return src; },
		set: function (value) {
			src = (value == null) ? "" : String(value);
			if(src == "") return;
			img.complete = false;
			setTimeout(function imageLoaded() {
				img.complete = true;
				if(typeof img.onload == "function") img.onload({type: "load", target: img});
			}, 0);
		},
		enumerable: true
	});
}

// value, selectionStart/selectionEnd and (for input) type
function defineTextInputProperties(el) {
	var isInput = (el.tagName == "INPUT");
	var value = null; // null until set (then the attribute/text content is no longer the value, like in a browser)

	el.selectionStart = 0;
	el.selectionEnd = 0;
	el.select = function select() { el.setSelectionRange(0, el.value.length); };
	el.setSelectionRange = function setSelectionRange(start, end) {
		el.selectionStart = Math.min(start, el.value.length);
		el.selectionEnd = Math.min(end, el.value.length);
	};

	Object.defineProperty(el, "value", {
		get: function () {
			if(value !== null) return value;
			if(isInput) return el.hasAttribute("value") ? String(el.getAttribute("value")) : "";
			return el.textContent;
		},
		set: function (newValue) {
			value = (newValue == null) ? "" : String(newValue);
			// Like a browser: setting the value moves the caret to the end
			el.selectionStart = value.length;
			el.selectionEnd = value.length;
		},
		enumerable: true
	});

	el.disabled = false;
	if(isInput) {
		el.checked = false; // (Not undefined, some code checks === false)
		Object.defineProperty(el, "type", {
			get: function () {
				return el.hasAttribute("type") ? String(el.getAttribute("type")).toLowerCase() : "text";
			},
			set: function (newType) {
				el.setAttribute("type", String(newType));
			},
			enumerable: true
		});
	}
}

// select.options, selectedIndex and value (no events, no optgroup.disabled etc)
function defineSelectProperties(select) {
	Object.defineProperty(select, "options", {
		get: function () { return select.getElementsByTagName("option"); },
		enumerable: false
	});
	Object.defineProperty(select, "selectedIndex", {
		get: function () {
			var options = select.options;
			for (var i=0; i<options.length; i++) {
				if(options[i].selected) return i;
			}
			// A drop-down (not multiple, size <= 1) always has a selected option: the first one
			var size = parseInt(select.getAttribute("size")) || 0;
			if(options.length > 0 && !select.hasAttribute("multiple") && size <= 1) return 0;
			return -1;
		},
		set: function (index) {
			select.options.forEach(function(option, i) {
				option.selected = (i == index);
			});
		},
		enumerable: false
	});
	Object.defineProperty(select, "value", {
		get: function () {
			var option = select.options[select.selectedIndex];
			return option ? option.value : "";
		},
		set: function (value) {
			var found = false;
			select.options.forEach(function(option) {
				option.selected = !found && option.value == String(value);
				if(option.selected) found = true;
			});
		},
		enumerable: false
	});
}

function defineOptionProperties(option) {
	option.selected = false;
	Object.defineProperty(option, "text", {
		get: function () {
			// Like a browser: strip and collapse ASCII whitespace (but not &nbsp;)
			return option.textContent.replace(/[ \t\n\f\r]+/g, " ").replace(/^ | $/g, "");
		},
		set: function (value) { option.textContent = value; },
		enumerable: false
	});
	Object.defineProperty(option, "value", {
		get: function () { return option.hasAttribute("value") ? String(option.getAttribute("value")) : option.text; },
		set: function (value) { option.setAttribute("value", String(value)); },
		enumerable: false
	});
}

// parentElement, nextSibling and previousSibling, computed from parentNode.childNodes.
// Read-only and non-enumerable (so they don't show up in console.log or create JSON cycles).
function defineTreeAccessors(node) {
	Object.defineProperty(node, "parentElement", {
		get: function () {
			var parent = node.parentNode;
			return (parent && parent.nodeType === ELEMENT_NODE) ? parent : null;
		},
		enumerable: false
	});
	Object.defineProperty(node, "nextSibling", {
		get: function () { return getSibling(node, 1); },
		enumerable: false
	});
	Object.defineProperty(node, "previousSibling", {
		get: function () { return getSibling(node, -1); },
		enumerable: false
	});
}

function getSibling(node, offset) {
	var parent = node.parentNode;
	if(!parent || !Array.isArray(parent.childNodes)) return null;
	var index = parent.childNodes.indexOf(node);
	if(index == -1) return null;
	var sibling = parent.childNodes[index + offset];
	return sibling === undefined ? null : sibling;
}

function getClassNames(el) {
	var value = el.attributes.class;
	if(value == null) return [];
	return String(value).split(/\s+/).filter(Boolean);
}

// Returns a filter function matching elements that have all the (space separated) class names
function hasClassNames(className) {
	var wanted = String(className).split(/\s+/).filter(Boolean);
	return function(node) {
		if(wanted.length == 0 || !node || !node.attributes) return false;
		var classNames = getClassNames(node);
		return wanted.every(function(name) { return classNames.indexOf(name) != -1; });
	};
}

function watchProperty(el, prop, defaultValue, callback) {
	var value = defaultValue;
	Object.defineProperty(el, prop, {
		get: function () { return value; },
		set: function (newValue) {
			value = newValue;
			if(callback) callback(newValue);
		},
		enumerable: true
	});
}

function findAllChildren(nodes) {
	var allChildren = [];

	nodes.forEach(recursiveFindChildren);

	return allChildren;

	function recursiveFindChildren(node) {

		if(node.childNodes == undefined) throw new Error("Node has no childNodes! node=" + JSON.stringify(node));

		node.childNodes.forEach(function (childNode) {
			allChildren.push(childNode);
			recursiveFindChildren(childNode);
		});
	}
}

function isTextNode(node) {
	if(!node) return false;
	if(node.nodeType === TEXT_NODE) return true;
	return node.tagName === undefined && node.data !== undefined;
}

function hasRawHtml(node) {
	return node.__innerHTML !== null && node.__innerHTML !== undefined;
}

function decodeBasicEntities(str) {
	return str.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, "\u00a0").replace(/&amp;/g, "&");
}

function getText(node) {
	if(isTextNode(node)) return String(node.data);
	if(!node) return "";

	var text = "";
	if(hasRawHtml(node)) text += decodeBasicEntities(node.__innerHTML.replace(/<[^>]*>/g, ""));
	else if((node.childNodes || []).length == 0 && node.innerText) text += String(node.innerText);

	(node.childNodes || []).forEach(function(child) {
		text += getText(child);
	});

	return text;
}

function escapeHtmlText(str) {
	return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlAttr(str) {
	return escapeHtmlText(str).replace(/"/g, "&quot;");
}

function serializeAttributes(el) {
	var attrs = {};
	var attributes = el.attributes || {};
	for(var name in attributes) attrs[name] = attributes[name];

	// Properties that are set directly instead of via setAttribute
	if(el.id !== undefined && el.id !== null && el.id !== "" && attrs.id === undefined) attrs.id = el.id;
	if(el.style && attrs.style === undefined) {
		var css = Object.keys(el.style).filter(function(key) {
			var val = el.style[key];
			return val !== undefined && val !== null && val !== "" && typeof val != "function";
		}).map(function(key) {
			var cssName = key.replace(/[A-Z]/g, function(c) { return "-" + c.toLowerCase(); });
			return cssName + ": " + el.style[key];
		}).join("; ");
		if(css) attrs.style = css;
	}
	if(typeof attrs.class == "string") attrs.class = attrs.class.trim().replace(/\s+/g, " ");

	var str = "";
	for(var attrName in attrs) {
		var value = attrs[attrName];
		if(value === undefined || value === null || value === false || typeof value == "function") continue;
		if(attrName == "class" && value === "") continue;
		if(value === true) str += " " + attrName;
		else str += " " + attrName + '="' + escapeHtmlAttr(value) + '"';
	}
	return str;
}

function serializeChildren(el, depth) {
	var indent = HTML_INDENT.repeat(depth);
	var lines = [];

	if(hasRawHtml(el)) {
		el.__innerHTML.split(/\r?\n/).forEach(function(line) {
			lines.push(indent + line);
		});
	}
	else if(el.childNodes.length == 0 && el.innerText) {
		lines.push(indent + escapeHtmlText(el.innerText));
	}

	el.childNodes.forEach(function(child) {
		lines.push(serializeNode(child, depth));
	});

	return lines.join("\n");
}

function serializeNode(node, depth) {
	depth = depth || 0;
	var indent = HTML_INDENT.repeat(depth);

	if(isTextNode(node)) return indent + escapeHtmlText(node.data);
	if(!node || node.tagName === undefined) return indent + "<!-- unknown node: " + escapeHtmlText(String(node)) + " -->";

	var tag = node.tagName.toLowerCase();
	var open = indent + "<" + tag + serializeAttributes(node) + ">";

	if(VOID_ELEMENTS.indexOf(tag) != -1) return open;

	var close = "</" + tag + ">";
	var hasRaw = hasRawHtml(node);
	var children = node.childNodes || [];

	// Keep short leaf content on one line: <b>text</b>
	if(children.length == 0 && !hasRaw && !node.innerText) return open + close;
	if(children.length == 0 && !hasRaw && String(node.innerText).indexOf("\n") == -1) return open + escapeHtmlText(node.innerText) + close;
	if(children.length == 1 && !hasRaw && isTextNode(children[0]) && String(children[0].data).indexOf("\n") == -1) {
		return open + escapeHtmlText(children[0].data) + close;
	}

	return open + "\n" + serializeChildren(node, depth + 1) + "\n" + indent + close;
}

module.exports = createFakeDom;
