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
	var parserControl = {
		canParse: function treeSitter2CanParse(file) {
			if(shouldParse(file)) return {fullAutoIndentation: true};
			return false;
		},
		fileExtensions: ["js", "mjs", "jsx", "ts", "tsx", "htm", "html", "", "jsp", "php"]
	};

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
	EDITOR.addParser(parserControl);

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
	EDITOR.removeParser(parserControl);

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

function onFileOpen(file, options) {
	if(!shouldParse(file)) return;

	if(isHtmlFile(file)) {
		parseHtmlFile(file, options);
		return;
	}

	if(!treeSitterReady) {
		pendingFiles.push(file);
		return;
	}

	parseFile(file, options);
}

function onFileChange(file, type, characters, caretIndex, row, col) {
	if(!shouldParse(file)) return;

	if(isHtmlFile(file)) {
		parseHtmlFile(file);
		return;
	}

	if(!treeSitterReady) return;

	// Apply incremental edit hint to the existing tree so tree-sitter can reuse nodes
	var oldTree = trees[file.path];
	if(oldTree) {
		var editInfo = computeTreeEditInfo(type, characters, caretIndex, row, col);
		if(editInfo) {
			oldTree.edit(editInfo);
		} else {
			// Full reparse needed (e.g. reload) — discard old tree so parseFile won't reuse it
			oldTree.delete();
			delete trees[file.path];
		}
	}

	parseFile(file);
}

function computeTreeEditInfo(type, characters, caretIndex, row, col) {
	if(type == "insert" || type == "linebreak") {
		return {
			startIndex: caretIndex,
			oldEndIndex: caretIndex,
			newEndIndex: caretIndex + characters.length,
			startPosition: {row: row, column: col},
			oldEndPosition: {row: row, column: col},
			newEndPosition: treePositionAfter(row, col, characters)
		};
	}
	if(type == "delete" || type == "deleteTextRange" || type == "removeRow") {
		return {
			startIndex: caretIndex,
			oldEndIndex: caretIndex + characters.length,
			newEndIndex: caretIndex,
			startPosition: {row: row, column: col},
			oldEndPosition: treePositionAfter(row, col, characters),
			newEndPosition: {row: row, column: col}
		};
	}
	// For "reload", "text", etc.: no incremental hint, full reparse
	return null;
}

function treePositionAfter(startRow, startCol, text) {
	var r = startRow, c = startCol;
	for(var i = 0; i < text.length; i++) {
		if(text[i] == '\n') { r++; c = 0; }
		else c++;
	}
	return {row: r, column: c};
}

function parseHtmlFile(file, options) {
	var text = file.text;
	var xmlTags = [];
	var quotes = [];
	var comments = [];
	var i = 0;
	var n = text.length;
	// Tags that DO affect indentation depth (from editor settings)
	var indentTags = {};
	var indentAfterTagsList = EDITOR.settings.indentAfterTags || [];
	for(var ti = 0; ti < indentAfterTagsList.length; ti++) indentTags[indentAfterTagsList[ti]] = 1;
	var voidTags = {area:1, base:1, br:1, col:1, embed:1, hr:1, img:1, input:1, link:1, meta:1, param:1, source:1, track:1, wbr:1};
	// Per-line indentation: computed during a second pass below
	var lineDepths = [];
	var depth = 0;
	var inScript = false;
	var scriptEndTag = '</script>';
	var row = 0;
	var lineStart = 0;
	var pendingOpenDepth = 0; // depth to apply on start of next line

	function finishLine(endPos) {
		lineDepths[row] = depth;
		row++;
		lineStart = endPos + 1;
	}

	while(i < n) {
		// Newlines → track rows for indentation
		if(text[i] == '\n') {
			finishLine(i);
			i++;
			continue;
		}

		// Inside <script> block: skip until </script>
		if(inScript) {
			if(text[i] == '<' && text.slice(i, i + scriptEndTag.length).toLowerCase() == scriptEndTag) {
				inScript = false;
				if(indentTags["script"] && depth > 0) depth--;
				i += scriptEndTag.length;
				continue;
			}
			i++;
			continue;
		}

		// HTML comment
		if(text[i] == '<' && text.slice(i, i+4) == '<!--') {
			var end = text.indexOf('-->', i+4);
			if(end == -1) end = n - 3;
			comments.push({start: i, end: end + 3});
			i = end + 3;
			continue;
		}

		// HTML tag
		if(text[i] == '<') {
			var j = i + 1;
			var isClosing = j < n && text[j] == '/';
			if(isClosing) j++;
			if(j < n && /[a-zA-Z!]/.test(text[j])) {
				var nameStart = j;
				if(j < n && text[j] == '!') j++; // Allow ! at start of tag name (for <!DOCTYPE>)
				while(j < n && /[a-zA-Z0-9_\-:]/.test(text[j])) j++;
				var tagName = text.slice(nameStart, j);
				if(tagName == "!DOCTYPE" || tagName == "!--") { i++; continue; }
				var lname = tagName.toLowerCase();
				// Skip attributes (handle quotes inside)
				while(j < n && text[j] != '>') {
					if(text[j] == '"') { j++; while(j < n && text[j] != '"') j++; if(j < n) j++; }
					else if(text[j] == "'") { j++; while(j < n && text[j] != "'") j++; if(j < n) j++; }
					else j++;
				}
				if(j < n && text[j] == '>') {
					var isSelfClosing = j > 0 && text[j-1] == '/';
					xmlTags.push({
						start: i, end: j,
						wordLength: (isClosing ? 2 : 1) + tagName.length,
						selfEnding: isSelfClosing
					});
					// Update indentation depth
					if(indentTags[lname] && !voidTags[lname] && !isSelfClosing) {
						if(isClosing) {
							// Closing: find first non-ws char on current line
							var lineContent = text.slice(lineStart, i).trimLeft ? text.slice(lineStart, i).replace(/^\s+/, '') : text.slice(lineStart, i);
							if(lineContent.length == 0 || lineContent[0] == '<') {
								// Tag is at start of line → decrease before this line
								if(depth > 0) depth--;
								if(lineDepths[row] === undefined) lineDepths[row] = depth;
								else if(depth < lineDepths[row]) lineDepths[row] = depth;
							} else {
								if(depth > 0) depth--;
							}
						} else {
							depth++;
						}
					}
					if(lname == 'script') inScript = true;
					i = j + 1;
					continue;
				}
			}
		}
		i++;
	}
	// Last line
	if(lineDepths[row] === undefined) lineDepths[row] = depth;

	var parseData = {
		language: "HTML",
		functions: [],
		quotes: quotes,
		comments: comments,
		globalVariables: {},
		codeBlockLeft: 0,
		codeBlockRight: 0,
		blockMatch: true,
		xmlTags: xmlTags
	};

	file.haveParsed(parseData);

	if(!options || !options.noIndentation) {
		updateGridIndentation(file, lineDepths);
	}
}

