/*
	window.open for the headless client, so that the tests that open a window (eg. the WYSIWYG preview) can run.

	The new window is a real DOM (jsdom). It loads the page from the server and runs the scripts in it.
	The fake DOM (fakeDom.js) can't do that, it doesn't parse HTML.

	Like in a browser, the window starts as about:blank and the page arrives later in the same window,
	so what the opener has added to the window before that (event listeners, console.log) is kept.

	Known differences from a browser:
	- There is no real layout. Every element is on a row of its own, in document order
	- contenteditable elements do not react to keys, and execCommand does not exist
	- innerText is the same as textContent
	- Links and location= do nothing, and a window with the same name is not reused
	- It uses real time and the real network, so it does not work in scripts (drive.js)
*/

"use strict";

var ROW_HEIGHT = 20;

module.exports = function createWindowOpener(options) {
	/*
		options:
		opener: the window of the editor
		console: where the errors and logs from the new windows are printed
		onOpen: function(url) called each time a window is opened
	*/

	return open;

	function open(url, name) {
		url = url ? new URL(url, options.opener.location.href).href : "about:blank";

		options.onOpen(url);

		var jsdom = requireJsdom();
		var virtualConsole = new jsdom.VirtualConsole();
		["log", "info", "warn", "error", "debug"].forEach(function printWhatThePageLogs(method) {
			virtualConsole.on(method, function pageLogged() {
				options.console.log("window " + name + ": " + Array.prototype.map.call(arguments, String).join(" "));
			});
		});
		// Errors in the page's scripts. They are also sent as an error event to the window
		virtualConsole.on("jsdomError", function pageError(err) {
			if(err.type != "not implemented") options.console.warn("window " + name + ": " + err.message);
		});

		var dom = new jsdom.JSDOM("", {url: "about:blank", runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: virtualConsole});
		var win = dom.window;
		var blankPageHasLoaded = false;
		var pageHtml = null;
		var pageIsShown = false;
		var isClosed = false;

		// The opener should only get the load event of the page, not of the blank page. (Added first, so that it can stop the others)
		win.addEventListener("load", function blankPageLoaded(loadEvent) {
			if(pageIsShown) return;
			loadEvent.stopImmediatePropagation();
			blankPageHasLoaded = true;
			showPage();
		}, true);

		win.name = name || "";
		win.opener = options.opener;
		win.focus = function focus() {};
		win.blur = function blur() {};
		win.scrollTo = function scrollTo() {};
		win.moveTo = function moveTo(x, y) {
			win.screenX = win.screenLeft = x;
			win.screenY = win.screenTop = y;
		};
		win.resizeTo = function resizeTo(width, height) {
			win.innerWidth = width;
			win.innerHeight = height;
		};
		win.open = function openFromPopup(otherUrl, otherName) {
			// Used for giving the focus back to the editor
			if(otherName && otherName == options.opener.name) return options.opener;
			return open(otherUrl, otherName);
		};
		addInnerText(win);
		addSimpleLayout(win);

		var closeDom = win.close;
		Object.defineProperty(win, "closed", {get: function getClosed() { return isClosed; }, configurable: true});
		win.close = function close() {
			if(isClosed) return;
			isClosed = true;
			win.dispatchEvent(new win.Event("beforeunload", {cancelable: true}));
			win.dispatchEvent(new win.Event("unload"));
			// Later, as the code that closes the window might still use it
			setTimeout(function closeLater() { closeDom.call(win); }, 0);
		};

		if(url != "about:blank") {
			fetch(url).then(function gotResponse(resp) {
				return resp.text();
			}).then(function gotHtml(html) {
				pageHtml = html;
				showPage();
			}, function unableToLoad(err) {
				options.console.warn("window " + name + ": Unable to load " + url + " Error: " + err.message);
			});
		}

		return win;

		function showPage() {
			if(!blankPageHasLoaded || pageHtml == null || isClosed) return;
			pageIsShown = true;
			dom.reconfigure({url: url});
			win.document.open();
			win.document.write(pageHtml);
			win.document.close();
		}
	}
};

function requireJsdom() {
	try {
		return require("jsdom");
	}
	catch(err) {
		if(err.code != "MODULE_NOT_FOUND") throw err;
		throw new Error("window.open in the headless client needs jsdom. Install it with: npm install --prefix headless-client");
	}
}

function addInnerText(win) {
	Object.defineProperty(win.HTMLElement.prototype, "innerText", {
		get: function getInnerText() { return this.textContent; },
		set: function setInnerText(text) { this.textContent = text; },
		configurable: true
	});
}

function addSimpleLayout(win) {
	// So that the element at the position of an element is that element (the WYSIWYG editor saves and restores the caret that way)
	win.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
		var top = Array.prototype.indexOf.call(win.document.getElementsByTagName("*"), this) * ROW_HEIGHT;
		return {x: 0, y: top, left: 0, top: top, right: win.innerWidth, bottom: top + ROW_HEIGHT, width: win.innerWidth, height: ROW_HEIGHT};
	};
	win.Document.prototype.elementFromPoint = function elementFromPoint(x, y) {
		return win.document.getElementsByTagName("*")[Math.floor(y / ROW_HEIGHT)] || null;
	};
	win.Element.prototype.scrollIntoView = function scrollIntoView() {};
}
