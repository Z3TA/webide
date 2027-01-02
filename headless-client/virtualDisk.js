/*

	Node's fs module for programs in a virtual machine (see virtualMachine.js).

	The files are in a temporary folder that the programs see as the root of the disk: /home/ltest1/a.txt is
	<temporary folder>/home/ltest1/a.txt. So permissions, links, streams etc are those of Node and the operating system.
	What's different is when the callbacks are called (by the clock of the session), and that the disk can be slow or
	broken on demand:

	disk.setDelay("/mnt/nas/", 2000);
	disk.setError("/home/ltest1/a.txt", "EACCES");

*/

var fs = require("fs");
var os = require("os");
var path = require("path");
var EventEmitter = require("events");

var FOLDER_PREFIX = "headless-disk-" + process.pid + "-"; // hangDetector.js looks for it

var TWO_PATHS = ["rename", "link", "copyFile", "cp"];
var FILE_DESCRIPTOR = ["close", "read", "write", "fstat", "ftruncate", "futimes", "fsync", "fchmod", "fchown", "fdatasync", "writev", "readv"];
var ONLY_READS = ["readFile", "stat", "lstat", "access", "exists", "readdir", "realpath", "readlink"];

module.exports = function createVirtualDisk(options) {
	/*
		options:
		clock: see clock.js
		guard: function(fun) gives a function that handles errors in callbacks
		sourceFolder: this repository. The programs can read it, but what they write there ends up in the temporary folder
	*/
	var root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), FOLDER_PREFIX));
	var delays = {}; // start of path: ms
	var errors = {}; // start of path: error code
	var operations = 0; // Waiting for the clock

	function realPath(virtualPath, onlyReads) {
		var str = String(virtualPath);
		if(str.indexOf(root) == 0) return str;
		if(onlyReads && str.indexOf(options.sourceFolder) == 0) return str;
		return path.join(root, path.resolve("/", str)) + (/.\/$/.test(str) ? "/" : "");
	}

	function hideRoot(err) {
		["message", "path", "dest", "stack"].forEach(function each(name) {
			if(typeof err[name] == "string") err[name] = err[name].split(root).join("");
		});
		return err;
	}

	function findSetting(settings, virtualPath) {
		// The longest path that matches
		var match = Object.keys(settings).filter(function isStart(start) { return String(virtualPath).indexOf(start) == 0; })
			.sort(function longestFirst(a, b) { return b.length - a.length; })[0];
		return match === undefined ? undefined : settings[match];
	}

	function throwErrorFromScript(virtualPath, operation) {
		var code = findSetting(errors, virtualPath);
		if(!code) return;
		var err = new Error(code + ": (from the script), " + operation + " '" + virtualPath + "'");
		err.code = code;
		err.syscall = operation;
		err.path = String(virtualPath);
		throw err;
	}

	function callSync(name, args) {
		var realArgs = args.slice();
		if(FILE_DESCRIPTOR.indexOf(name) == -1 && typeof args[0] != "number") {
			var onlyReads = ONLY_READS.indexOf(name) != -1 || name == "open" && (args[1] === undefined || args[1] === "r");
			throwErrorFromScript(args[0], name);
			if(name == "symlink") {
				realArgs[0] = path.isAbsolute(String(args[0])) ? realPath(args[0]) : args[0];
				realArgs[1] = realPath(args[1]);
			}
			else realArgs[0] = realPath(args[0], onlyReads);
			if(TWO_PATHS.indexOf(name) != -1) {
				throwErrorFromScript(args[1], name);
				realArgs[1] = realPath(args[1]);
			}
		}
		var result;
		try {
			result = fs[name + "Sync"].apply(fs, realArgs);
		}
		catch(err) {
			throw hideRoot(err);
		}
		if((name == "readlink" || name == "realpath" || name == "mkdtemp") && typeof result == "string") result = result.split(root).join("") || "/";
		return result;
	}

	var openFiles = {}; // file descriptor: path, to know if reading from it is slow

	function makeAsync(name) {
		return function asyncFunction() {
			var args = Array.prototype.slice.call(arguments);
			var callback = args.pop();
			if(typeof callback != "function") throw new TypeError("fs." + name + ": The \"cb\" argument must be of type function. Received " + typeof callback);
			var delay = findSetting(delays, typeof args[0] == "number" ? openFiles[args[0]] : args[0]) || 0;
			operations++;
			options.clock.setTimeout(options.guard(function diskIsReady() {
				operations--;
				var result;
				try {
					result = callSync(name, args);
				}
				catch(err) {
					return callback(err);
				}
				if(name == "open") openFiles[result] = String(args[0]);
				if(name == "read" || name == "write") callback(null, result, args[1]);
				else if(result === undefined) callback(null);
				else callback(null, result);
			}), 1 + delay);
		};
	}

	var virtualFs = {constants: fs.constants, Stats: fs.Stats, ReadStream: fs.ReadStream, WriteStream: fs.WriteStream};
	Object.keys(fs).forEach(function addFunction(key) {
		if(!/Sync$/.test(key) || typeof fs[key] != "function") return;
		var name = key.slice(0, -4);
		virtualFs[key] = function syncFunction() { return callSync(name, Array.prototype.slice.call(arguments)); };
		if(typeof fs[name] == "function" && name != "exists") virtualFs[name] = makeAsync(name);
	});
	virtualFs.exists = function exists(filePath, callback) {
		virtualFs.stat(filePath, function gotStat(err) { callback(!err); });
	};
	virtualFs.watch = function watch() {
		// Nobody else changes the files
		var watcher = new EventEmitter();
		watcher.close = function close() {};
		return watcher;
	};
	// Node's own streams, but they use our functions to open, read, write and close the file
	virtualFs.createReadStream = function createReadStream(filePath, streamOptions) {
		if(typeof streamOptions == "string") streamOptions = {encoding: streamOptions};
		return new fs.ReadStream(String(filePath), Object.assign({}, streamOptions, {fs: virtualFs}));
	};
	virtualFs.createWriteStream = function createWriteStream(filePath, streamOptions) {
		if(typeof streamOptions == "string") streamOptions = {encoding: streamOptions};
		return new fs.WriteStream(String(filePath), Object.assign({}, streamOptions, {fs: {open: virtualFs.open, write: virtualFs.write, close: virtualFs.close}}));
	};

	return {
		fs: virtualFs,
		isBusy: function isBusy() { return operations > 0; },
		setDelay: function setDelay(start, ms) { delays[start] = ms; },
		setError: function setError(start, code) {
			if(code) errors[start] = code;
			else delete errors[start];
		},
		writeFile: function writeFile(virtualPath, content) {
			fs.mkdirSync(path.dirname(realPath(virtualPath)), {recursive: true});
			fs.writeFileSync(realPath(virtualPath), content);
		},
		readFile: function readFile(virtualPath) {
			// null if there is no such file
			return fs.existsSync(realPath(virtualPath)) ? fs.readFileSync(realPath(virtualPath), "utf8") : null;
		},
		remove: function remove() {
			fs.rmSync(root, {recursive: true, force: true});
		}
	};
};
