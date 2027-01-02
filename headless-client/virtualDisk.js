/*

	Node's fs module for server code that runs inside this process (see virtualBackend.js).

	Files are stored in a temporary folder that the server code sees as the root of the disk: /home/ltest1/a.txt is
	<temporary folder>/home/ltest1/a.txt. So permissions, links etc work like on a real disk.

	Callbacks are called by the virtual clock. The disk can be slow, or have errors, in some folders:

	var disk = createVirtualDisk({setTimeout: clock.timers.setTimeout, readable: ["/repo/"]});
	disk.setDelay("/mnt/nas/", 2000);
	disk.setError("/home/ltest1/a.txt", "EACCES");
	disk.fs.readFile("/home/ltest1/a.txt", function(err, data) { ... });

*/

var fs = require("fs");
var os = require("os");
var path = require("path");
var EventEmitter = require("events");

// fs functions where the second argument is also a path
var TWO_PATHS = ["rename", "link", "copyFile"];
// The first argument is not a path
var NO_PATH = ["close", "read", "write", "fstat", "ftruncate", "futimes", "fsync", "fchmod", "fchown", "fdatasync", "writev", "readv"];
var CHUNK_SIZE = 64 * 1024;

module.exports = function createVirtualDisk(options) {
	/*
		options:
		setTimeout: function(fun, ms) from the virtual clock
		onError: function(err) a callback threw an error
		readable: folders outside the virtual disk that are used as they are (the source code of the server)
	*/
	var root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "headless-disk-" + process.pid + "-"));
	var readable = options.readable || [];
	var delays = {}; // path prefix: ms
	var errors = {}; // path prefix: error code
	var onError = options.onError || function throwError(err) { throw err; };

	process.on("exit", function removeTemporaryFiles() {
		try {
			fs.rmSync(root, {recursive: true, force: true});
		}
		catch(err) {
			// A script has removed the permissions
			require("child_process").spawnSync("chmod", ["-R", "u+rwX", root]);
			fs.rmSync(root, {recursive: true, force: true});
		}
	});

	function realPath(virtualPath) {
		var str = String(virtualPath);
		if(str.indexOf(root) == 0) return str;
		if(readable.some(function isReadable(folder) { return str.indexOf(folder) == 0; })) return str;
		return path.join(root, path.resolve("/", str)) + (/.\/$/.test(str) ? "/" : "");
	}

	function virtualError(err) {
		// Don't show where the files really are
		err.message = err.message.split(root).join("");
		if(err.path) err.path = err.path.split(root).join("");
		if(err.dest) err.dest = err.dest.split(root).join("");
		return err;
	}

	function findPrefix(settings, virtualPath) {
		var prefixes = Object.keys(settings).filter(function matches(prefix) { return String(virtualPath).indexOf(prefix) == 0; });
		prefixes.sort(function longestFirst(a, b) { return b.length - a.length; });
		return prefixes.length ? settings[prefixes[0]] : undefined;
	}

	function checkError(virtualPath, operation) {
		var code = findPrefix(errors, virtualPath);
		if(!code) return;
		var err = new Error(code + ": error set by the script, " + operation + " '" + virtualPath + "'");
		err.code = code;
		err.syscall = operation;
		err.path = String(virtualPath);
		throw err;
	}

	function later(virtualPath, fun) {
		options.setTimeout(function diskIsReady() {
			try {
				fun();
			}
			catch(err) {
				onError(err);
			}
		}, 1 + (findPrefix(delays, virtualPath) || 0));
	}

	function callSync(name, args) {
		// Returns the result, or throws an error, like fs.<name>Sync
		var hasPath = NO_PATH.indexOf(name) == -1;
		var realArgs = args.slice();
		if(hasPath && typeof args[0] != "number") {
			checkError(args[0], name);
			realArgs[0] = name == "symlink" ? args[0] : realPath(args[0]);
			if(name == "symlink") realArgs[1] = realPath(args[1]);
			if(name == "symlink" && path.isAbsolute(String(args[0]))) realArgs[0] = realPath(args[0]);
			if(TWO_PATHS.indexOf(name) != -1) {
				checkError(args[1], name);
				realArgs[1] = realPath(args[1]);
			}
		}
		try {
			var result = fs[name + "Sync"].apply(fs, realArgs);
		}
		catch(err) {
			throw virtualError(err);
		}
		if((name == "readlink" || name == "realpath" || name == "mkdtemp") && typeof result == "string") result = result.split(root).join("") || "/";
		return result;
	}

	var virtualFs = {constants: fs.constants, Stats: fs.Stats};

	Object.keys(fs).forEach(function wrap(key) {
		if(!/Sync$/.test(key) || typeof fs[key] != "function") return;
		var name = key.slice(0, -4);
		virtualFs[key] = function syncFunction() {
			return callSync(name, Array.prototype.slice.call(arguments));
		};
		if(name == "exists") {
			virtualFs.exists = function exists(filePath, callback) {
				later(filePath, function checked() { callback(fs.existsSync(realPath(filePath))); });
			};
			return;
		}
		if(typeof fs[name] != "function") return;
		virtualFs[name] = function asyncFunction() {
			var args = Array.prototype.slice.call(arguments);
			var callback = args.pop();
			if(typeof callback != "function") throw new TypeError("fs." + name + ": The \"cb\" argument must be of type function. Received " + typeof callback);
			later(args[0], function run() {
				var result;
				try {
					result = callSync(name, args);
				}
				catch(err) {
					return callback(err);
				}
				if(name == "read" || name == "write") callback(null, result, args[1]);
				else if(result === undefined) callback(null);
				else callback(null, result);
			});
		};
	});

	virtualFs.watch = function watch() {
		// Nobody else changes the files
		var watcher = new EventEmitter();
		watcher.close = function close() {};
		return watcher;
	};

	virtualFs.createReadStream = function createReadStream(filePath, streamOptions) {
		streamOptions = typeof streamOptions == "string" ? {encoding: streamOptions} : streamOptions || {};
		var stream = new EventEmitter();
		var size = streamOptions.highWaterMark || CHUNK_SIZE;
		var position = streamOptions.start || 0;
		var end = streamOptions.end === undefined ? Infinity : streamOptions.end + 1;
		var decoder = streamOptions.encoding ? new (require("string_decoder").StringDecoder)(streamOptions.encoding) : null;
		var fd = null;
		var buffered = []; // Chunks that have not been read
		var isPaused = true; // Until someone wants data
		var reading = false;
		var ended = false; // Everything has been read from the disk
		var closed = false;

		function fail(err) {
			closed = true;
			stream.emit("error", err);
			stream.emit("close");
		}

		function finish() {
			if(closed) return;
			closed = true;
			stream.emit("end");
			fs.closeSync(fd);
			stream.emit("close");
		}

		function readMore() {
			if(reading || ended || closed || fd === null) return;
			reading = true;
			later(filePath, function gotChunk() {
				reading = false;
				if(closed) return;
				var buffer = Buffer.alloc(Math.min(size, end - position));
				var bytes = buffer.length ? fs.readSync(fd, buffer, 0, buffer.length, position) : 0;
				position += bytes;
				if(bytes == 0) {
					ended = true;
					stream.emit("readable"); // read() gives null: this was the last of it
					if(buffered.length == 0) finish();
					return;
				}
				buffered.push(buffer.subarray(0, bytes));
				if(!isPaused) flow();
				else stream.emit("readable");
			});
		}

		function flow() {
			while(!isPaused && buffered.length) stream.emit("data", decode(buffered.shift()));
			if(isPaused) return;
			if(ended) finish();
			else readMore();
		}

		function decode(chunk) {
			return decoder ? decoder.write(chunk) : chunk;
		}

		stream.read = function read() {
			if(buffered.length) {
				var chunk = buffered.shift();
				if(buffered.length == 0) readMore(); // And "readable" is emitted again when there is more
				return decode(chunk);
			}
			if(ended) later(filePath, finish);
			else readMore();
			return null;
		};
		stream.setEncoding = function setEncoding(encoding) { decoder = new (require("string_decoder").StringDecoder)(encoding); return stream; };
		stream.pause = function pause() { isPaused = true; return stream; };
		stream.resume = function resume() { isPaused = false; later(filePath, flow); return stream; };
		stream.isPaused = function getIsPaused() { return isPaused && stream.listenerCount("readable") == 0; };
		stream.destroy = stream.close = function destroy() {
			if(closed) return;
			closed = true;
			if(fd !== null) fs.closeSync(fd);
			later(filePath, function wasClosed() { stream.emit("close"); });
		};
		stream.pipe = function pipe(target) {
			stream.on("data", function pass(chunk) { target.write(chunk); });
			stream.on("end", function passEnd() { target.end(); });
			target.emit("pipe", stream);
			return target;
		};
		stream.on("newListener", function wantsData(name) { if(name == "data") stream.resume(); });

		later(filePath, function open() {
			try {
				checkError(filePath, "open");
				fd = fs.openSync(realPath(filePath), streamOptions.flags || "r");
			}
			catch(err) {
				return fail(virtualError(err));
			}
			stream.emit("open", fd);
			stream.emit("ready");
			readMore();
		});
		return stream;
	};

	virtualFs.createWriteStream = function createWriteStream(filePath, streamOptions) {
		streamOptions = typeof streamOptions == "string" ? {encoding: streamOptions} : streamOptions || {};
		var stream = new EventEmitter();
		var fd = null;
		var queue = []; // Functions that wait for the file to be opened
		var failed = false;
		stream.path = filePath;
		stream.bytesWritten = 0;

		function whenOpen(fun) {
			if(fd !== null) fun();
			else queue.push(fun);
		}

		stream.write = function write(data, encoding, callback) {
			if(typeof encoding == "function") { callback = encoding; encoding = undefined; }
			whenOpen(function writeData() {
				var buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding || streamOptions.encoding);
				fs.writeSync(fd, buffer);
				stream.bytesWritten += buffer.length;
				if(callback) later(filePath, callback);
			});
			return true;
		};
		stream.end = function end(data, encoding, callback) {
			if(typeof data == "function") { callback = data; data = undefined; }
			if(typeof encoding == "function") { callback = encoding; encoding = undefined; }
			if(data !== undefined && data !== null) stream.write(data, encoding);
			later(filePath, function closeFile() {
				if(failed) return;
				whenOpen(function done() {
					stream.emit("finish");
					if(callback) callback();
					fs.closeSync(fd);
					stream.emit("close");
				});
			});
		};
		stream.destroy = stream.close = function destroy() { stream.end(); };

		later(filePath, function open() {
			try {
				checkError(filePath, "open");
				fd = fs.openSync(realPath(filePath), streamOptions.flags || "w", streamOptions.mode);
			}
			catch(err) {
				failed = true;
				stream.emit("error", virtualError(err));
				stream.emit("close");
				return;
			}
			stream.emit("open", fd);
			stream.emit("ready");
			queue.splice(0).forEach(function run(fun) { fun(); });
		});
		return stream;
	};

	return {
		fs: virtualFs,
		root: root,
		realPath: realPath,
		setDelay: function setDelay(prefix, ms) { delays[prefix] = ms; },
		setError: function setError(prefix, code) {
			if(code) errors[prefix] = code;
			else delete errors[prefix];
		},
		hasDelays: function hasDelays() { return Object.keys(delays).length > 0; },
		writeFile: function writeFile(virtualPath, content) {
			fs.mkdirSync(path.dirname(realPath(virtualPath)), {recursive: true});
			fs.writeFileSync(realPath(virtualPath), content);
		},
		readFile: function readFile(virtualPath) {
			return fs.existsSync(realPath(virtualPath)) ? fs.readFileSync(realPath(virtualPath), "utf8") : undefined;
		}
	};
};
