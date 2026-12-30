/*
	Which git version of the editor is running

	The server can't ask git, because it often runs inside Docker where git can't read the repository
	(a worktree's .git is a link to a folder outside the mounted directory).
	Instead dev-scripts/write-version.sh writes version.json on the host (it's run by the git hooks in dev-scripts/git-hooks)
	and we read it here.

	version.json is only updated on commit/checkout/merge/rebase, so to notice later edits we also check if any source file
	has been changed after version.json was written. Then "+modified" is added to the version, eg. main@18.0.0-419-g3114fec2+modified

	There is no version.json in a release (it's gitignored), then the version is null.

	Usage:
	var gitVersion = require("./git_version.js");
	gitVersion.read(installDir, function(err, info) { info.version ... });
	gitVersion.cached() // The last read info, or null

*/

"use strict";

var fs = require("fs");
var path = require("path");

// Only these folders and file types are checked for changes. Files that the editor itself generates are not in them
var SOURCE_FOLDERS = ["client", "server", "shared", "headless-client"];
var SOURCE_EXTENSIONS = [".js", ".mjs", ".htm", ".html", ".css", ".json"];
var SKIP_FOLDERS = ["node_modules", "noVNC", "EspruinoTools"];

var cachedInfo = null;
var reading = false;
var waiting = [];

function read(installDir, callback) {

	// Several connections might ask at the same time, only read once
	waiting.push(callback);
	if(reading) return;
	reading = true;

	var versionFile = path.join(installDir, "version.json");

	fs.stat(versionFile, function statVersionFile(err, stat) {
		if(err) {
			if(err.code == "ENOENT") return done(null, null);
			return done(err);
		}

		fs.readFile(versionFile, "utf8", function versionFileRead(err, text) {
			if(err) return done(err);

			var info = parseJson(text);
			if(!info || !info.version) return done(new Error("Unable to parse " + versionFile + " text=" + text));

			findFileChangedAfter(installDir, stat.mtime.getTime(), function changedFileFound(err, changedFile) {
				if(err) return done(err);

				info.versionFileTime = stat.mtime.toISOString();
				info.modified = !!changedFile;
				if(changedFile) {
					info.modifiedFile = changedFile;
					info.version = info.version + "+modified";
				}

				done(null, info);
			});
		});
	});

	function done(err, info) {
		reading = false;
		if(!err) cachedInfo = info;
		var callbacks = waiting.slice();
		waiting.length = 0;
		callbacks.forEach(function callIt(cb) {
			cb(err, info);
		});
	}
}

function cached() {
	return cachedInfo;
}

function findFileChangedAfter(installDir, time, callback) {
	/*
		Calls back with the path of the first source file found that has been changed after time, or null
	*/
	var folders = SOURCE_FOLDERS.map(function fullPath(folder) {
		return path.join(installDir, folder);
	});
	var found = null;
	var pending = 0;
	var calledBack = false;

	folders.forEach(checkFolder);
	if(pending == 0) finish();

	function checkFolder(folder) {
		pending++;
		fs.readdir(folder, {withFileTypes: true}, function folderRead(err, entries) {
			if(!err && !found) {
				entries.forEach(function checkEntry(entry) {
					var entryPath = path.join(folder, entry.name);
					if(entry.isDirectory()) {
						if(SKIP_FOLDERS.indexOf(entry.name) == -1) checkFolder(entryPath);
					}
					else if(entry.isFile() && SOURCE_EXTENSIONS.indexOf(path.extname(entry.name)) != -1) {
						checkFile(entryPath);
					}
				});
			}
			// Folders that can't be read (eg. missing) are ignored
			oneDone();
		});
	}

	function checkFile(filePath) {
		pending++;
		fs.stat(filePath, function fileStat(err, stat) {
			if(!err && !found && stat.mtime.getTime() > time) found = path.relative(installDir, filePath);
			oneDone();
		});
	}

	function oneDone() {
		pending--;
		if(pending == 0) finish();
	}

	function finish() {
		if(calledBack) return;
		calledBack = true;
		callback(null, found);
	}
}

function parseJson(text) {
	try {
		return JSON.parse(text);
	}
	catch(err) {
		return null;
	}
}

module.exports = {
	read: read,
	cached: cached
};
