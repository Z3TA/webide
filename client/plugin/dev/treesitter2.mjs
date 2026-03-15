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

if(QUERY_STRING["treesitter2"] != "true") {
	console.log("treesitter2: Not loading treesitter2!");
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

function isJsFile(file) {
	var ext = file.fileExtension;
	return ext == "js" || ext == "mjs" || ext == "jsx" || ext == "ts" || ext == "tsx";
}

function isHtmlFile(file) {
	var ext = file.fileExtension;
	return ext == "htm" || ext == "html" || !ext || ext == "jsp" || ext == "php";
}

function shouldParse(file) {
	if(file.disableParsing) return false;
	if(file.isBig) return false;
	return isJsFile(file) || isHtmlFile(file);
}

function onFileOpen(file) {
	if(!shouldParse(file)) return;

	if(isHtmlFile(file)) {
		file.haveParsed(parseHtmlData(file));
		return;
	}

	if(!treeSitterReady) {
		pendingFiles.push(file);
		return;
	}

	parseFile(file);
}

function onFileChange(file, type, characters, caretIndex, row, col) {
	if(!shouldParse(file)) return;

	if(isHtmlFile(file)) {
		file.haveParsed(parseHtmlData(file));
		return;
	}

	if(!treeSitterReady) return;

	// For now, do a full reparse on every change.
	// A future optimization could use tree.edit() for incremental parsing.
	parseFile(file);
}

function parseHtmlData(file) {
	var text = file.text;
	var xmlTags = [];
	var quotes = [];
	var comments = [];
	var i = 0;
	var n = text.length;

	while(i < n) {
		// HTML comment: <!-- ... -->
		if(text[i] == '<' && text.slice(i, i+4) == '<!--') {
			var end = text.indexOf('-->', i+4);
			if(end == -1) end = n - 3;
			comments.push({start: i, end: end + 3});
			i = end + 3;
			continue;
		}
		// HTML tag: <tagname> or </tagname> or <tagname ... />
		if(text[i] == '<') {
			var j = i + 1;
			var isClosing = j < n && text[j] == '/';
			if(isClosing) j++;
			// Must be a letter to be a valid tag
			if(j < n && /[a-zA-Z!]/.test(text[j])) {
				var nameStart = j;
				while(j < n && /[a-zA-Z0-9_\-:]/.test(text[j])) j++;
				var tagName = text.slice(nameStart, j);
				if(tagName == "!DOCTYPE" || tagName == "!--") { i++; continue; }
				// Skip attributes, handling quoted values
				while(j < n && text[j] != '>') {
					if(text[j] == '"') {
						j++;
						while(j < n && text[j] != '"') j++;
						if(j < n) j++;
					}
					else if(text[j] == "'") {
						j++;
						while(j < n && text[j] != "'") j++;
						if(j < n) j++;
					}
					else j++;
				}
				if(j < n && text[j] == '>') {
					var wordLength = (isClosing ? 2 : 1) + tagName.length;  // includes < and optionally /
					xmlTags.push({
						start: i,
						end: j,
						wordLength: wordLength,
						selfEnding: j > 0 && text[j-1] == '/'
					});
					i = j + 1;
					continue;
				}
			}
		}
		i++;
	}

	// Compute indentation per line based on tag nesting
	var lines = text.split('\n');
	var gridIndentation = [];
	var depth = 0;
	var voidTags = {area:1,base:1,br:1,col:1,embed:1,hr:1,img:1,input:1,link:1,meta:1,param:1,source:1,track:1,wbr:1};
	for(var li = 0; li < lines.length; li++) {
		var line = lines[li].trim();
		// Closing tag decreases indentation for this line
		var lineDepth = depth;
		var m;
		var closeRe = /<\/([a-zA-Z][a-zA-Z0-9]*)/g;
		while((m = closeRe.exec(line)) !== null) {
			if(depth > 0) depth--;
		}
		lineDepth = depth;
		gridIndentation.push(lineDepth);
		// Opening tags (non-void, non-self-closing) increase indentation for next lines
		var openRe = /<([a-zA-Z][a-zA-Z0-9]*)[^>]*>/g;
		while((m = openRe.exec(line)) !== null) {
			var tname = m[1].toLowerCase();
			var full = m[0];
			if(!voidTags[tname] && full[full.length-2] != '/') depth++;
		}
	}

	return {
		language: "HTML",
		functions: [],
		quotes: quotes,
		comments: comments,
		globalVariables: {},
		codeBlockLeft: 0,
		codeBlockRight: 0,
		blockMatch: true,
		xmlTags: xmlTags,
		_gridIndentation: gridIndentation
	};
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

		// Function declarations (statements)
		else if(node.type == "function_declaration") {
			var func = extractFunction(node, !parentFunc, false);
			if(parentFunc) {
				parentFunc.subFunctions.push(func);
			}
			else {
				functions.push(func);
			}
			walkChildren(node, func);
			return;
		}

		// Function expressions and arrow functions as standalone values
		// (not assigned to a var/const/let — those are handled in variable_declaration)
		// e.g. IIFEs, named functions in object literals, callbacks
		else if(node.type == "function_expression" || node.type == "arrow_function") {
			// Skip if parent already extracted this (handled by extractVarFunction/extractAssignmentFunction)
			// Only process orphan function expressions here (e.g. inside call arguments or object properties)
			var func = extractFunction(node, false, true);
			if(parentFunc) {
				parentFunc.subFunctions.push(func);
			}
			else {
				functions.push(func);
			}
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
				// Walk only the function body (avoid re-processing the function_expression node)
				if(extracted._bodyNode) walkChildren(extracted._bodyNode, extracted);
				return;
			}
			// Extract variables (global or local)
			else if(!parentFunc) {
				var varName = extractVariables(node, globalVariables);
				if(varName) extractObjectFunctions(varName, node, parentFunc, true);
				return;
			}
			else {
				var varName2 = extractVariables(node, parentFunc.variables);
				if(varName2) extractObjectFunctions(varName2, node, parentFunc, false);
				return;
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
				// Walk only the assigned function's body to avoid re-processing the function_expression node
			var assignBodyNode = assignFunc._bodyNode;
			if(assignBodyNode) walkChildren(assignBodyNode, assignFunc);
				return;
			}
			// Track non-function assignments: global.foo = val, this.x = val, etc.
			trackAssignment(node, parentFunc);
		}

		// Bare assignment_expression (e.g. for-loop initializer: for(i=0; ...))
		else if(node.type == "assignment_expression") {
			trackBareAssignment(node, parentFunc);
		}

		// Return statements
		else if(node.type == "return_statement") {
			if(parentFunc) {
				var retVal = extractReturnValue(node);
				parentFunc.returns.push(retVal);
			}
			walkChildren(node, parentFunc);
			return;
		}

		// call_expression: just walk children normally; function_expression/arrow_function inside will be handled by their handlers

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
		// Use body's { for start, body's } for end (if body is a statement_block)
		var useBody = bodyNode && bodyNode.type == "statement_block";
		var start = useBody ? bodyNode.startIndex : startNode.startIndex;
		var end = useBody ? bodyNode.endIndex - 1 : startNode.endIndex - 1;
		var lineNumber = startNode.startPosition.row;
		var endRow = startNode.endPosition.row;
		var f = {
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
		f._bodyNode = bodyNode;  // For body-only walking to avoid double-processing
		return f;
	}

	function extractFunction(node, isGlobal, isLambda) {
		var nameNode = node.childForFieldName("name");
		var paramsNode = node.childForFieldName("parameters");
		var bodyNode = node.childForFieldName("body");
		var name = nameNode ? nameNode.text : "";
		var args = paramsNode ? paramsNode.text : "";
		var isArrow = node.type == "arrow_function";
		if(isArrow && !args) args = getArrowParams(node);
		var func = makeFunc(name, args, bodyNode, node, isArrow, isLambda || false, isGlobal);
		// Register parameters as local variables so they're not treated as globals
		if(paramsNode) extractParams(paramsNode, func.variables);
		else if(isArrow) extractArrowParam(node, func.variables);
		return func;
	}

	function extractParams(paramsNode, vars) {
		for(var i = 0; i < paramsNode.childCount; i++) {
			var child = paramsNode.child(i);
			if(child.type == "identifier") {
				vars[child.text] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
			}
			else if(child.type == "assignment_pattern") {
				var left = child.childForFieldName("left");
				if(left && left.type == "identifier") {
					vars[left.text] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
				}
			}
			else if(child.type == "rest_pattern") {
				var id = child.namedChild(0);
				if(id && id.type == "identifier") {
					vars[id.text] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
				}
			}
		}
	}

	function extractArrowParam(arrowNode, vars) {
		// Single param arrow: x => x (no parens)
		var paramNode = arrowNode.childForFieldName("parameter");
		if(paramNode && paramNode.type == "identifier") {
			vars[paramNode.text] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
			return;
		}
		// Fallback: first child before =>
		for(var i = 0; i < arrowNode.childCount; i++) {
			var c = arrowNode.child(i);
			if(c.type == "=>") break;
			if(c.type == "identifier") {
				vars[c.text] = {type: "unknown", value: "", keys: {}, method: false, args: ""};
				break;
			}
		}
	}

	function extractVarFunction(node, isGlobal) {
		// Check if this is: var/let/const name = function() {} or var/let/const name = () => {}
		for(var i = 0; i < node.childCount; i++) {
			var child = node.child(i);
			if(child.type == "variable_declarator") {
				var nameNode = child.childForFieldName("name");
				var valueNode = child.childForFieldName("value");
				if(valueNode && (valueNode.type == "function_expression" || valueNode.type == "arrow_function")) {
					var name = nameNode ? nameNode.text : "";
					var paramsNode = valueNode.childForFieldName("parameters");
					var args = paramsNode ? paramsNode.text : (valueNode.type == "arrow_function" ? getArrowParams(valueNode) : "");
					var bodyNode = valueNode.childForFieldName("body");
					var isArrow = valueNode.type == "arrow_function";
					var func = makeFunc(name, args, bodyNode, node, isArrow, false, isGlobal);
					if(paramsNode) extractParams(paramsNode, func.variables);
					else if(isArrow) extractArrowParam(valueNode, func.variables);
					return func;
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
			if(rightNode.type != "function_expression" && rightNode.type != "arrow_function") continue;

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
						globalVariables[objName].keys[propNode.text] = {type: "unknown", value: "", keys: {}, method: rightNode.type == "function_expression" || rightNode.type == "arrow_function"};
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

function trackAssignment(exprStmtNode, parentFunc) {
		for(var i = 0; i < exprStmtNode.childCount; i++) {
			var child = exprStmtNode.child(i);
			if(child.type != "assignment_expression") continue;
			var leftNode = child.childForFieldName("left");
			var rightNode = child.childForFieldName("right");
			if(!leftNode || !rightNode) continue;

			if(leftNode.type == "member_expression") {
				var objNode = leftNode.childForFieldName("object");
				var propNode = leftNode.childForFieldName("property");
				if(!objNode || !propNode) continue;
				var objName = objNode.text;
				var propName = propNode.text;
				var isMethod = rightNode.type == "function" || rightNode.type == "arrow_function";
				var entry = {type: valueType(rightNode), value: "", keys: {}, method: isMethod};

				// Track this.x = val inside a function
				if(objName == "this" && parentFunc) {
					if(!parentFunc.variables["this"]) {
						parentFunc.variables["this"] = {type: "Object", value: "", keys: {}, method: false, args: ""};
					}
					parentFunc.variables["this"].keys[propName] = entry;
				}
				// Track globalVar.key = val
				else if(globalVariables[objName]) {
					globalVariables[objName].keys[propName] = entry;
				}
			}
			else if(leftNode.type == "identifier") {
				// Bare assignment without var: globalVar = val (only if not a local)
				var name = leftNode.text;
				var isLocal = parentFunc && parentFunc.variables[name];
				if(!isLocal) {
					if(!globalVariables[name]) {
						globalVariables[name] = {type: valueType(rightNode), value: "", keys: {}, method: false, args: ""};
					}
				}
			}
		}
	}

	function trackBareAssignment(assignNode, parentFunc) {
		// Same as trackAssignment but operates on a bare assignment_expression node
		var leftNode = assignNode.childForFieldName("left");
		var rightNode = assignNode.childForFieldName("right");
		if(!leftNode || !rightNode) return;
		if(leftNode.type == "member_expression") {
			var objNode = leftNode.childForFieldName("object");
			var propNode = leftNode.childForFieldName("property");
			if(objNode && propNode) {
				var objName = objNode.text;
				var propName = propNode.text;
				var isMethod = rightNode.type == "function_expression" || rightNode.type == "arrow_function";
				var entry = {type: valueType(rightNode), value: "", keys: {}, method: isMethod};
				if(objName == "this" && parentFunc) {
					if(!parentFunc.variables["this"]) {
						parentFunc.variables["this"] = {type: "Object", value: "", keys: {}, method: false, args: ""};
					}
					parentFunc.variables["this"].keys[propName] = entry;
				}
				else if(globalVariables[objName]) {
					globalVariables[objName].keys[propName] = entry;
				}
			}
		}
		else if(leftNode.type == "identifier") {
			var name = leftNode.text;
			var isLocal = parentFunc && parentFunc.variables[name];
			if(!isLocal && !globalVariables[name]) {
				globalVariables[name] = {type: valueType(rightNode), value: "", keys: {}, method: false, args: ""};
			}
		}
	}

	function valueType(node) {
		if(!node) return "unknown";
		if(node.type == "object") return "Object";
		if(node.type == "array") return "Array";
		if(node.type == "number") return "Number";
		if(node.type == "string" || node.type == "template_string") return "String";
		if(node.type == "true" || node.type == "false") return "Boolean";
		if(node.type == "new_expression") {
			var consNode = node.childForFieldName ? node.childForFieldName("constructor") : null;
			if(consNode) return consNode.text;
		}
		return "unknown";
	}

	function extractReturnValue(returnNode) {
		// Find the value child of the return statement
		for(var i = 0; i < returnNode.childCount; i++) {
			var child = returnNode.child(i);
			if(child.type == "object") {
				return extractObjectLiteral(child);
			}
			else if(child.type != "return" && child.type != ";") {
				return {type: "unknown", value: child.text, keys: {}};
			}
		}
		return {type: "void", value: "", keys: {}};
	}

	function extractObjectLiteral(objectNode) {
		var keys = {};
		for(var i = 0; i < objectNode.childCount; i++) {
			var child = objectNode.child(i);
			if(child.type == "pair") {
				var keyNode = child.childForFieldName("key");
				var valNode = child.childForFieldName("value");
				if(keyNode) {
					var keyName = keyNode.type == "string" ? keyNode.text.slice(1, -1) : keyNode.text;
					keys[keyName] = {
						type: valNode ? valNode.type : "unknown",
						value: valNode ? valNode.text : "",
						keys: {},
						method: valNode && (valNode.type == "function" || valNode.type == "arrow_function")
					};
				}
			}
		}
		return {type: "Object", value: "", keys: keys};
	}

	function extractVariables(node, vars) {
		var firstName = null;
		for(var i = 0; i < node.childCount; i++) {
			var child = node.child(i);
			if(child.type == "variable_declarator") {
				var nameNode = child.childForFieldName("name");
				var valNode = child.childForFieldName("value");
				if(nameNode && nameNode.type == "identifier") {
					vars[nameNode.text] = {
						type: valueType(valNode),
						value: "",
						keys: valNode && valNode.type == "object" ? extractObjectKeys(valNode) : {},
						method: false,
						args: ""
					};
					if(!firstName) firstName = nameNode.text;
				}
			}
		}
		return firstName;  // Return first var name so caller can use it for object function extraction
	}

	function extractObjectKeys(objectNode) {
		var keys = {};
		for(var i = 0; i < objectNode.childCount; i++) {
			var child = objectNode.child(i);
			if(child.type == "pair") {
				var keyNode = child.childForFieldName("key");
				var valNode = child.childForFieldName("value");
				if(keyNode) {
					var keyName = keyNode.type == "string" ? keyNode.text.slice(1, -1) : keyNode.text;
					var isMethod = valNode && (valNode.type == "function_expression" || valNode.type == "arrow_function");
					keys[keyName] = {
						type: valNode ? valueType(valNode) : "unknown",
						value: "",
						keys: {},
						method: isMethod
					};
				}
			}
			else if(child.type == "method_definition" || child.type == "shorthand_property_identifier") {
				var keyName = child.type == "shorthand_property_identifier" ? child.text : (child.childForFieldName ? (child.childForFieldName("name") || {text:""}).text : "");
				if(keyName) keys[keyName] = {type: "unknown", value: "", keys: {}, method: child.type == "method_definition"};
			}
		}
		return keys;
	}

	function extractObjectFunctions(varName, varDeclNode, parentFunc, isGlobal) {
		// Find the object value in the variable declaration and extract any function properties
		for(var i = 0; i < varDeclNode.childCount; i++) {
			var decl = varDeclNode.child(i);
			if(decl.type != "variable_declarator") continue;
			var valNode = decl.childForFieldName("value");
			if(!valNode || valNode.type != "object") continue;
			for(var j = 0; j < valNode.childCount; j++) {
				var pair = valNode.child(j);
				if(pair.type != "pair") continue;
				var keyNode = pair.childForFieldName("key");
				var propValNode = pair.childForFieldName("value");
				if(!keyNode || !propValNode) continue;
				if(propValNode.type != "function_expression" && propValNode.type != "arrow_function") continue;
				var propKey = keyNode.type == "string" ? keyNode.text.slice(1, -1) : keyNode.text;
				var funcName = varName + "." + propKey;
				var paramsNode = propValNode.childForFieldName("parameters");
				var args = paramsNode ? paramsNode.text : (propValNode.type == "arrow_function" ? getArrowParams(propValNode) : "");
				var bodyNode = propValNode.childForFieldName("body");
				var isArrow = propValNode.type == "arrow_function";
				var func = makeFunc(funcName, args, bodyNode, propValNode, isArrow, false, isGlobal);
				if(parentFunc) parentFunc.subFunctions.push(func);
				else functions.push(func);
				if(func._bodyNode) walkChildren(func._bodyNode, func);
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

EDITOR.setTestPriority(2);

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
