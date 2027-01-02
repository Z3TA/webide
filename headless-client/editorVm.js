/*

	Loads the editor (the client code in this folder) into a vm context of its own, with a fake DOM.
	Call createEditor() several times to run several editors in the same process (see session.js)

*/

var vm = require('node:vm');
var fs = require("fs");
var createFakeDom = require("./fakeDom.js");

// Test files that need a real browser (eg. a popup window with a live DOM), which the fake DOM doesn't provide
// (Declared up here because scripts can be loaded while the editor starts, before the rest of this file has run)
var SKIP_IN_HEADLESS = [
	"client/tests/testWysiwygEditor.js"
];


// Compiled scripts are reused, so that only the first editor in a process pays for compiling
var compiledScripts = {};
function compile(path, code) {
	var cached = compiledScripts[path];
	if(!cached || cached.code != code) cached = compiledScripts[path] = {code: code, script: new vm.Script(code, {filename: path})};
	return cached.script;
}

module.exports = function createEditor(options) {
	/*
		options:
		queryString: eg. "user=ltest1&pw=123"
		timers: {setTimeout, clearTimeout, setInterval, clearInterval} (default: the real ones)
		console: {log, warn, error} used by the editor (default: prints to stdout/stderr)
		deviceAlias: the deviceAlias cookie (default "headless", "" for none)
		localStorage: {name: value} what the browser has saved since the last time (default: nothing)
		skipModules: don't load ES modules (tree-sitter). Node never frees a vm context that has had a module in it
		prepare: function(context) called after the core scripts have been loaded, before the plugins
	*/
	options = options || {};
	var hostConsole = options.console ? options.console : console;

	var scriptTags = 0;
	var scriptTagsLoaded = 0;
	var pendingModuleLoads = 0;
	var pendingAsyncInits = 0;
	var moduleCache = {}; // Modules belong to a vm context, so each editor has its own

	var createFakeDom = require("./fakeDom.js");
	var dom = createFakeDom({
		onScriptCreated: function(element) {
			scriptTags++;
		},
		onScriptSrc: function(src, element) {
			var path = "client" + src;
			// Check for relative paths like ../
			if(src.slice(0,3) == "../") {
				path = "client" +  src.slice(2);
			}
			dynamicLoadScript(path, element);
		}
	});
	var createElement = dom.createElement;

	// Some elements that the editor expects (in index.htm)
	var globalElements = {
		fileInput: createElement("input"),
		directoryInput: createElement("input"),
		contextmenu: createElement("ul"),
		contextmenuTemp: createElement("ul"),
		contextmenuGeneral: createElement("ul"),
	
		wireframe: createElement("div"),
		header: createElement("div"),
		windowMenuHeight: createElement("div"),
		columns: createElement("div"),
		leftColumn: createElement("div"),
		content: createElement("div"),
		editorCanvas: createElement("canvas"),
		dashboard: createElement("div"),
		rightColumn: createElement("div"),

		footer: createElement("div"),
		virtualKeyboard2: createElement("div"),
		progress: createElement("progress"),

		body: createElement("body"),
		head: createElement("head"),

		loginScreen: createElement("div"),
		loginAsGuest: createElement("button"),
		loginMessage: createElement("div"),
		backend_url: createElement("input"),
		nat_code: createElement("input"),
		connectButton: createElement("button"),
		loginButton: createElement("button"),
		fileSaveAs:createElement("input"),
	};

	var globalEvents = {};
	function addGlobalEventListener(event, fun) {
		//console.log("addGlobalEventListener: event=" + event + " fun=" + fun.name);
		if(globalEvents[event] == undefined) {
			globalEvents[event] = [];
		}
		globalEvents[event].push(fun);
	}

	// Put any browser context here
	var interfaceContext = {
		DISPLAY_MODE: "headless"
	};


	// Give the global elements the same id and class as in index.htm (some code checks eg. className == "fileCanvas")
	(function copyAttributesFromIndexHtml() {
		var html = require("fs").readFileSync("client/index.htm", "utf8");
		Object.keys(globalElements).forEach(function(id) {
			var tag = html.match(new RegExp('<[a-z]+\\b[^>]*\\bid="' + id + '"[^>]*>'));
			if(!tag) return;
			globalElements[id].setAttribute("id", id);
			var classAttr = tag[0].match(/\bclass="([^"]*)"/);
			if(classAttr) globalElements[id].setAttribute("class", classAttr[1]);
		});
	})();

	interfaceContext.document = dom.document;
	interfaceContext.document.getElementById = function getElementById(id) {
		if(globalElements.hasOwnProperty(id)) return globalElements[id];
		return dom.getElementWithId(id);
	};
	// Like in a browser: setting document.cookie adds or changes one cookie (attributes like path and expires are ignored), reading it gives all cookies
	(function fakeCookieJar() {
		var cookies = {deviceAlias: options.deviceAlias === undefined ? "headless" : options.deviceAlias};
		if(!cookies.deviceAlias) delete cookies.deviceAlias;
		Object.defineProperty(interfaceContext.document, "cookie", {
			get: function getCookies() {
				return Object.keys(cookies).map(function nameValue(name) { return name + "=" + cookies[name]; }).join("; ");
			},
			set: function setCookie(str) {
				var nameValue = str.split(";")[0];
				var eq = nameValue.indexOf("=");
				if(eq == -1) return;
				var name = nameValue.slice(0, eq).trim();
				var value = nameValue.slice(eq + 1).trim();
				if(/expires=Thu, 01 Jan 1970/i.test(str) || /max-age=0/i.test(str)) delete cookies[name];
				else cookies[name] = value;
			},
			enumerable: true,
			configurable: true
		});
	})();
	interfaceContext.document.addEventListener = addGlobalEventListener;
	interfaceContext.document.head = globalElements.head;
	interfaceContext.document.body = globalElements.body;
	// Same structure as in index.htm: <ul id="contextmenu"><li class="temp"><ul id="contextmenuTemp"> <li class="general"><ul id="contextmenuGeneral">
	["temp", "general"].forEach(function(name) {
		var li = createElement("li");
		li.setAttribute("class", name);
		li.appendChild(name == "temp" ? globalElements.contextmenuTemp : globalElements.contextmenuGeneral);
		globalElements.contextmenu.appendChild(li);
	});
	interfaceContext.document.documentElement = createElement("html");
	interfaceContext.document.documentElement.appendChild(globalElements.head);
	interfaceContext.document.documentElement.appendChild(globalElements.body);
	interfaceContext.document.activeElement = globalElements.head;

	interfaceContext.navigator = {
		platform: process.platform,
		userAgent: "headless", // CLIENT.js checks for this
		// Like in browsers (deviceMemory is in GB, like in Chrome)
		hardwareConcurrency: require("os").cpus().length,
		deviceMemory: Math.round(require("os").totalmem() / 1024 / 1024 / 1024),
		language: "en-US",
		// Not in browsers, but good to know eg. in performance reports (client/tests/performance.js)
		cpuModel: require("os").cpus().length > 0 ? require("os").cpus()[0].model : "",
		arch: process.arch,
		osRelease: require("os").release(),
		nodeVersion: process.version
	};

	interfaceContext.location = {
		search: "?" + options.queryString,
		href: "http://localhost/webide/",
		protocol: "http:",
		hostname: "localhost",
		host: "localhost",
		port: "",
		pathname: "/webide/",
		hash: "",
		origin: "headless"
	};
	interfaceContext.document.location = interfaceContext.location;

	// Only keeps track of the state and the #hash (no navigation, no popstate events)
	interfaceContext.history = {
		length: 1,
		state: null,
		pushState: function pushState(state, title, url) {
			interfaceContext.history.length++;
			setHistoryState(state, url);
		},
		replaceState: function replaceState(state, title, url) {
			setHistoryState(state, url);
		},
		back: function back() {},
		forward: function forward() {},
		go: function go() {}
	};
	function setHistoryState(state, url) {
		interfaceContext.history.state = (state === undefined) ? null : state;
		if(url == undefined) return;
		var hashIndex = String(url).indexOf("#");
		interfaceContext.location.hash = (hashIndex == -1) ? "" : String(url).slice(hashIndex);
	}

	interfaceContext.screen = {
		availHeight:600,
		availLeft:0,
		availTop:0,
		availWidth:800,
		colorDepth:24,
		height:600,
		isExtended:false,
		onchange:null,
		orientation: {angle: 0, type: 'landscape-primary', onchange: null},
		pixelDepth:24,
		width:800
	};


	// Items are kept in .items (not on the localStorage object itself) so a key can't overwrite getItem etc.
	// Nothing is persisted between runs.
	interfaceContext.localStorage = {
		items: options.localStorage || {}
	};
	interfaceContext.localStorage.getItem = function (name) {
		//console.log("Get localStorage item=" + name);
		var items = interfaceContext.localStorage.items;
		if(Object.prototype.hasOwnProperty.call(items, name)) return items[name];
		else return null;
	}
	interfaceContext.localStorage.setItem = function (name, value) {
		//console.log("Set localStorage item=" + name);
		// Local storage always stores strings
		interfaceContext.localStorage.items[name] = "" + value;
	}
	interfaceContext.localStorage.removeItem = function (name) {
		//console.log("Remove localStorage item=" + name);
		delete interfaceContext.localStorage.items[name];
	}
	interfaceContext.localStorage.clear = function () {
		interfaceContext.localStorage.items = {};
	}

	interfaceContext.window = {
		navigator: interfaceContext.navigator,
		document: interfaceContext.document,
		location: interfaceContext.location,
		history: interfaceContext.history,
		addEventListener: addGlobalEventListener,
		localStorage: interfaceContext.localStorage,
		getComputedStyle: function getComputedStyle(el) {
			var comp = {
				width: getPropertyValue("width"),
				height: getPropertyValue("height"),
				getPropertyValue: getPropertyValue
			};
		
			return comp;

			function getPropertyValue(name) {
				var val = el.style[name];
				var parsedVal = 0;

				if(val == undefined) parsedVal = 0;
				else parsedVal = parseInt(val);

				if(isNaN(parsedVal)) parsedVal = 0;

				//console.log("getComputedStyle:getPropertyValue: name=" + name + " val=" + val + " parsedVal=" + parsedVal);

				return parsedVal;
			}

		},
		// A realistic size, like a small browser window. Code that lays out the editor, or checks what's visible, needs a size.
		innerHeight: 600,
		innerWidth: 800,
		focus: function focus() {},
		blur: function blur() {},
		getSelection: getSelection,
		resizeTo: function(width, height) {
			this.innerHeight = height;
			this.innerWidth = width;
		},
		console: hostConsole,
		WebSocket: typeof WebSocket == "undefined" ? undefined : WebSocket, // Not in Node 18
		// Like in Chrome: performance.now() for timing and performance.memory for the heap size (used by client/tests/performance.js)
		performance: {
			now: function now() { return performance.now(); },
			memory: {
				get usedJSHeapSize() { return process.memoryUsage().heapUsed; },
				get totalJSHeapSize() { return process.memoryUsage().heapTotal; },
				get jsHeapSizeLimit() { return require("v8").getHeapStatistics().heap_size_limit; }
			}
		},
	};

	// Chrome has window.gc when started with --js-flags=--expose-gc, do the same when node is started with --expose-gc
	if(typeof global.gc == "function") interfaceContext.window.gc = global.gc;

	// In a browser, window is the global object: a script that sets this.foo or a top-level var foo can be reached as window.foo (eg. UMD libraries like JsDiff)
	Object.keys(interfaceContext.window).forEach(function copyToGlobal(key) {
		if(!(key in interfaceContext)) interfaceContext[key] = interfaceContext.window[key];
	});
	interfaceContext.window = interfaceContext;

	// A selection that is always empty (we have no text to select outside the canvas)
	function getSelection() {
		return {
			rangeCount: 0,
			isCollapsed: true,
			removeAllRanges: function() {},
			addRange: function() {},
			toString: function() { return ""; }
		};
	}
	interfaceContext.document.getSelection = getSelection;
	interfaceContext.getSelection = getSelection;

	// window.event: undefined outside of event handlers (but must exist, or code using it gets a ReferenceError)
	interfaceContext.event = undefined;
	interfaceContext.window.event = undefined;




	// hmm, will these work!? yep :)
	// options.timers can replace them, eg. with the virtual clock in clock.js
	var timers = options.timers || {setTimeout: setTimeout, clearTimeout: clearTimeout, setInterval: setInterval, clearInterval: clearInterval};
	interfaceContext.setInterval = timers.setInterval;
	interfaceContext.clearInterval = timers.clearInterval;
	interfaceContext.setTimeout = timers.setTimeout;
	interfaceContext.clearTimeout = timers.clearTimeout;


	// Allows VM-context code (e.g. treesitter2) to signal that async init is in
	// progress so doYourThing() waits until it is done before running tests.
	interfaceContext.registerAsyncInit = function registerAsyncInit() {
		pendingAsyncInits++;
		var done = false;
		return function doneInit() {
			if(done) return;
			done = true;
			pendingAsyncInits--;
		};
	};

	interfaceContext.WebAssembly = WebAssembly;
	interfaceContext.Event = Event;
	interfaceContext.Image = interfaceContext.window.Image = dom.Image;
	// Web APIs that Node also has
	interfaceContext.crypto = interfaceContext.window.crypto = globalThis.crypto;
	interfaceContext.TextEncoder = interfaceContext.window.TextEncoder = TextEncoder;
	interfaceContext.TextDecoder = interfaceContext.window.TextDecoder = TextDecoder;
	interfaceContext.fetch = function(file, options) {
		console.log("fetch: " + JSON.stringify(arguments));
	
		var url = "http://127.0.0.1:80/tree-sitter/" + file;

		console.log("fetch url=" + url);

		return fetch(url, options);
	};


	// Asynchronous XMLHttpRequest on top of Node's fetch (no sync requests, no upload/progress events)
	interfaceContext.XMLHttpRequest = function XMLHttpRequest() {
		var xhr = this;
		var method, url, headers = {}, responseHeaders = null, aborted = false;
		xhr.readyState = 0;
		xhr.status = 0;
		xhr.responseText = "";
		xhr.open = function open(m, u) { method = m; url = new URL(u, "http://127.0.0.1/").href; setState(1); };
		xhr.setRequestHeader = function setRequestHeader(name, value) { headers[name] = value; };
		xhr.getResponseHeader = function getResponseHeader(name) { return responseHeaders && responseHeaders.get(name); };
		xhr.getAllResponseHeaders = function getAllResponseHeaders() {
			var str = "";
			if(responseHeaders) responseHeaders.forEach(function(value, name) { str += name + ": " + value + "\r\n"; });
			return str;
		};
		xhr.abort = function abort() { aborted = true; };
		xhr.send = function send(body) {
			if(method == "POST" && !headers["Content-Type"]) headers["Content-Type"] = "application/x-www-form-urlencoded";
			fetch(url, {method: method, headers: headers, body: body == null ? undefined : body}).then(function(resp) {
				xhr.status = resp.status;
				responseHeaders = resp.headers;
				return resp.text();
			}).then(function(text) {
				xhr.responseText = text;
				setState(4);
				if(!aborted && xhr.onload) xhr.onload();
			}, function(err) {
				// Network errors give status 0, like in a browser
				setState(4);
				if(!aborted && xhr.onerror) xhr.onerror(err);
			});
		};
		function setState(state) {
			xhr.readyState = state;
			if(!aborted && xhr.onreadystatechange) xhr.onreadystatechange();
		}
	};

	// Web Worker that runs in this process, in a sandbox of its own (so it can't see the editor's globals, just like in a browser)
	// The script is loaded, and messages are delivered, async like in a browser.
	// Messages are copied with JSON in the receiving sandbox, so the receiver gets its own Objects and Arrays (instanceof works).
	interfaceContext.URL = URL; // For URL.createObjectURL(new Blob([code]))
	interfaceContext.Blob = Blob;
	interfaceContext.Worker = function Worker(url) {
		var worker = this;
		var listeners = {message: []};
		var terminated = false;
		var scope = {console: options.console || console, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, setInterval: timers.setInterval, clearInterval: timers.clearInterval,
			TextEncoder: TextEncoder, TextDecoder: TextDecoder, location: {href: url}};
		var scopeListeners = {message: []};
		scope.self = scope;
		scope.addEventListener = function addEventListener(name, fun) { if(scopeListeners[name]) scopeListeners[name].push(fun); };
		scope.postMessage = function postMessageToMainThread(data) { deliver(data, interfaceContext, worker, listeners); };
		scope.importScripts = function importScripts() {
			for (var i=0; i<arguments.length; i++) runInWorker(workerFilePath(arguments[i], url));
		};
		vm.createContext(scope);

		worker.onmessage = null;
		worker.addEventListener = function addEventListener(name, fun) { if(listeners[name]) listeners[name].push(fun); };
		worker.removeEventListener = function removeEventListener(name, fun) {
			if(listeners[name] && listeners[name].indexOf(fun) != -1) listeners[name].splice(listeners[name].indexOf(fun), 1);
		};
		worker.postMessage = function postMessageToWorker(data) { deliver(data, scope, scope, scopeListeners); };
		worker.terminate = function terminate() { terminated = true; };

		// Messages posted before the worker script has run are delivered after it has run
		var loaded = new Promise(function loadWorkerScript(resolve) {
			if(String(url).slice(0, 5) == "blob:") require("buffer").resolveObjectURL(url).text().then(function(code) { runInWorker(url, code); resolve(); });
			else timers.setTimeout(function() { runInWorker(workerFilePath(url)); resolve(); }, 0);
		});
		// With options.timers (virtual clock) everything must be delivered by the timers, not by promises
		var whenLoaded = function whenLoadedPromise(fun) { loaded.then(fun); };
		if(options.timers && String(url).slice(0, 5) != "blob:") whenLoaded = function whenLoadedTimer(fun) { timers.setTimeout(fun, 1); };

		function runInWorker(path, code) {
			if(code == undefined) code = fs.readFileSync(path, "utf8");
			vm.runInContext(code, scope, {filename: path});
		}

		function deliver(data, toContext, target, targetListeners) {
			var json = JSON.stringify(data);
			whenLoaded(function() {
				if(terminated) return;
				var ev = {data: json === undefined ? undefined : vm.runInContext("JSON", toContext).parse(json), target: target};
				if(typeof target.onmessage == "function") target.onmessage(ev);
				targetListeners.message.forEach(function(fun) { fun(ev); });
			});
		}
	};
	// The page is served from client/, so /foo.js and foo.js are both client/foo.js. Paths are relative to the script that loads them.
	function workerFilePath(src, relativeTo) {
		src = String(src);
		if(src.charAt(0) == "/") return "client" + src;
		if(relativeTo && String(relativeTo).charAt(0) == "/") return "client" + require("path").posix.join(require("path").posix.dirname(String(relativeTo)), src);
		return "client/" + src;
	}

	interfaceContext.console = options.console || {
		log: function(msg) {
			console.log("log: " + msg);
		},
		warn: function(msg) {
			console.warn("warn: " + msg);
		},
		error: function(msg) {
			console.log("error: " + msg);
			console.error(msg);
		},
		// EDITOR.renderRow times itself
		time: function() {},
		timeEnd: function() {},
	}

	interfaceContext.alert = function alert(msg) {
		hostConsole.log("ALERT: " + msg);
	}

	//console.log(interfaceContext.window);
	//process.exit(0);

	vm.createContext(interfaceContext); // Contextify the object.

	var fs = require("fs");

	var coreFiles = [
		{path: "client/capture_errors.js"},
		{path: "client/UTIL.js"},
		{path: "client/global.js"},
		{path: "client/locale/en.js"},

		{path: "client/sockjs-0.3.4.js"},

		{path: "client/CLIENT.js"},
		{path: "client/Dialog.js"},
		{path: "client/File.js"},
		{path: "client/ImageFile.js"},
		{path: "client/EDITOR.js"}
	];
	// (settings_overload.js is left out: it measures fonts, which the fake canvas doesn't have)
	// These have the async attribute in index.htm, so they can also be used by the editor
	var asyncFiles = [
		{path: "client/WysiwygEditor.js"},
		{path: "client/component/folderPicker.js"}
	];


	// Find core plugins
	var indexHtml = fs.readFileSync("client/index.htm", "utf8");

	var rePlugin = /"plugin\/.*"/g;
	var corePluginPaths = indexHtml.match(rePlugin);

	//console.log(corePluginPaths);

	var corePlugins = [];
	corePluginPaths.forEach(function(path) {
		path = path.slice(1, -1); // Remove "
		path = "client/" + path;
		corePlugins.push({
			path: path
		});
	});


	var includes = [];

	includes = includes.concat(coreFiles, corePlugins, asyncFiles);

	var lines = 0;

	coreFiles.forEach(loadScript);
	if(options.prepare) options.prepare(interfaceContext);
	corePlugins.forEach(loadScript);
	asyncFiles.forEach(loadScript);


	return {
		context: interfaceContext,
		globalElements: globalElements,
		globalEvents: globalEvents,
		start: function start() {
			// Trick the editor that we are running
			globalEvents["load"].forEach(function (fun) {
				fun();
			});
		},
		isLoaded: function isLoaded() {
			return scriptTags >= 20 && scriptTags == scriptTagsLoaded && pendingModuleLoads == 0 && pendingAsyncInits == 0;
		},
		loadState: function loadState() {
			return "scriptTags=" + scriptTags + " scriptTagsLoaded=" + scriptTagsLoaded + " pendingModuleLoads=" + pendingModuleLoads + " pendingAsyncInits=" + pendingAsyncInits;
		}
	};

	function dynamicLoadScript(src, element) {

		if(src == null) showError(new Error("Script has no source!"));

		if(SKIP_IN_HEADLESS.indexOf(src) != -1) {
			console.log("Skipping " + src + " (needs a real browser)");
			scriptTagsLoaded++;
			if(element && element.onload) element.onload(null);
			return;
		}

		//console.log("Dynamic script load: " + src);

		includes.push({
			path: src
		});

		var includeFile = includes[includes.length-1];

		var isModule = (element && element.attributes.type == "module") || isEsModule(includeFile.path);

		if(isModule && options.skipModules) {
			scriptTagsLoaded++;
			if(element && element.onerror) element.onerror(new Error("ES modules are turned off: " + src));
		}
		else if(isModule) {
			pendingModuleLoads++;
			loadModuleScript(includeFile).then(function(mod) {
				pendingModuleLoads--;
				scriptTagsLoaded++;
				// Expose all named exports on the VM window so they are
				// accessible as window.SomeName inside VM scripts
				if(mod) {
					Object.keys(mod).forEach(function(key) {
						interfaceContext.window[key] = mod[key];
					});
				}
				if(element && element.onload) element.onload(null);
			}).catch(function(err) {
				pendingModuleLoads--;
				scriptTagsLoaded++;
				console.error("Module load failed: " + src + " : " + err.message);
				if(element && element.onerror) element.onerror(err);
			});
		}
		else {
			loadScript(includeFile);
			scriptTagsLoaded++;
			if(element && element.onload) element.onload(null);
		}
	}

	function isEsModule(filePath) {
		try {
			var content = fs.readFileSync(filePath, "utf8");
			// export { ... } at start of line, or import.meta, or top-level import are unambiguous ES module syntax
			return /^export\s/m.test(content) || /\bimport\.meta\b/.test(content) || /^import\s/m.test(content);
		}
		catch(e) {
			return false;
		}
	}

	async function loadModuleScript(includeFile) {
		var nodePath = require('path');
		var absolutePath = nodePath.resolve(includeFile.path);
		var code = fs.readFileSync(includeFile.path, "utf8");

		// Run the ES module code inside the VM context so it can access
		// EDITOR, QUERY_STRING, window, console, etc. just like regular scripts.
		var mod = new vm.SourceTextModule(code, {
			context: interfaceContext,
			identifier: absolutePath
		});

		await mod.link(moduleLinker);
		await mod.evaluate();
		return mod.namespace;
	}

	// Resolves an import specifier to a SyntheticModule wrapping the native exports.
	// Dependencies of the plugin (e.g. web-tree-sitter.js) don't need VM context access,
	// so we load them via native import() and wrap the result.
	async function moduleLinker(specifier, referencingModule) {
		var nodePath = require('path');
		var nodeUrl = require('url');

		var refDir = nodePath.dirname(referencingModule.identifier);
		var resolvedPath = nodePath.resolve(refDir, specifier);

		if(moduleCache[resolvedPath]) return moduleCache[resolvedPath];

		var fileUrl = nodeUrl.pathToFileURL(resolvedPath).href;
		var nativeMod = await import(fileUrl);

		// In the browser, Language.load() paths are relative to the page URL (which maps to client/).
		// In Node.js, they would resolve relative to CWD (the repo root) and miss the client/ prefix.
		// Patch Language.load to prepend client/ for bare relative paths.
		if(nativeMod.Language && typeof nativeMod.Language.load == "function") {
			var originalLoad = nativeMod.Language.load.bind(nativeMod.Language);
			nativeMod.Language.load = function(path) {
				if(typeof path == "string" && !nodePath.isAbsolute(path) && !/^(https?:|file:)/.test(path)) {
					path = "client/" + path;
				}
				return originalLoad(path);
			};
		}

		var exportNames = Object.keys(nativeMod);
		var synth = new vm.SyntheticModule(exportNames, function() {
			var self = this;
			exportNames.forEach(function(name) {
				self.setExport(name, nativeMod[name]);
			});
		}, { context: interfaceContext });

		// SyntheticModules have no imports of their own — link with a no-op linker.
		await synth.link(function() {});
		await synth.evaluate();

		moduleCache[resolvedPath] = synth;
		return synth;
	}

	function loadScript(includeFile) {
		var code = fs.readFileSync(includeFile.path, "utf8");
		var fileLines = countLines(code);

		includeFile.startLine = lines;
		includeFile.endLine = lines + fileLines;

		//console.log("EVALUATING " + includeFile.path);
		try {
			compile(includeFile.path, code).runInContext(interfaceContext);
		}
		catch(err) {
			var errLine = findErrorLine(err);

			// Figure out which file

			for (var i=0; i<includes.length; i++) {
				if(errLine <= includes[i].endLine && errLine >= includes[i].startLine) {
					console.log("ERROR in " + includes[i].path);
					console.log("ERROR on line " + (errLine - includes[i].startLine));
				}
			}

			console.log(err);
			process.exit(1);
		}

		lines = lines + fileLines;
		//console.log("Lines: " + lines);


	}



	function findErrorLine(errObj) {
		//var properError = UTIL.parseErrorMessage(errObj.stack);
		//console.log(properError);
		// First number in the stack should be the line we are looking for

		var str = errObj.stack;
		return findNumberInString(str);
	}

	function findNumberInString(str) {
		var foundNr = false;
		var theNr = "";
		for (var i=0; i<str.length; i++) {
			var char = str[i];
			//console.log("char=" + char);
			if( isNumber(char) ) {
				foundNr = true;
				theNr = theNr + char;
				//console.log("It's a number!");
			}
			else if(foundNr) {
				//console.log("Found the number: " + theNr);
				return parseInt(theNr);
			}
		}

		function isNumber(char) {
			if(char == "0" || char == "1" || char == "2" || char == "3" || char == "4" || char == "5" || char == "6" || char == "7" || char == "8" || char == "9") return true;
			else return false;
		}
	}

	function countLines(str) {
		//console.log(typeof str);
		//if(typeof str != "string") str = 
		return str.split('\n').length;
	}

	function showError(err) {
		var stack = err.stack;

		console.log("ERROR!");

		var lines = stack.split("\n");
		for (var i=0; i<lines.length; i++) {
			if(lines[i].includes("(evalmachine")) {

				var nr = findNumberInString(lines[i]);

				console.log("nr=" + nr + " found in str=" + lines[i]);

				findErrorOnLine(nr);

			}
		}

		throw err;
	}

	function findErrorOnLine(nr) {
		for (var i=0; i<includes.length; i++) {
			if(nr <= includes[i].endLine && nr >= includes[i].startLine) {
				console.log("ERROR in " + includes[i].path + " start=" + includes[i].startLine + " end=" + includes[i].endLine);
				console.log("ERROR on line " + (nr - includes[i].startLine));
			}
		}
	}
};
