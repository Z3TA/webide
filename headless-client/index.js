/*
	
	Start the headless client:
	node --experimental-vm-modules headless-client/index.js -q "user=ltest1&pw=123"

	You set the query-string with the -q flag. Example of variables you can add:
	&disable=something (some plugins and features look for this flag and won't run if the particlar name is in there)  
	&testPrio=10 (run tests which has prio 10 or below)
	&maxTests=20 (run only 20 tests, they are ordered by prio) 
	&testName=test_foo,test_bar (run only these tests, in this order. Good when working on a feature or bug fix)
	&maxWait=60000 (fail a test that has not called back after 60s, default is 20s)
	&maxFails=all (run all tests. By default the tests stop after the first failing test. maxFails=5 stops after 5 failed tests)
	Some plugins check the QUERY_STRING for feature flags 


	pre-setup
	---------
	Run the server in Docker:
	docker build -t cloudide .
	docker run -it --privileged -v ~/repo/webide:/srv/webide/ -v /srv/webide/node_modules -p 80:80 -p 443:443 cloudide
	That runs etc/docker-test/start.sh, which starts the services the tests need (sftp, ftp, hg, MariaDB, dockerd, nodejs_init), nginx and server.js
	(The headless client connects to http://localhost/, which nginx always serves, also when the container has a domain)
	(--privileged is only needed for the Docker in Docker test)

	Or start a shell in the container (add bash at the end of docker run) and do it manually:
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

// The client code is loaded from this folder (not from the server), so the version of the client code is the version of this folder.
// Update version.json first (we are on the host, where git works), so that "dirty" is current
var LOCAL_GIT_VERSION = null;
(function updateLocalGitVersion() {
	var writeVersion = require("child_process").spawnSync("sh", [__dirname + "/../dev-scripts/write-version.sh"], {stdio: "inherit"});
	if(writeVersion.error) console.warn("Unable to run dev-scripts/write-version.sh: " + writeVersion.error.message);
	require("../server/git_version.js").read(process.cwd(), function localGitVersionRead(err, info) {
		if(err) console.warn("Unable to read the local git version: " + err.message);
		else if(info) LOCAL_GIT_VERSION = info.version;
	});
})();

var queryString = getArg(["q", "queryString"]);
//var interactionScript = getArg(["q", "script"]);
var getLayout = getArg(["-l", "layout"])

var createEditor = require("./editorVm.js");
var editor = createEditor({queryString: queryString});
var interfaceContext = editor.context;
var globalElements = editor.globalElements;

editor.start();

var waitTimeout;

wait();

function wait() {
	clearTimeout(waitTimeout);
	//console.log("waiting...");

	//console.log("scriptTags=" + scriptTags + " scriptTagsLoaded=" + scriptTagsLoaded);

	waitTimeout = setTimeout(check, 250);

	function check() {
		
//console.log("scriptTags=" + scriptTags);

		if(editor.isLoaded()) doYourThing();
		else {
			console.log("Waiting for the editor to load: " + editor.loadState());
			wait();
		}

	}

	//waitTimeout = setTimeout(doYourThing, 5000);
}

function doYourThing() {
	//console.log("I'm doing my thing!");


	if(getLayout) {
		// We want to analyze the DOM
		
		//console.log("header:");
		//console.log(globalElements.header.innerHTML + "\n");
		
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
	
	// The server sends its own version on login, but the client code we run comes from this folder
	interfaceContext.CLIENT.on("loginSuccess", function useLocalGitVersion(login) {
		if(LOCAL_GIT_VERSION) {
			if(login.gitVersion && login.gitVersion != LOCAL_GIT_VERSION) console.log("Client code version " + LOCAL_GIT_VERSION + " (server version " + login.gitVersion + ")");
			EDITOR.gitVersion = LOCAL_GIT_VERSION;
		}
	});

	//console.log("Closing the following open dialogs:");
	EDITOR.openDialogs.forEach(function closeIt(dialog) {
		//console.log("dialog: " + dialog.message);
		dialog.close();
	});

	//console.log("CLIENT.connected=" + interfaceContext.CLIENT.connected);

	//console.log("EDITOR.openDialogs.length=" + EDITOR.openDialogs.length);

	EDITOR.openDialogs.forEach(function closeIt(dialog) {
		console.log("dialog: " + dialog.message);
		dialog.close();
	});

	//console.log("EDITOR.openDialogs.length=" + EDITOR.openDialogs.length);

	//setTimeout(stop, 1000);

	// In a browser, tests are started long after the editor has removed its "beforeload" classes
	// (it does that on the first resize or after ~13s). Some code checks eg. className == "fileCanvas"
	Object.keys(globalElements).forEach(function(id) {
		globalElements[id].classList.remove("beforeload");
	});

	// Tests often throw inside callbacks (timers, socket messages etc). In a browser the error is logged and the page keeps running.
	// Do the same here instead of crashing the whole test run, and let the runner fail the running test right away.
	// (Installed here so that errors while loading the editor still crash.)
	process.on("uncaughtException", function uncaughtException(err) {
		console.error("Uncaught error:\n" + (err && err.stack ? err.stack : err));
		EDITOR.testUncaughtError(err);
	});
	process.on("unhandledRejection", function unhandledRejection(reason) {
		console.error("Unhandled promise rejection:\n" + (reason && reason.stack ? reason.stack : reason));
		EDITOR.testUncaughtError(reason);
	});

	// Like a user, wait until the editor has logged in before running the tests.
	// Otherwise the first tests run while the editor is still connecting and setting up (eg. they don't know about other clients logged in as the same user)
	waitUntilLoggedIn(function editorReady() {
		EDITOR.changeWorkingDir("/home/ltest1/wwwpub/");
		runTests();
	});

	function waitUntilLoggedIn(callback) {
		var CLIENT = interfaceContext.CLIENT;
		var maxWait = 60000;
		var loggedIn = false;

		var loginTimeout = setTimeout(function notLoggedIn() {
			console.error("The editor did not log in to the server within " + (maxWait/1000) + " seconds. Is the server running, and are user and pw in the query string (-q) correct?");
			process.exit(1);
		}, maxWait);

		// Called right away if already logged in, and again on every reconnect
		CLIENT.on("loginSuccess", function headlessLoginSuccess() {
			if(loggedIn) return;
			loggedIn = true;

			// When logging in, the editor asks the server for the working directory and sets it when the answer comes.
			// Ask too, and wait for the answer (the server answers in order), so that our EDITOR.changeWorkingDir is not overwritten by that answer
			CLIENT.cmd("workingDirectory", null, function gotWorkingDirectory(err) {
				if(err) console.warn("Unable to get the working directory from the server: " + err.message);
				waitForServerStorage();
			});
		});

		function waitForServerStorage() {
			if(EDITOR.storage.ready()) return ready();
			EDITOR.once("storageReady", ready);
		}

		function ready() {
			clearTimeout(loginTimeout);
			callback();
		}
	}

	function stop() {
		process.exit();
	}

	var runTestsAttempts = 0;

	function closeOpenDialogs() {
		// Note: dialog.close() removes the dialog from EDITOR.openDialogs, so don't use forEach
		var maxDialogs = EDITOR.openDialogs.length;
		for (var i=0; i<maxDialogs && EDITOR.openDialogs.length > 0; i++) {
			console.log("Closing dialog: " + EDITOR.openDialogs[0].message);
			EDITOR.openDialogs[0].close();
		}
	}

	function runTests() {
	closeOpenDialogs();
	runTestsAttempts++;
	// testName, testPrio, maxTests and maxWait are taken from the query string (-q)
	EDITOR.runTests({onlyOne: onlyOne, allInSync: allInSync}, function testsDone(error, finished, fails, testResults) {

		if(error) {
			// Eg. "Unable to reopen file" dialogs from the last session that show up after we closed the others
			if(error.code == "DIALOGS_OPEN" && runTestsAttempts < 30) {
				console.log("Tests did not start: " + error.message + " Trying again in 1s ...");
				setTimeout(runTests, 1000);
				return;
			}
			console.error("Tests did not start: " + error.message);
			process.exit(1);
		}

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
