/*
	
	Start the headless client:
	node --experimental-vm-modules headless-client/index.js -q "user=ltest1&pw=123"

	You set the query-string with the -q flag. Example of variables you can add:
	&disable=something (some plugins and features look for this flag and won't run if the particlar name is in there)  
	&testPrio=10 (run tests which has prio 10 or below)
	&maxTests=20 (run only 20 tests, they are ordered by prio) 
	Some plugins check the QUERY_STRING for feature flags 


	pre-setup
	---------
	Run the server in Docker:
	docker build .
	docker run -it -v C:\Users\zetaf\Documents\repo\webide:/srv/webide/ -v /srv/webide/node_modules -p 80:80 cloudide bash   or  docker run -it -v ~/repo/webide:/srv/webide/ -v /srv/webide/node_modules -p 80:80 -p 8000:8000 cloudide bash)

	Inside the container:
	npm ci   (first run only; the anonymous volume keeps Linux modules out of the host's node_modules)
	service mariadb start
	node server/server.js --trace-deprecation -noguest -insidedocker -nonginx -pp 80 --port=80 -ip 0.0.0.0
	(note: we still connect to 127.0.0.1:80 to reach the server from the host)

*/

// vm.SourceTextModule (needed for ES module support) requires --experimental-vm-modules.
// If the flag is missing, re-launch this process with it automatically.
if(!process.execArgv.includes("--experimental-vm-modules")) {
	var child_process = require('child_process');
	var args = ["--experimental-vm-modules"].concat(process.execArgv).concat(process.argv.slice(1));
	// spawnSync blocks until the child exits, so the rest of this file never runs.
	var result = child_process.spawnSync(process.execPath, args, {stdio: "inherit"});
	process.exit(result.status || 0);
}

var getArg = require("../shared/getArg.js");

var queryString = getArg(["q", "queryString"]);
//var interactionScript = getArg(["q", "script"]);
var getLayout = getArg(["-l", "layout"])

var vm = require('node:vm');
var UTIL = require("../client/UTIL.js");

var scriptTags = 0;
var scriptTagsLoaded = 0;
var pendingModuleLoads = 0;
var pendingAsyncInits = 0;


// Need to keep track of all elements so they can get returned by getElementById
var allElements = [];

