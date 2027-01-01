/*

	Tests for the static site generator

*/

EDITOR.addTest(function ssgCompileEmptyFile(callback) {
	var testFolder = EDITOR.user.homeDir + "tmp/ssg-test-empty-file/";
	var srcDir = testFolder + "src/";
	var previewDir = testFolder + "preview/";
	EDITOR.createPath(srcDir, function(err) {
		if(err) throw err;
		EDITOR.saveToDisk(srcDir + "empty.htm", "", function(err) {
			if(err) throw err;

			var opt = {source: srcDir, destination: previewDir, publish: false};

			var timeout = 2000; // ms
			CLIENT.cmd("SSG.compile", opt, timeout, function(err, json) {
				if(err) throw err;

				// Cleanup
				CLIENT.cmd("deleteDirectory", {directory: testFolder, recursive: true}, function(err, json) {
					if(err) throw err
					callback(true);
				});
			});
		});
	});
});

EDITOR.addTest(function ssgCompileMarkdown(callback) {
	var testFolder = EDITOR.user.homeDir + "tmp/ssg-test-markdown/";
	var srcDir = testFolder + "src/";
	var previewDir = testFolder + "preview/";
	EDITOR.createPath(srcDir, function(err) {
		if(err) throw err;
		EDITOR.saveToDisk(srcDir + "markdown.md", "# Hello world\nThis is a **markdown** file\n", function(err) {
			if(err) throw err;

			var opt = {source: srcDir, destination: previewDir, publish: false};

			var timeout = 2000; // ms
			CLIENT.cmd("SSG.compile", opt, timeout, function(err, json) {
				if(err) throw err;

				// Cleanup
				CLIENT.cmd("deleteDirectory", {directory: testFolder, recursive: true}, function(err, json) {
					if(err) throw err
					callback(true);
				});
				
			});
		});
	});
});

EDITOR.addTest(function ssgTwoCompilesAtTheSameTimeBothAnswer(callback) {
	var testFolder = EDITOR.user.homeDir + "tmp/ssg-test-two-compiles/";
	var answers = 0;

	createSiteAndCompile("first");
	createSiteAndCompile("second");

	function createSiteAndCompile(siteName) {
		var srcDir = testFolder + siteName + "/src/";
		EDITOR.createPath(srcDir, function sourceFolderCreated(err) {
			if(err) throw err;
			EDITOR.saveToDisk(srcDir + "page.htm", "<p>" + siteName + "</p>", function pageSaved(err) {
				if(err) throw err;

				var opt = {source: srcDir, destination: testFolder + siteName + "/preview/", publish: false};
				var timeout = 5000; // ms
				CLIENT.cmd("SSG.compile", opt, timeout, function siteCompiled(err) {
					if(err) throw err;
					if(++answers == 2) deleteTestFolder();
				});
			});
		});
	}

	function deleteTestFolder() {
		CLIENT.cmd("deleteDirectory", {directory: testFolder, recursive: true}, function testFolderDeleted(err) {
			if(err) throw err;
			callback(true);
		});
	}
});
