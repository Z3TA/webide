/*

	!DO:NOT:BUNDLE!

	?treesitter2=true&disable=js_parser

	TreeSitter2 - A TreeSitter based JavaScript parser plugin.
	Replaces the built-in JS parser (js_parser.js) with TreeSitter.

	https://tree-sitter.github.io/tree-sitter/

	npm install --save-dev tree-sitter-cli tree-sitter-javascript
	npx tree-sitter build-wasm node_modules/tree-sitter-javascript

	If it doesn't work, wget the files from https://tree-sitter.github.io/tree-sitter/playground

*/

import { Parser, Language } from "../../tree-sitter/web-tree-sitter.mjs";

var treeSitterReady = false;
var jsLanguage = null;
var trees = {}; // file.path -> tree
var pendingFiles = []; // Files that opened before tree-sitter was ready

// In the headless client, registerAsyncInit() tells the test runner to wait
// until we signal done before running tests.
var _asyncInitDone = typeof registerAsyncInit == "function" ? registerAsyncInit() : null;

if(!QUERY_STRING["treesitter2"]) {
	// Not active — release the init hold immediately
	if(_asyncInitDone) { _asyncInitDone(); _asyncInitDone = null; }
	// Not activated — register nothing
}
else {
	EDITOR.plugin({
		desc: "Treesitter2 JavaScript parser",
		load: loadTreeSitter2,
		unload: unloadTreeSitter2,
		order: 99 // Load before js_parser (order 100)
	});
}

async function loadTreeSitter2() {
	EDITOR.on("fileOpen", onFileOpen);
	EDITOR.on("fileChange", onFileChange, 100);

	console.log("treesitter2: Loading tree-sitter...");

	try {
		await Parser.init();
		jsLanguage = await Language.load("tree-sitter/tree-sitter-javascript2.wasm");
		treeSitterReady = true;
		console.log("treesitter2: Ready!");
		if(_asyncInitDone) { _asyncInitDone(); _asyncInitDone = null; }

		// Parse any files that were opened before we were ready
		for(var i = 0; i < pendingFiles.length; i++) {
			parseFile(pendingFiles[i]);
		}
		pendingFiles = [];
	}
	catch(err) {
		alertBox("treesitter2: Failed to initialize! Error: " + err.message);
		if(_asyncInitDone) { _asyncInitDone(); _asyncInitDone = null; }
	}
}

function unloadTreeSitter2() {
	EDITOR.removeEvent("fileOpen", onFileOpen);
	EDITOR.removeEvent("fileChange", onFileChange);

	// Clean up trees
	for(var path in trees) {
		if(trees.hasOwnProperty(path)) {
			trees[path].delete();
		}
	}
	trees = {};
	pendingFiles = [];
}

function shouldParse(file) {
	if(file.disableParsing) return false;
	if(file.isBig) return false;
	var ext = file.fileExtension;
	return ext == "js" || ext == "mjs" || ext == "jsx" || ext == "ts" || ext == "tsx";
}

function onFileOpen(file) {
	if(!shouldParse(file)) return;

	if(!treeSitterReady) {
		pendingFiles.push(file);
		return;
	}

	parseFile(file);
}

function onFileChange(file, type, characters, caretIndex, row, col) {
	if(!shouldParse(file)) return;
	if(!treeSitterReady) return;

	// For now, do a full reparse on every change.
	// A future optimization could use tree.edit() for incremental parsing.
	parseFile(file);
}

function parseFile(file) {
	if(!treeSitterReady || !jsLanguage) return;

	var parser = new Parser();
	parser.setLanguage(jsLanguage);

	// Don't pass oldTree for incremental parsing since we'd need to call tree.edit()
	// first to inform tree-sitter of the edit range — without that, stale byte
	// positions cause corrupt parses. Always do a full fresh parse instead.
	var oldTree = trees[file.path] || null;
	if(oldTree) oldTree.delete();
	var tree = parser.parse(file.text);

	trees[file.path] = tree;
	parser.delete();

	var parseData = extractParseData(file, tree);

	//console.log("treesitter2: parseData=" + JSON.stringify(parseData, null, 2));

	file.haveParsed(parseData);
}