// Some elements that the editor expects (in index.htm)
var globalElements = {
	fileInput: createElement("input"),
	directoryInput: createElement("input"),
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

function createCanvas(element) {
	if(element == undefined) element = createElement("canvas");

	var canvas = element;
	var ctx = {
		restore: function() {

		},
		save: function() {

		},
		scale: function() {

		},
		fillRect: function() {

		},
		clearRect: function () {

		},
		moveTo: function () {

		},
		lineTo: function () {

		},
		stroke: function () {

		},
		fillText: function() {

		},
		measureText: function(str) {
			return {
				width: str.length * 10
			}
		},
		beginPath: function() {

		},
		drawImage: function() {

		},
		fill: function () {

		}
	};
	
	canvas.getContext = function() {
		return ctx;
	};

	return canvas;
}

function getElementWithId(id) {
	for (var i=0; i<allElements.length; i++) {

		if(allElements[i].getId() == id) return allElements[i];

		if(allElements[i].id == id) return allElements[i];
		//if(allElements[i].attributes.id !== undefined) console.log(allElements[i].attributes.id);
		if(allElements[i].attributes.id === id) {
			return allElements[i];
		}
	}
	//console.log("Unable to find a element with id=" + id);
	//console.log( allElements.map( (obj) => obj.attributes.id) );

	return null;
}

function createElement(elementType) {
	//console.log("createElement: elementType=" + elementType);
	var el = {
		tagName: elementType.toUpperCase(),
		attributes: {
			class: ""
		},
		childNodes: [],
		addEventListener: function addEventListener(event, fun) {
			//console.log("Element " + elementType + " addEventListener: event=" + event + " fun=" + fun.name);
		}
	}

	el.children = el.childNodes;


	el.classList = {};
	el.classList.add = function (className) {
		var classNames = el.attributes.class.split(" ");
		//console.log("classNames=" + classNames + " (" + typeof classNames + ") " + JSON.stringify(classNames))
		classNames.push(className);
		el.attributes.class = classNames.join(" ");
	}
	el.classList.remove = function (className) {
		var classNames = el.attributes.class.split(" ");
		//console.log("classNames=" + classNames + " (" + typeof classNames + ") " + JSON.stringify(classNames))
		var index = classNames.indexOf(className);
		if(index == -1) return;
		classNames.splice(index, 1);
		el.attributes.class = classNames.join(" ");
	}


	el.addAttribute = function(name) {
		el.attributes[name] = true;
	}
	el.removeAttribute = function(name) {
		delete el.attributes[name]
	}


	el.getElementsByClassName = function getElementsByClassName(className) {
		var allChildren = findAllChildren(el.childNodes);
		return allChildren.filter( el => el.attributes && el.attributes.class && el.attributes.class.hasOwnProperty(className) );
	},


	el.setAttribute = function setAttribute(attribute, value) {
		el.attributes[attribute] = value;
		if(attribute == "id") el.id = value;
	}
	el.getAttribute = function setAttribute(attribute) {
		return el.attributes[attribute];
	}
	el.hasAttribute = function hasAttribute(attribute) {
		return el.attributes.hasOwnProperty(attribute);
	}

	el.style = {
	}

	el.offsetWidth = 0;
	el.offsetHeight = 0;

	el.appendChild = function(childElement) {
		el.childNodes.push(childElement);
		el.firstChild = el.childNodes[0];

		childElement.parentNode = el;
	}

	el.removeChild = function(childElement) {
		var index = el.childNodes.indexOf(childElement);
		if(index == -1) return;
		
		var allIndex = allElements.indexOf(childElement);
		if(allIndex != -1) {
			//console.log( "Removing from allElements: childElement=" + JSON.stringify(childElement) );
			allElements.splice(allIndex, 1);
		}
		else {
			//console.log( "Did not find in allElements: childElement=" + JSON.stringify(childElement) );
		}

		var node = el.childNodes.splice(index, 1);

		// We need to recursely remove all children so that they can't be found with document.getElementById
		// But keep them in memory, just not in the DOM tree...
		var nodesToRemove = findAllChildren(node);

		nodesToRemove.forEach(function(nodeToBeRemoved) {
			var allIndex = allElements.indexOf(nodeToBeRemoved);
			if(allIndex != -1) allElements.splice(allIndex, 1);
		});

		if( el.childNodes.length == 0 ) el.firstChild = null;

		return node;
	}

	el.contains = function(childElement) {
		var children = findAllChildren(el.childNodes);
		for (var i=0; i<children.length; i++) {
			if(childElement == children[i]) return true;
		}
		return false;
	}

	el.insertBefore = function(node, newNode) {
		var index = el.childNodes.indexOf(node);
		if(index == -1) index = 0;
		el.childNodes.splice(index, 0, newNode);
		return newNode;
	}
	
	el.getId = function getId() {
		if(el.id !== undefined) return el.id;
		if(el.attributes["id"] !== undefined) return el.attributes["id"];
		return null;
	}

	el.getElementsByTagName = function(tag) {
		var allChildren = findAllChildren(el.childNodes);
		return allChildren.filter( el => el.tagName == tag );
	}

	el.focus = function() {
		//console.log("Element " + el.tagName + " id=" + el.id + " should be in focus");
		interfaceContext.document.activeElement = el;
	}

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

	if(elementType == "canvas") el = createCanvas(el);
	else if(elementType == "script") {
		scriptTags++;
		watchScriptSrc(el)
	}
	//console.log("typeof allElements: " + typeof allElements);

	watchProperty(el, "innerText", "", function(newValue) {
		//console.log(el.tagName + "#" + el.id + " innerText: " + newValue);
	});

	el.__innerHTML = null;

	Object.defineProperty(el, "innerHTML", {
		get: function () {
			if(el.__innerHTML !== null) return el.__innerHTML;
			// We want to show XML/HTML of the tree with each element and their attributes
		},
		set: function (value) {
			//console.error("Setting innerHTML of " + el.tagName + " " + el.getId() + " will probably not work as expected:\n" + value);
			// It's probably just a text node!
			el.__innerHTML = value;
		},
		enumerable: false
	});	

	allElements.push(el);

	return el;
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

function watchScriptSrc(element) {
	var src = element.src || "";
	Object.defineProperty(element, 'src', {
		get: function getSrc() { return src; },
		set: function setSrc(newValue) {
			src = newValue;

			var path = "client" + src;
			// Check for relative paths like ../
			if(src.slice(0,3) == "../") {
				path = "client" +  src.slice(2);
			}

			dynamicLoadScript(path, element);
		},
		enumerable: true
	});
}


function createTextNode(data) {
	
	var textNode = {
		childNodes: [],
		data: data
	};

	return textNode;
}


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


interfaceContext.document = {
	getElementById: function getElementById(id) {

		if(globalElements.hasOwnProperty(id)) return globalElements[id];

		var el = getElementWithId(id);
		if(el != null) return el;

		return null;
	},
	getElementsByClassName: function getElementsByClassName(className) {
		return allElements.filter( el => el.attributes && el.attributes.class && el.attributes.class.hasOwnProperty(className) );
	},
	cookie: "deviceAlias=headless;",
	createElement: createElement,
	createTextNode: createTextNode,
	addEventListener: addGlobalEventListener,
	head: globalElements.head,
	activeElement: globalElements.head
};

interfaceContext.navigator = {
	platform: process.platform,
	userAgent: "headless"
};

interfaceContext.location = {
	search: "?" + queryString,
	href: "http://localhost/webide/",
	hostname: "localhost",
	hash: "",
	origin: "headless"
};

interfaceContext.screen = {
	availHeight:800,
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


interfaceContext.localStorage = {
	items: []
};
interfaceContext.localStorage.getItem = function (name) {
	//console.log("Get localStorage item=" + name);
	if(interfaceContext.localStorage.items.hasOwnProperty(name)) return interfaceContext.localStorage.items[name];
	else return null;
}
interfaceContext.localStorage.setItem = function (name, value) {
	//console.log("Set localStorage item=" + name);
	// Local storage always stores strings!?
	value = "" + value;
	interfaceContext.localStorage[name] = value;
}
interfaceContext.localStorage.removeItem = function (name) {
	//console.log("Remove localStorage item=" + name);
	delete interfaceContext.localStorage[name];
}

interfaceContext.window = {
	navigator: interfaceContext.navigator,
	document: interfaceContext.document,
	location: interfaceContext.location,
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
	innerHeight: 0,
	innerWidth: 0,
	resizeTo: function(width, height) {
		this.innerHeight = height;
		this.innerWidth = width;
	},
	console: console,
	WebSocket: WebSocket,
};

interfaceContext.window.window = interfaceContext.window; // Trick the editor that we are a browser...




// hmm, will these work!? yep :)
interfaceContext.setInterval = setInterval;
interfaceContext.clearInterval = clearInterval;
interfaceContext.setTimeout = setTimeout;
interfaceContext.clearTimeout = clearTimeout;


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
interfaceContext.fetch = function(file, options) {
	console.log("fetch: " + JSON.stringify(arguments));
	
	var url = "http://127.0.0.1:80/tree-sitter/" + file;

	console.log("fetch url=" + url);

	return fetch(url, options);
};


interfaceContext.console = {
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
}

interfaceContext.alert = function alert(msg) {
	console.log("ALERT: " + msg);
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

includes = includes.concat(coreFiles, corePlugins);

var lines = 0;

includes.forEach(loadScript);


// Trick the editor that we are running

globalEvents["load"].forEach(function (fun) {
	fun();
});

//console.log("scriptTags=" + scriptTags + " scriptTagsLoaded=" + scriptTagsLoaded);

var waitTimeout;

wait();

function wait() {
	clearTimeout(waitTimeout);
	//console.log("waiting...");

	//console.log("scriptTags=" + scriptTags + " scriptTagsLoaded=" + scriptTagsLoaded);

	waitTimeout = setTimeout(check, 250);

	function check() {
		
//console.log("scriptTags=" + scriptTags);

		if(scriptTags < 20) return wait();

		if(scriptTags == scriptTagsLoaded && pendingModuleLoads == 0 && pendingAsyncInits == 0) doYourThing();
		else {
			console.log("Waiting for scriptTags=" + scriptTags + " to reach scriptTagsLoaded=" + scriptTagsLoaded + " pendingModuleLoads=" + pendingModuleLoads);
			wait();
		}

	}

	//waitTimeout = setTimeout(doYourThing, 5000);
}

function doYourThing() {
	//console.log("I'm doing my thing!");


	if(getLayout) {
		// We want to analyze the DOM
		console.log("header:");
		console.log(globalElements.header.innerHTML + "\n");
		
		console.log("leftColumn:");
		console.log(globalElements.leftColumn.innerHTML + "\n");
		
		console.log("rightColumn:");
		console.log(globalElements.rightColumn.innerHTML + "\n");
		
		console.log("footer:");
		console.log(globalElements.footer.innerHTML + "\n");		
		
		process.exit();
	}


	// default action is to run tests

	//console.log("scriptTags=" + scriptTags + " scriptTagsLoaded=" + scriptTagsLoaded);

	var onlyOne = false;
	var allInSync = true;

	var EDITOR = interfaceContext.EDITOR;

	//console.log("Closing the following open dialogs:");
	EDITOR.openDialogs.forEach(function closeIt(dialog) {
		//console.log("dialog: " + dialog.message);
		dialog.close();
	});

	EDITOR.changeWorkingDir("/home/ltest1/wwwpub/");

	//console.log("CLIENT.connected=" + interfaceContext.CLIENT.connected);

	//console.log("EDITOR.openDialogs.length=" + EDITOR.openDialogs.length);

	EDITOR.openDialogs.forEach(function closeIt(dialog) {
		console.log("dialog: " + dialog.message);
		dialog.close();
	});

	//console.log("EDITOR.openDialogs.length=" + EDITOR.openDialogs.length);

	//setTimeout(stop, 1000);

	runTests();

	function stop() {
		process.exit();
	}

	var maxTests = undefined; // Leave it undefined on purpose so that the queryString maxTests is used

	function runTests() {
	EDITOR.runTests(onlyOne, allInSync, maxTests, function(error, finished, fails, testResults) {

		//console.log("finished=" + finished);
		//console.log("fails=" + fails);

		var exitCode = 0;
		if(fails > 0) exitCode = 1;

		if(EDITOR.currentFile) {
			var file = EDITOR.currentFile;
			console.log("============== " + file.path + " ==============");
			console.log(file.text);
		}

		//if(testResults) console.log(testResults);

		process.exit(exitCode);

	});
	}
}

function dynamicLoadScript(src, element) {

	if(src == null) showError(new Error("Script has no source!"));

	//console.log("Dynamic script load: " + src);

	includes.push({
		path: src
	});

	var includeFile = includes[includes.length-1];

	var isModule = (element && element.attributes.type == "module") || isEsModule(includeFile.path);

	if(isModule) {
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

// Cache of already-resolved SyntheticModules keyed by absolute path,
// so the same dependency is not instantiated twice.
var moduleCache = {};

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
		vm.runInContext(code, interfaceContext, {filename: includeFile.path});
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

