
(function() {
	"use strict";

	EDITOR.setTestPriority(2000);

//console.log("treesitter2: Adding tests...");


EDITOR.addTest(function autoIndentation(callback) {
	EDITOR.openFile("indentation.js", '{\n{\n{\n\n}\n}\n}\n', function(err, file) {

		//console.log(file.text);

		if(file.grid[0].indentation != 0) throw new Error("Expected indentation on line 1 should be 0, not " + file.grid[1].indentation);
		if(file.grid[1].indentation != 1) throw new Error("Expected indentation on line 2 should be 1, not " + file.grid[1].indentation);
		if(file.grid[2].indentation != 2) throw new Error("Expected indentation on line 3 should be 2, not " + file.grid[1].indentation);
		if(file.grid[3].indentation != 3) throw new Error("Expected indentation on line 4 should be 3, not " + file.grid[1].indentation);
		if(file.grid[4].indentation != 2) throw new Error("Expected indentation on line 5 should be 2, not " + file.grid[1].indentation);
		if(file.grid[5].indentation != 1) throw new Error("Expected indentation on line 6 should be 1, not " + file.grid[1].indentation);
		if(file.grid[6].indentation != 0) throw new Error("Expected indentation on line 6 should be 0, not " + file.grid[1].indentation);

		EDITOR.closeFile(file.path);
		callback(true);

	});
});

EDITOR.addTest(function findFunctionReturnValues(callback) {
	EDITOR.openFile("findSimpleFunction.js", 'function add(a,b) {\nreturn a+b;\n}\n', function(err, file) {

		if(!file.parsed) throw new Error("The file was not parsed!?");

		if(!file.parsed.functions) throw new Error("No functions found!?");

		//console.log("file.parsed.functions=" + JSON.stringify(file.parsed.functions, null, 2));

		var f = file.parsed.functions[0];

		if(f.returns.length == 0) throw new Error("No return values in the parsed function!");

		EDITOR.closeFile(file.path);

		callback(true);
	});
});

EDITOR.addTest(function findSimpleFunction(callback) {
	EDITOR.openFile("findSimpleFunction.js", 'function simpleFunction() {\nreturn 1;\n}\n', function(err, file) {

		if(!file.parsed) throw new Error("The file was not parsed!?");

		if(!file.parsed.functions) throw new Error("No functions found!?");

		//console.log("file.parsed.functions=" + JSON.stringify(file.parsed.functions, null, 2));


		EDITOR.closeFile(file.path);

		callback(true);
	});
});

EDITOR.addTest(function findVariables(callback) {
	EDITOR.openFile("twoGlobalVariables.js", 'var global1=1;\nvar global2=2;\n', function(err, file) {

		if(!file.parsed) throw new Error("The file was not parsed!?");

		if(!file.parsed.globalVariables) throw new Error("No globalVariables found!?");

		//console.log("file.parsed.globalVariables=" + JSON.stringify(file.parsed.globalVariables, null, 2));

		if(!file.parsed.globalVariables["global1"]) throw new Error("Global variable global1 was not found!");

		EDITOR.closeFile(file.path);

		callback(true);
	});
});

EDITOR.addTest(function functionDetails(callback) {
	EDITOR.openFile("functionDetails.js", 'function sum(a,b) {\nreturn a+b;\n}\n', function(err, file) {

		if(!file.parsed) throw new Error("The file was not parsed!?");

		if(!file.parsed.functions) throw new Error("No functions found!?");

		var f = file.parsed.functions[0];

		//console.log(JSON.stringify(f, null, 2));

		if(f.start != 18) throw new Error("The function body start property " + f.start + " should be at 18: { or the first character in the function body!\n" + showChars(file.text));
		if(f.end != 32) throw new Error("The function body start property " + f.start + " should be at 32: } or the last character in the function body!\n" + showChars(file.text));

		//console.log(typeof f.arguments);

		if(f.arguments!="a,b") throw new Error("The funnction arguments should be the text inside the parentheses not including the parentheses!");

		if(!f.global===true) throw new Error("The funnction should have the global property set to true because it's not inside any other function!");

		EDITOR.closeFile(file.path);

		callback(true);
	});
});


EDITOR.addTest(function functionDetails2(callback) {
EDITOR.openFile("functionDetails2.js", '// This is a comment!\n\nfunction sum(a, b, c) {\n\nreturn a+b+c;\n\n}\n', function(err, file) {

if(!file.parsed) throw new Error("The file was not parsed!?");

if(!file.parsed.functions) throw new Error("No functions found!?");

var f = file.parsed.functions[0];

//console.log(JSON.stringify(f, null, 2));

		if(f.start != 45) throw new Error("The function body start property " + f.start + " should be at 45: { or the first character in the function body!\n" + showChars(file.text));
		if(f.end != 63) throw new Error("The function body start property " + f.start + " should be at 63: } or the last character in the function body!\n" + showChars(file.text));

//console.log(typeof f.arguments);

		if(f.arguments!="a, b, c") throw new Error("The funnction arguments should be the text inside the parentheses not including the parentheses!");

if(!f.global===true) throw new Error("The funnction should have the global property set to true because it's not inside any other function!");

EDITOR.closeFile(file.path);

callback(true);
});
});

EDITOR.addTest(function functionDetailsAfterEdit(callback) {
	EDITOR.openFile("functionDetailsWhenEdting.js", '// This is a comment!\n\nfunction sum(a, b, c) {\n\nreturn a+b+c;\n\n}\n', function(err, file) {

		if(!file.parsed) throw new Error("The file was not parsed!?");

		if(!file.parsed.functions) throw new Error("No functions found!?");

		var f = file.parsed.functions[0];

		//console.log(JSON.stringify(f, null, 2));

		if(f.start != 45) throw new Error("The function body start property " + f.start + " should be at 45: { or the first character in the function body!\n" + showChars(file.text));
		if(f.end != 63) throw new Error("The function body start property " + f.start + " should be at 63: } or the last character in the function body!\n" + showChars(file.text));

		//console.log(typeof f.arguments);

		if(f.arguments!="a, b, c") throw new Error("The funnction arguments should be the text inside the parentheses not including the parentheses!");

		file.moveCaret(undefined, 0, 22);

		EDITOR.mock("typing", "Yoo!");

		//console.log(file.text);

		//console.log(JSON.stringify(file.parsed, null, 2));

		var f = file.parsed.functions[0];

		if(f.name != "sum") throw new Error("Does the parser handle file edits!? Function name=" + f.name + " should still be sum after editing!");

		if(f.start != 49) throw new Error("The function body start property " + f.start + " should be at 49: { or the first character in the function body!\n" + showChars(file.text));
		if(f.end != 67) throw new Error("The function body start property " + f.start + " should be at 67: } or the last character in the function body!\n" + showChars(file.text));

		EDITOR.closeFile(file.path);

		callback(true);
	});
});

EDITOR.addTest(function htmlDivIndentation(callback) {
	EDITOR.openFile("htmlDivIndentation.htm", '<div>\n\n</div>\n', function(err, file) {

		if(file.grid[0].indentation != 0) throw new Error("Expected line 1 (<div>) indentation=0, got " + file.grid[0].indentation);
		if(file.grid[1].indentation != 1) throw new Error("Expected line 2 (empty) indentation=1, got " + file.grid[1].indentation);
		if(file.grid[2].indentation != 0) throw new Error("Expected line 3 (</div>) indentation=0, got " + file.grid[2].indentation);

		EDITOR.closeFile(file.path);
		callback(true);

	});
});

EDITOR.addTest(function scriptTagInHtml(callback) {
	EDITOR.openFile("scriptTagInHtml.htm", '<script>\n\n</script>\n', function(err, file) {

		if(!file.parsed) throw new Error("File was not parsed!");
		if(file.parsed.xmlTags.length < 2) throw new Error("Expected at least 2 xmlTags (opening and closing script), got " + file.parsed.xmlTags.length);

		EDITOR.closeFile(file.path);
		callback(true);

	});
});

EDITOR.setTestPriority(0);


function showChars(text) {
	var arr = [];
	for (var i=0; i<text.length; i++) {
		arr.push(i + ": " + char(text[i]));
	}

	return arr.join("\n");

	function char(s) {
		if(s == " ") return "space";
		if(s == "\t") return "tab";
		if(s == "\r") return "carrige return";
		if(s == "\n") return "new line";
		return s;
	}
}


})();