#!/usr/bin/env node

/*
	Starts a container from the single user image (Dockerfile.singleuser), logs in, and checks that the basics work.
	
	docker build -f Dockerfile.singleuser -t webide .
	./dev-scripts/test-singleuser-docker.js webide
*/

"use strict";

var module_child_process = require("child_process");
var module_fs = require("fs");
var module_os = require("os");
var module_path = require("path");

if(typeof WebSocket == "undefined") throw new Error("This script needs Node.js 22 or later");

var IMAGE = process.argv[2] || "webide";
var HOST_PORT = process.argv[3] || "18080";
var PASSWORD = "testpassword";
var GS = String.fromCharCode(29);
var TIMEOUT = 20000;

var workspace = module_fs.mkdtempSync(module_path.join(module_os.homedir(), ".webide-docker-test-"));
var containerId;
var commandId = 0;
var commandCallbacks = {};
var startTime = Date.now();

module_fs.writeFileSync(module_path.join(workspace, "hello.txt"), "hello\n");

var timeout = setTimeout(function testTimedOut() {
	fail("Timed out!");
}, TIMEOUT);

module_child_process.execFile("docker", ["run", "-d", "-p", HOST_PORT + ":8080", "-v", workspace + ":/workspace", "-e", "WEBIDE_PASSWORD=" + PASSWORD, IMAGE], function containerStarted(err, stdout) {
	if(err) return fail(err.message);
	containerId = stdout.trim();
	connect();
});

function connect() {
	var socket = new WebSocket("ws://localhost:" + HOST_PORT + "/webide/websocket");
	
	socket.addEventListener("error", function retryConnection() {
		setTimeout(connect, 50);
	});
	
	socket.addEventListener("open", function loginAndRunChecks() {
		console.log("Server accepted a connection after " + (Date.now() - startTime) + "ms (including docker run)");
		
		// editorVersion 1 is the default EDITOR_VERSION build argument
		send(socket, "identify", {username: "admin", password: PASSWORD, sessionId: "test", editorVersion: 1}, function loggedIn() {
			checkWorkspace(socket);
		});
	});
	
	socket.addEventListener("message", function gotMessage(event) {
		var message = JSON.parse(event.data);
		if(message.code == "WORKER_CLOSE") return fail(message.msg);
		
		var callback = commandCallbacks[message.id];
		if(!callback) return;
		delete commandCallbacks[message.id];
		
		if(message.error) return fail(JSON.stringify(message.error));
		callback(message.resp);
	});
}

function send(socket, command, json, callback) {
	commandCallbacks[++commandId] = callback;
	socket.send(commandId + GS + command + GS + JSON.stringify(json));
}

function checkWorkspace(socket) {
	send(socket, "workingDirectory", {}, function gotWorkingDirectory(resp) {
		if(resp.path != "/workspace/") return fail("Working directory is " + resp.path);
		
		send(socket, "saveToDisk", {path: "/workspace/saved.txt", text: "saved\n"}, function saved() {
			if(module_fs.readFileSync(module_path.join(workspace, "saved.txt"), "utf8") != "saved\n") return fail("File was not saved to the workspace");
			if(process.getuid && module_fs.statSync(module_path.join(workspace, "saved.txt")).uid != process.getuid()) return fail("Saved file is not owned by the user running docker");
			
			checkTerminal(socket);
		});
	});
}

function checkTerminal(socket) {
	send(socket, "terminal.open", {cwd: "/workspace", cols: 80, rows: 24, id: 1}, function terminalOpened() {
		send(socket, "terminal.write", {id: 1, data: "echo ok > terminal.txt\n"}, waitForTerminalFile);
	});
}

function waitForTerminalFile() {
	if(!module_fs.existsSync(module_path.join(workspace, "terminal.txt"))) return setTimeout(waitForTerminalFile, 50);
	
	// The editor's own settings should not end up in the user's project
	var left = module_fs.readdirSync(workspace).sort().join();
	if(left != "hello.txt,saved.txt,terminal.txt") return fail("Unexpected files in the workspace: " + left);
	
	console.log("All checks passed!");
	cleanup(0);
}

function fail(reason) {
	console.log("FAILED: " + reason);
	if(containerId) console.log(module_child_process.execFileSync("docker", ["logs", "--tail", "30", containerId], {encoding: "utf8"}));
	cleanup(1);
}

function cleanup(exitCode) {
	clearTimeout(timeout);
	if(containerId) module_child_process.execFileSync("docker", ["rm", "-f", containerId]);
	module_fs.rmSync(workspace, {recursive: true, force: true});
	process.exit(exitCode);
}
