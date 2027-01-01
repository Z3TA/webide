(function() {
	"use strict";
	
	var consoleLogOriginal = console.log;
	var consoleTimeOriginal = console.time;
	var consoleTimeEndOriginal = console.timeEnd;
	var consoleWarnOriginal = console.warn;
	var consoleErrorOriginal = console.error;
	var devModeManuallOffOnce = false;
	
	var toggleDevmodeMenuItem;
	var toggleDevmodeMenuItemPosition = 0;
	
	var runTestsMenuItem, runTestsMenuItem2;
	
	var winMenuReloadEditor, winMenuToggleDevMode;
	
	/*
		This has some core functionality, but it will most likely be the plugin that manage devMode
		If more devMode manager plugins are added, some functionality needs to be added to EDITOR.js
		ex: EDITOR.enableDevMode() EDITOR.disableDevMode() EDITOR.eventListeners.devMode
		
	*/
	
	EDITOR.plugin({
		desc: "Manage console logs and toggle devMode",
		order: 10000, // Show far down in the menu
		load:function devModeLoad() {
			
			var keyF5 = 116;
			var keyD = 68;
			var keyE = 69;
			
			// For convenience we can press F5 to reload while developing on the editor itself
			EDITOR.bindKey({desc: "Reload/Update the editor", charCode: keyF5, fun: reloadEditor});
			
			// Switch devMode on or off by hitting Ctrl + Alt + D
			EDITOR.bindKey({desc: "DevMode on/off", charCode: keyD, fun: toggleDevMode, combo: CTRL + ALT});
			
			winMenuReloadEditor = EDITOR.windowMenu.add(S("Restart"), [S("Editor"), 11], reloadEditor);
			winMenuToggleDevMode = EDITOR.windowMenu.add(S("developer_mode"), [S("Editor"), "Debug", 9], toggleDevMode);
			
			// Test how the editor handles errors
			EDITOR.bindKey({desc: "Throw a test error", charCode: keyE, fun: testErrorHandler, combo: SHIFT + CTRL + ALT});
			
			//console.log("QUERY_STRING.debug=" + QUERY_STRING.debug);
			
			if(QUERY_STRING.dev == "false") {
				disableDevMode(true);
			}
			else if( (QUERY_STRING.debug || QUERY_STRING.d) && EDITOR.settings.devMode == true ) {
				enableDevMode();
				enableDebugMode();
			}
			else if(QUERY_STRING.debug) {
				enableDevMode();
			}
			else if(EDITOR.settings.devMode == false) {
				disableDevMode(true);
			}
			else if(EDITOR.settings.devMode == true) {
				enableDevMode();
			}
			else throw new Error("hmm: QUERY_STRING.debug=" + QUERY_STRING.debug + " EDITOR.settings.devMode=" + EDITOR.settings.devMode);
			
			/*
				setInterval(function() {
				var zoom = Math.round(((window.outerWidth) / window.innerWidth)*100) / 100;

				console.log("devicePixelRatio=" + window.devicePixelRatio + " zoom=" + zoom + " outerWidth=" + window.outerWidth + " innerWidth=" + window.innerWidth);

				}, 3000);
			*/
			
		},
		unload: function unloadDevMode() {
			
			EDITOR.ctxMenu.remove(toggleDevmodeMenuItem);
			if(runTestsMenuItem) EDITOR.ctxMenu.remove(runTestsMenuItem);
			if(runTestsMenuItem2) EDITOR.ctxMenu.remove(runTestsMenuItem2);

			EDITOR.unbindKey(reloadEditor);
			EDITOR.unbindKey(toggleDevMode);
			EDITOR.unbindKey(testErrorHandler);
			
			EDITOR.unbindKey(runOneTest);
			
			EDITOR.windowMenu.remove(winMenuReloadEditor);
			EDITOR.windowMenu.remove(winMenuToggleDevMode);
			
			console.log = consoleLogOriginal;
			console.time = consoleTimeOriginal;
			console.timeEnd = consoleTimeEndOriginal;
			console.warn = consoleWarnOriginal;
			console.error = consoleErrorOriginal;
			
		}
	});
	
	
	function testErrorHandler() {
		setTimeout(function throwError() {
			
			throw new Error("Test error");
			
		}, 1000);
		
		return false;
	}
	
	function disableDevMode(noAlert) {
		console.log("Disabling dev mode ...");
		
		devModeManuallOffOnce = true;
		
		EDITOR.unbindKey(runOneTest);
		
		if(!toggleDevmodeMenuItem) toggleDevmodeMenuItem = EDITOR.ctxMenu.add("Editor debugmode", toggleDevMode, 20);
		EDITOR.ctxMenu.update(toggleDevmodeMenuItem, false, "Editor debugmode");
		
		if(runTestsMenuItem) EDITOR.ctxMenu.remove(runTestsMenuItem);
		if(runTestsMenuItem2) EDITOR.ctxMenu.remove(runTestsMenuItem2);

		// Disable console.log
		//console.log = console.time = console.timeEnd = console.warn = function() {} // Eaten by the void
		console.log = function() {}; // Perf mode
		
		if(!QUERY_STRING.warn) {
			console.warn = function() {};
		}
		
		// These are also an overhead
		if(!QUERY_STRING.time) {
console.time = console.timeEnd = function() {};
		}
		// Use for example ?dev=false&time=true to turn off console.logs but show console.time
		
		/*
			The console.error(new Error("custom error")) way of *handling* errors has been depricated in favor for the self_debug.js plugin.
			The self_debug plugin will however not catch errors if the Chrome dev tools are open!
			Only use the Chrome dev tools when you are actually debugging! Turn devMode OFF when you are not debugging (watching the console)
		*/
		
		if( UTIL.is("navigator.serviceWorker.controller.postMessage", "function") ) {
			try {
				navigator.serviceWorker.controller.postMessage("devModeOff");
			}
			catch(err) {
				console.warn("Failed to post message to server worker: " + err.message);
			}
		}
		
		winMenuToggleDevMode.deactivate();
		
		if(!noAlert) alertBox("devMode OFF!");
	}
	
	function enableDevMode() {
		
		var keyT = 84;
		EDITOR.bindKey({desc: "Run latest test", charCode: keyT, fun: runOneTest, combo: CTRL});
		
		// todo: How can I show the menu item further down !? So it does not annoy end users
		
		if(!toggleDevmodeMenuItem) toggleDevmodeMenuItem = EDITOR.ctxMenu.add("Editor debugmode", toggleDevMode, 18);
		EDITOR.ctxMenu.update(toggleDevmodeMenuItem, true, "Editor debugmode");
		
		// TEST-CODE-START
		runTestsMenuItem = EDITOR.ctxMenu.add("Run tests", runTests, 19);
		runTestsMenuItem2 = EDITOR.ctxMenu.add("Run single tests", runOneTest, 20);
		// TEST-CODE-END

		console.log = consoleLogOriginal;
		console.warn = consoleWarnOriginal;
		
		console.time = consoleTimeOriginal
		console.timeEnd = consoleTimeEndOriginal
		
		if( UTIL.is("navigator.serviceWorker.controller.postMessage", "function") ) {
			// Firefox on Macbook pro might give "Service Worker state is redudant"
			try {
				navigator.serviceWorker.controller.postMessage("devModeOn");
			}
			catch(err) {
				console.log("Problem sending message to service worker: " + err.message);
			}
		}
		
		winMenuToggleDevMode.activate();
		
		if(EDITOR.settings.devMode == false || devModeManuallOffOnce) alertBox("Editor devMode active! EDITOR.version=" + EDITOR.version);
	
	}
	
	function enableDebugMode() {
		/*
			Send all clinet console.log's to the server.
			Useful for when testing the editor in a browser that doesn't have developer tools
		*/ 
		
		console.log = console.warn = log;
		
alert("Debug mode enabled!");

		//CLIENT.cmd("log", {data: "Debug mode enabled"});
		
		function log() {
			// Avoid recursion
			console.log = consoleLogOriginal;
			console.warn = consoleWarnOriginal;
			console.error = consoleErrorOriginal;

			// Get the parameters
			var str = "";
			for (var i=0; i<arguments.length; i++) {
				if(arguments[i] && typeof arguments[i].toString == "function") str += arguments[i].toString() + "\n";
				else str += arguments[i] + "\n";
			}
			
			CLIENT.cmd("log", {data: str}, function(err) {
				// Swallow the error or we might end up in a loop
			});
			
			console.log = console.warn = console.error = log;
		}
		
		function nothing() {};
		
	}
	
	function disableDebugMode() {
		console.log = consoleLogOriginal;
		console.warn = consoleWarnOriginal;
		console.error = consoleErrorOriginal;
		CLIENT.cmd("log", {data: "Debug mode disabled"});
	}
	
	function toggleDevMode() {
		EDITOR.ctxMenu.hide();

		EDITOR.settings.devMode = EDITOR.settings.devMode ? false : true;
		console.warn("Toggling devMode = " + EDITOR.settings.devMode + " callstack: " + UTIL.getStack("toggleDevMode"));
		
		if(EDITOR.settings.devMode) {
			enableDevMode();
			console.log("devMode enabled");
			EDITOR.stat("dev_mode");
		}
		else {
			disableDebugMode();
			disableDevMode();
			console.log("devMode disabled");
		}
		
		return false;
		}
	
	function reloadEditor() {
		
		// All keyBindings that reload or exit the editor should have a confirmation box, or we will not get test results!
		
		var yes = "Yes, reload!";
		var no = "No, dont reload";
		confirmBox("Do you want to reload the editor ?", [yes, no], function (answer) {
			if(answer == yes) {
				//EDITOR.closeFile(testfile);
				
				EDITOR.reload();
				
			}
		});
		
		return false; // Don't want a browser refresh!
		
	}
	
	function testsDidNotStart(err) {
		if(err.code != "NOT_CLOUD_IDE") return alertBox(err.message);
		
		// The check protects the user's computer from test files, which is no problem eg. in a Docker container
		var runAnyway = "I know what I'm doing, run them anyway";
		var cancel = "Cancel";
		confirmBox(err.message, [cancel, runAnyway], function answered(answer) {
			if(answer != runAnyway) return;
			// The dialog is still open while we are in here
			setTimeout(function runAfterDialogHasClosed() {
				runTests({anyWorkingDirectory: true});
			}, 0);
		});
	}
	
	function runTests(options) {
		EDITOR.ctxMenu.hide();
		
		// The menu calls this with a file, so only take over the option we set ourselves
		var anyWorkingDirectory = !!(options && options.anyWorkingDirectory);
		
		EDITOR.runTests({allInSync: true, anyWorkingDirectory: anyWorkingDirectory}, function testsRan(err) { // Runs all tests
			if(err) testsDidNotStart(err);
		});
	}
	
	function runOneTest() {
		EDITOR.runTests({onlyOne: true}); // Only runs one test (the one with highest prio)
		return false; // Prevent browser default
	}
	
})();