function parseFile(file, options) {
	if(!treeSitterReady || !jsLanguage) return;

	var parser = new Parser();
	parser.setLanguage(jsLanguage);

	// Pass the old tree (possibly pre-edited via tree.edit()) for incremental parsing.
	// tree-sitter will reuse unchanged nodes, making repeated edits much faster.
	var oldTree = trees[file.path] || null;
	var tree = parser.parse(file.text, oldTree);
	if(oldTree) oldTree.delete();

	trees[file.path] = tree;
	parser.delete();

	var parseData = extractParseData(file, tree);

	file.haveParsed(parseData);

	if(!options || !options.noIndentation) {
		var indents = computeJsIndentation(file.text, parseData);
		updateGridIndentation(file, indents);
	}
}

function updateGridIndentation(file, indents) {
	if(!file.grid) return;
	for(var ri = 0; ri < indents.length; ri++) {
		if(file.grid[ri]) file.grid[ri].indentation = indents[ri];
	}
}

function computeJsIndentation(text, parseData) {
	var n = text.length;
	var indentations = [];

	// Build skip array: positions inside strings or comments should not count braces
	var skip = new Uint8Array(n);
	var q, c;
	for(var qi = 0; qi < parseData.quotes.length; qi++) {
		q = parseData.quotes[qi];
		for(var si = q.start; si <= q.end; si++) if(si < n) skip[si] = 1;
	}
	for(var ci = 0; ci < parseData.comments.length; ci++) {
		c = parseData.comments[ci];
		for(var si = c.start; si <= c.end; si++) if(si < n) skip[si] = 1;
	}

	var depth = 0;
	var row = 0;
	var firstNonWsOnLine = -1;  // absolute index of first non-ws on current line

	var i = 0;
	while(i <= n) {
		var ch = i < n ? text[i] : '\n';

		if(ch == '\n') {
			if(firstNonWsOnLine == -1) {
				// Empty line: record depth before any braces on this line
				indentations[row] = depth < 0 ? 0 : depth;
				if(parseData.singleStatementLines && parseData.singleStatementLines[row]) indentations[row]++;
			}
			row++;
			firstNonWsOnLine = -1;
			i++;
			continue;
		}

		// Track first non-whitespace character on this line
		if(firstNonWsOnLine == -1 && ch != ' ' && ch != '\t') {
			firstNonWsOnLine = i;
			// Leading } decreases depth before we record this line's indentation
			if(ch == '}' && !skip[i]) {
				depth--;
				if(depth < 0) depth = 0;
			}
			// Record indentation at first non-ws char (before { on same line increases it)
			indentations[row] = depth < 0 ? 0 : depth;
			if(parseData.singleStatementLines && parseData.singleStatementLines[row]) indentations[row]++;
			// If first char is {, increase depth and move on
			if(ch == '{' && !skip[i]) depth++;
			i++;
			continue;
		}

		if(!skip[i]) {
			if(ch == '{') depth++;
			else if(ch == '}') {
				depth--;
				if(depth < 0) depth = 0;
			}
		}
		i++;
	}

	return indentations;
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

	// Separate pass to collect all strings and comments regardless of AST position
	// (walkNode skips children of variable_declaration nodes to avoid double-processing)
	collectStringsAndComments(tree.rootNode, quotes, comments);

	// Scan for HTML tags inside string literals
	var text = file.text;
	for(var qi = 0; qi < quotes.length; qi++) {
		var q = quotes[qi];
		var scanStart = q.start + 1;
		var scanEnd = q.end; // exclusive (q.end is the closing quote, skip it)
		var i = scanStart;
		while(i < scanEnd) {
			if(text[i] == '<') {
				var j = i + 1;
				var isClosing = j < scanEnd && text[j] == '/';
				if(isClosing) j++;
				var nameStart = j;
				while(j < scanEnd && /[a-zA-Z0-9_\-:]/.test(text[j])) j++;
				if(j > nameStart) {
					var wordLength = j - i;
					// Skip attributes to find closing >
					while(j < scanEnd && text[j] != '>') {
						if(text[j] == '"') { j++; while(j < scanEnd && text[j] != '"') j++; if(j < scanEnd) j++; }
						else if(text[j] == "'") { j++; while(j < scanEnd && text[j] != "'") j++; if(j < scanEnd) j++; }
						else j++;
					}
					if(j < scanEnd && text[j] == '>') {
						var isSelfClosing = j > i && text[j-1] == '/';
						xmlTags.push({start: i, end: j, wordLength: wordLength, selfEnding: isSelfClosing});
						i = j + 1;
						continue;
					}
				}
			}
			i++;
		}
	}
	xmlTags.sort(function(a, b) { return a.start - b.start; });

	// Collect rows that need +1 indentation due to single-statement control flow
	// (e.g. `if(x)\n  statement;` without braces)
	var singleStatementLines = {};
	collectSingleStatementLines(tree.rootNode, singleStatementLines);

	return {
		language: "JavaScript",
		functions: functions,
		quotes: quotes,
		comments: comments,
		globalVariables: globalVariables,
		codeBlockLeft: codeBlockLeft,
		codeBlockRight: codeBlockRight,
		blockMatch: (codeBlockLeft - codeBlockRight) == 0,
		xmlTags: xmlTags,
		singleStatementLines: singleStatementLines
	};

	function walkNode(node, parentFunc) {

		// Count braces
		if(node.type == "{") codeBlockLeft++;
		else if(node.type == "}") codeBlockRight++;

		// Function declarations (statements)
		if(node.type == "function_declaration") {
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
			if(parentFunc && !parentFunc.arrowFunction) {
				parentFunc.subFunctions.push(func);
			}
			else {
				// Flatten: arrow functions inside arrow functions go to top-level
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
				// Walk the function body. Use walkNode so that expression-body arrow functions
				// (e.g. xxx => yyy => 42) are recognized as nested functions.
				if(extracted._bodyNode) walkNode(extracted._bodyNode, extracted);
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
		if(node.type == "call_expression") {
			var fnNode = node.childForFieldName ? node.childForFieldName("function") : null;
			if(fnNode) {
				var fnText = fnNode.text;
				if(fnText.indexOf("createElement") != -1 || fnText.indexOf("getElementById") != -1) return "Element";
			}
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

	function collectSingleStatementLines(node, lines) {
		if(node.type == "if_statement") {
			var consequence = node.childForFieldName("consequence");
			if(consequence && consequence.type != "statement_block") {
				if(consequence.startPosition.row > node.startPosition.row) {
					lines[consequence.startPosition.row] = 1;
				}
			}
			var alternative = node.childForFieldName("alternative");
			if(alternative) {
				// else_clause: find the body (skip the "else" keyword child)
				for(var ai = 0; ai < alternative.childCount; ai++) {
					var altBody = alternative.child(ai);
					if(altBody.type == "else") continue;
					// "else if" is an if_statement — recurse, don't mark
					if(altBody.type == "if_statement") break;
					if(altBody.type != "statement_block") {
						if(altBody.startPosition.row > alternative.startPosition.row) {
							lines[altBody.startPosition.row] = 1;
						}
					}
					break;
				}
			}
		}
		else if(node.type == "for_statement" || node.type == "while_statement" || node.type == "do_statement") {
			var body = node.childForFieldName("body");
			if(body && body.type != "statement_block") {
				if(body.startPosition.row > node.startPosition.row) {
					lines[body.startPosition.row] = 1;
				}
			}
		}
		for(var ci = 0; ci < node.childCount; ci++) {
			collectSingleStatementLines(node.child(ci), lines);
		}
	}

	function collectStringsAndComments(node, outQuotes, outComments) {
		if(node.type == "comment") {
			outComments.push({start: node.startIndex, end: node.endIndex - 1});
		} else if(node.type == "string" || node.type == "template_string") {
			outQuotes.push({start: node.startIndex, end: node.endIndex - 1});
			// Don't recurse into strings
		} else {
			for(var i = 0; i < node.childCount; i++) {
				collectStringsAndComments(node.child(i), outQuotes, outComments);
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