function extractParseData(file, tree) {
	var functions = [];
	var quotes = [];
	var comments = [];
	var globalVariables = {};
	var codeBlockLeft = 0;
	var codeBlockRight = 0;
	var xmlTags = [];

	walkNode(tree.rootNode, null);

	return {
		language: "JavaScript",
		functions: functions,
		quotes: quotes,
		comments: comments,
		globalVariables: globalVariables,
		codeBlockLeft: codeBlockLeft,
		codeBlockRight: codeBlockRight,
		blockMatch: (codeBlockLeft - codeBlockRight) == 0,
		xmlTags: xmlTags
	};

	function walkNode(node, parentFunc) {

		// Count braces
		if(node.type == "{") codeBlockLeft++;
		else if(node.type == "}") codeBlockRight++;

		// Comments
		if(node.type == "comment") {
			comments.push({start: node.startIndex, end: node.endIndex});
		}

		// Strings
		else if(node.type == "string" || node.type == "template_string") {
			quotes.push({start: node.startIndex, end: node.endIndex});
		}

		// Function declarations
		else if(node.type == "function_declaration" || node.type == "function") {
			var func = extractFunction(node, !parentFunc);
			if(parentFunc) {
				parentFunc.subFunctions.push(func);
			}
			else {
				functions.push(func);
			}
			// Walk children with this function as parent
			walkChildren(node, func);
			return;
		}

		// Arrow functions and function expressions assigned to variables
		else if(node.type == "lexical_declaration" || node.type == "variable_declaration") {
			var extracted = extractVarFunction(node, !parentFunc);
			if(extracted) {
				if(parentFunc) {
					parentFunc.subFunctions.push(extracted);
				}
				else {
					functions.push(extracted);
				}
				walkChildren(node, extracted);
				return;
			}
			// Extract global variables
			else if(!parentFunc) {
				extractVariables(node, globalVariables);
			}
		}

		// Assignment expressions: foo = function() {} or foo.bar = function() {}
		else if(node.type == "expression_statement") {
			var assignFunc = extractAssignmentFunction(node, parentFunc);
			if(assignFunc) {
				if(parentFunc) {
					parentFunc.subFunctions.push(assignFunc);
				}
				else {
					functions.push(assignFunc);
				}
				walkChildren(node, assignFunc);
				return;
			}
		}

		// Arrow functions as call arguments: foo(x => x)
		else if(node.type == "call_expression") {
			extractCallbackFunctions(node, parentFunc);
			walkChildren(node, parentFunc);
			return;
		}

		// JSX elements
		else if(node.type == "jsx_element" || node.type == "jsx_self_closing_element" ||
				node.type == "jsx_opening_element") {
			xmlTags.push({
				start: node.startIndex,
				end: node.endIndex,
				wordLength: getJsxTagNameLength(node),
				selfEnding: node.type == "jsx_self_closing_element"
			});
		}

		walkChildren(node, parentFunc);
	}

	function walkChildren(node, parentFunc) {
		for(var i = 0; i < node.childCount; i++) {
			walkNode(node.child(i), parentFunc);
		}
	}

	function stripParens(text) {
		if(text && text.charAt(0) == "(" && text.charAt(text.length - 1) == ")") {
			return text.slice(1, -1);
		}
		return text || "";
	}

	function makeFunc(name, paramsText, bodyNode, startNode, isArrow, isLambda, isGlobal) {
		var start = bodyNode ? bodyNode.startIndex : startNode.startIndex;
		var end = bodyNode ? bodyNode.endIndex - 1 : startNode.endIndex - 1;
		var lineNumber = startNode.startPosition.row;
		var endRow = startNode.endPosition.row;
		return {
			name: name,
			arguments: stripParens(paramsText),
			start: start,
			end: end,
			subFunctions: [],
			variables: {},
			lineNumber: lineNumber,
			endRow: endRow,
			arrowFunction: isArrow || false,
			lambda: isLambda || false,
			global: isGlobal || false,
			prototype: {},
			returns: []
		};
	}

	function extractFunction(node, isGlobal) {
		var nameNode = node.childForFieldName("name");
		var paramsNode = node.childForFieldName("parameters");
		var bodyNode = node.childForFieldName("body");
		var name = nameNode ? nameNode.text : "";
		var args = paramsNode ? paramsNode.text : "";
		return makeFunc(name, args, bodyNode, node, false, false, isGlobal);
	}

	function extractVarFunction(node, isGlobal) {
		// Check if this is: var/let/const name = function() {} or var/let/const name = () => {}
		for(var i = 0; i < node.childCount; i++) {
			var child = node.child(i);
			if(child.type == "variable_declarator") {
				var nameNode = child.childForFieldName("name");
				var valueNode = child.childForFieldName("value");
				if(valueNode && (valueNode.type == "function" || valueNode.type == "arrow_function")) {
					var name = nameNode ? nameNode.text : "";
					var paramsNode = valueNode.childForFieldName("parameters");
					var args = paramsNode ? paramsNode.text : (valueNode.type == "arrow_function" ? getArrowParams(valueNode) : "");
					var bodyNode = valueNode.childForFieldName("body");
					var isArrow = valueNode.type == "arrow_function";
					// Named function expressions inside var still use the var name
					return makeFunc(name, args, bodyNode, node, isArrow, false, isGlobal);
				}
			}
		}
		return null;
	}

	function getArrowParams(arrowNode) {
		// Arrow functions: x => x  (single param, no parens) or (x, y) => x+y
		var paramsNode = arrowNode.childForFieldName("parameters");
		if(paramsNode) return paramsNode.text;
		// Single param: first child before "=>"
		var paramNode = arrowNode.childForFieldName("parameter");
		if(paramNode) return paramNode.text;
		// Fall back: look for identifier before arrow
		for(var i = 0; i < arrowNode.childCount; i++) {
			var c = arrowNode.child(i);
			if(c.type == "=>" ) break;
			if(c.type == "identifier") return c.text;
		}
		return "";
	}

	function extractAssignmentFunction(exprStmtNode, parentFunc) {
		// Matches: foo = function() {}, foo.bar = function() {}, Foo.prototype.bar = function() {}
		for(var i = 0; i < exprStmtNode.childCount; i++) {
			var child = exprStmtNode.child(i);
			if(child.type != "assignment_expression") continue;
			var leftNode = child.childForFieldName("left");
			var rightNode = child.childForFieldName("right");
			if(!rightNode) continue;
			if(rightNode.type != "function" && rightNode.type != "arrow_function") continue;

			var name = leftNode ? leftNode.text : "";
			var paramsNode = rightNode.childForFieldName("parameters");
			var args = paramsNode ? paramsNode.text : (rightNode.type == "arrow_function" ? getArrowParams(rightNode) : "");
			var bodyNode = rightNode.childForFieldName("body");
			var isArrow = rightNode.type == "arrow_function";

			// Determine if global: assignment to undeclared or known global var
			var isGlobal = false;
			if(!parentFunc) {
				isGlobal = true;
			} else {
				// Inside a function: check if left side refers to a global variable
				if(leftNode) {
					var rootName = name.split(".")[0];
					if(globalVariables[rootName] || !parentFunc.variables[rootName]) {
						isGlobal = true;
					}
				}
			}

			// Track prototype
			if(leftNode && leftNode.text.indexOf(".prototype.") != -1) {
				var parts = leftNode.text.split(".prototype.");
				var className = parts[0];
				var methodName = parts[1];
				// Find the class function and add to its prototype
				for(var fi = 0; fi < functions.length; fi++) {
					if(functions[fi].name == className) {
						functions[fi].prototype[methodName] = true;
						break;
					}
				}
			}

			// Track keys on global variables: global.foo = ...
			if(leftNode && leftNode.type == "member_expression") {
				var objNode = leftNode.childForFieldName("object");
				var propNode = leftNode.childForFieldName("property");
				if(objNode && propNode) {
					var objName = objNode.text;
					if(globalVariables[objName]) {
						globalVariables[objName].keys[propNode.text] = {type: "unknown", value: "", keys: {}, method: rightNode.type == "function" || rightNode.type == "arrow_function"};
					} else if(!parentFunc) {
						// globalVar.key = value
						if(!globalVariables[objName]) {
							globalVariables[objName] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
						}
						globalVariables[objName].keys[propNode.text] = {type: "unknown", value: "", keys: {}, method: false};
					}
				}
			} else if(leftNode && leftNode.type == "identifier" && !parentFunc) {
				// Global assignment without var: globalVar = function() {}
				if(!globalVariables[name]) {
					globalVariables[name] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
				}
			}

			var func = makeFunc(name, args, bodyNode, exprStmtNode, isArrow, false, isGlobal);
			return func;
		}
		return null;
	}

	function extractCallbackFunctions(callNode, parentFunc) {
		// foo(x => y), foo(function() {})
		var argsNode = callNode.childForFieldName("arguments");
		if(!argsNode) return;
		for(var i = 0; i < argsNode.childCount; i++) {
			var arg = argsNode.child(i);
			if(arg.type == "function" || arg.type == "arrow_function") {
				var paramsNode = arg.childForFieldName("parameters");
				var args = paramsNode ? paramsNode.text : (arg.type == "arrow_function" ? getArrowParams(arg) : "");
				var bodyNode = arg.childForFieldName("body");
				// Named function expression: function bar() {}
				var nameNode = arg.childForFieldName("name");
				var name = nameNode ? nameNode.text : "";
				var isArrow = arg.type == "arrow_function";
				var func = makeFunc(name, args, bodyNode, arg, isArrow, true, false);
				if(parentFunc) {
					parentFunc.subFunctions.push(func);
				} else {
					functions.push(func);
				}
				walkChildren(arg, func);
			}
		}
	}

	function extractVariables(node, vars) {
		for(var i = 0; i < node.childCount; i++) {
			var child = node.child(i);
			if(child.type == "variable_declarator") {
				var nameNode = child.childForFieldName("name");
				if(nameNode && nameNode.type == "identifier") {
					vars[nameNode.text] = {
						type: "unknown",
						value: "",
						keys: {},
						method: false,
						args: ""
					};
				}
			}
		}
	}

	function getJsxTagNameLength(node) {
		for(var i = 0; i < node.childCount; i++) {
			var child = node.child(i);
			if(child.type == "identifier" || child.type == "jsx_identifier" ||
			   child.type == "member_expression" || child.type == "nested_identifier") {
				return child.text.length;
			}
		}
		return 0;
	}
}

// TEST-CODE-START

EDITOR.setTestPriority(1);

EDITOR.addTest(function findFunctionReturnValues(callback) {
	EDITOR.openFile("findSimpleFunction.js", 'function add(a,b) {\nreturn a+b;\n}\n', function(err, file) {

		if(!file.parsed) throw new Error("The file was not parsed!?");

		if(!file.parsed.functions) throw new Error("No functions found!?");

		console.log("file.parsed.functions=" + JSON.stringify(file.parsed.functions, null, 2));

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

EDITOR.addTest(1, function functionDetailsAfterEdit(callback) {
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


// TEST-CODE-END
