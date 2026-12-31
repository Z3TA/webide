(function() {
	"use strict";

	/*

		Goal of this plugin:
		* Autocomplete CSS rules
		* Show invalid CSS rules
		* Show/goto rules that override current value

		* When typing 12pxrem convert 12px to rem! or when clicking tab on 12px convert it to rem !?
		* Mark lines not ending with semicolon!

	*/

	var isCssFile = false;
	
	EDITOR.plugin({
		desc: "CSS intellisense",
		load: function loadCssIntellisense() {

			EDITOR.on("fileShow", checkIfCss);
			var autocompleteOrder = 1; // We want the CSS autocompletion to firtst so we can cancel remaining auto-completions
			EDITOR.on("autoComplete", autoCompleteCssRules, autocompleteOrder);


		},
		unload: function unloadCssIntellisense() {

			EDITOR.removeEvent("fileShow", checkIfCss);
			
			EDITOR.removeEvent("autoComplete", autoCompleteCssRules);

		},

	});

	function checkIfCss(file) {

		// Also include .scss (Sass)
		if(file.fileExtension.toLowerCase().indexOf("css") != -1) {
			
			if(isCssFile) {
				//console.log("checkIfCss: isCssFile=" + isCssFile + " Event listeners already attached!? file.path=" + file.path);
				return;
			}

			isCssFile = true;

			EDITOR.addPreRender(checkCssRules);
			EDITOR.on("keyPressed", pxToRem);

			//console.log("css: checkIfCss: Found a CSS file! file.path=" + file.path);

		}
		else {
			
			isCssFile = false;

			EDITOR.removePreRender(checkCssRules);
			EDITOR.removeEvent("keyPressed", pxToRem);

			//console.log("css: checkIfCss: Not a CSS file! file.path=" + file.path);
		}
	}

	function pxToRem(file, character) {

		//console.log("css: pxToRem: character=" + character);

		if(character != "m") return true;
		if(file.caret.col == 0) return true;

		var leftChar = file.charAt(file.caret.row, file.caret.col-1);
		if(leftChar == "p") var goback = 2;
		else if(leftChar == "x") var goback = 3;
		else return true;

		var nrStr = "";
		var reNr = /\d|\.|\,/;
		for(var i=file.caret.col-goback, char=""; i>0; i--) {
			char = file.charAt(file.caret.row, i);
			if(char.match(reNr)) {
				nrStr = char + nrStr;
			}
			else break;
		}

		if(nrStr.length == 0) return true;

		var nr = parseFloat(nrStr);
		var rootElementTextSize = 16;
		var rem = Math.round( nr/rootElementTextSize * 1000 ) / 1000 ;

		//console.log("css: pxToRem: goback=" + goback + " nrStr=" + nrStr + " nr=" + nr + " rem=" + rem);

		// Remove p or px
		for(var i=0; i<goback-1; i++) {
			file.moveCaretLeft();
			file.deleteCharacter();
		}

		for(var i=0; i<nrStr.length; i++) {
			file.moveCaretLeft();
			file.deleteCharacter();
		}
		file.insertText(rem + "rem");

		return false;
	}


	/*
		Pre-render function to highlight misspelled rules

		I thought this was going to be simple, 
		but then there are comments and optional white spaces and semicolons... 
		Should probably make a proper CSS parser, rather then doing it in a pre-render
	*/

	function checkCssRules(buffer, file, bufferStartRow, maxColumns) {
		var row = 0;
		var col = 0;
		var reSpace = /\s/;
		var inComment = false;
		var char = "";
		var lastChar = "";
		var inOptions = false;
		var inSelector = true;
		var selector = "";
		var word = "";
		var inDoubleQuote = false;
		var inSingleQuote = false;

		//console.log("checkCssRules: file.path=" + file.path);

		//console.log("maxColumns=" + maxColumns);

		for(var row=0; row<buffer.length; row++) {
			//if(row == file.caret.row+bufferStartRow) continue;
			
			//console.log("============ row=" + row + " ===============");

			if(col == maxColumns) {
				// Assume proper line break when the line is cut off
				inSingleQuote = false;
				inDoubleQuote = false;
				inOptions = false;
				word = "";
				//console.log("col=" + col + " maxColumns=" + maxColumns);
			}

			for(var col=0; col<buffer[row].length; col++) {
				lastChar = char;
				char = buffer[row].text.charAt(col);

				// Ignore comments
				if( inComment && char == "/" && lastChar == "*" ) {
					inComment = false;
				}
				else if(char == "*" && lastChar == "/") {
					inComment = true;
					word = word.slice(0, -1);
				}
				else if(inComment) {
					continue;
				}

				else if(char == '"' && inDoubleQuote && lastChar != "\\") {
					inDoubleQuote = false;
				}
				else if(char == '"') {
					inDoubleQuote = true;
				}
				else if(inDoubleQuote) {
					continue;
				}

				else if(char == "'" && inSingleQuote && lastChar != "\\") {
					inSingleQuote = false;
				}
				else if(char == "'") {
					inSingleQuote = true;
				}
				else if(inSingleQuote) {
					continue;
				}

				else if(char == "{") {
					inSelector = false;
					//console.log("selector=" + word.trim());
					word = "";
				}
				else if(!inSelector && char == ":") {

					if(inOptions) {
						// Missing semicolon !?
						for(var r=row-1; r>0; r--) {
							if(buffer[r].length > 0) {
								if( buffer[r].text.charAt(buffer[r].length-1) == "}" || buffer[r].text.charAt(buffer[r].length-1) == "{" ) continue;

								if( r== file.caret.row ) break; // Don't show the red circle if the caret is on the line

								buffer[r].circle[ buffer[r].length-1 ] = true;
								break;
							}
						}
					}

					//console.log("word=" + word);

					if(cssRule.indexOf( word.trim() ) == -1) {
						for(var i=0; i<word.length && i < buffer[row].length; i++) {
							buffer[row].wave[i] = true;
						}
					}
					word = "";

					inOptions = true;
					// Make sure there is a ; semicolon before we see another : colon!

				}
				else if(inOptions && char == ";") {
					inOptions = false;
					//console.log("options=" + word.trim());
					word = "";
				}
				else if(!inOptions && char == "}") {
					inSelector = true;
				}
				else {
					word += char;
				}
				
				//console.log("col=" + col + " char=" + char + " inComment=" + inComment + " inSelector=" + inSelector + " inOptions=" + inOptions + " word=" + word);

			}
		}

		return buffer;
	}

	function autoCompleteCssRules(file, word, wordLength, gotOptions) {

		if(!isCssFile) return;

		// note: default word delimiter splits - which is legal in CSS
		// so we have to figure out the word ourselves!

		var char = "";
		var str = "";
		var reSpace = /\s/;
		for(var i=file.caret.index-1; i>0; i--) {
			char = file.text[i];
			//console.log("char=" + char);
			if(char == ":" || char == " ") return;
			if(char.match(reSpace)) break;
			str = char + str;
		}

		//console.log("str=" + str);

		if(str.length > 0) {

			var matches = [];

			for (var i=0; i<cssRule.length; i++) {
				if(cssRule[i].indexOf(str) == 0) {
					if(str.indexOf("-") != -1) {
						//console.log("str =" + str);
						//console.log("word=" + word);
						//console.log("rule=" + cssRule[i]);

						var sugg =  cssRule[i].slice( str.lastIndexOf("-") + 1 );
						//console.log("sugg=" + sugg);

						matches.push( sugg  );
					}
					else {
						matches.push( cssRule[i] );
					}
					
				}
			}

			if(matches.length == 0) return;

			if(matches.length == 1) matches[0] = matches[0] + ": ";

			return {exclusive: true, add: matches};

		}

		//console.log("autoCompleteCssRules: str=" + str + " word=" + word + " matches=" + JSON.stringify(matches));

	}

	var cssRule = [
		"align-content",
		"align-items",
		"align-self",
		"all",
		"animation",
		"animation-delay",
		"animation-direction",
		"animation-duration",
		"animation-fill-mode",
		"animation-iteration-count",
		"animation-name",
		"animation-play-state",
		"animation-timing-function",
		"backface-visibility",
		"background",
		"background-attachment",
		"background-blend-mode",
		"background-clip",
		"background-color",
		"background-image",
		"background-origin",
		"background-position",
		"background-repeat",
		"background-size",
		"border",
		"border-bottom",
		"border-bottom-color",
		"border-bottom-left-radius",
		"border-bottom-right-radius",
		"border-bottom-style",
		"border-bottom-width",
		"border-collapse",
		"border-color",
		"border-image",
		"border-image-outset",
		"border-image-repeat",
		"border-image-slice",
		"border-image-source",
		"border-image-width",
		"border-left",
		"border-left-color",
		"border-left-style",
		"border-left-width",
		"border-radius",
		"border-right",
		"border-right-color",
		"border-right-style",
		"border-right-width",
		"border-spacing",
		"border-style",
		"border-top",
		"border-top-color",
		"border-top-left-radius",
		"border-top-right-radius",
		"border-top-style",
		"border-top-width",
		"border-width",
		"bottom",
		"box-decoration-break",
		"box-shadow",
		"box-sizing",
		"break-after",
		"break-before",
		"break-inside",
		"caption-side",
		"caret-color",
		"@charset",
		"clear",
		"clip",
		"color",
		"column-count",
		"column-fill",
		"column-gap",
		"column-rule",
		"column-rule-color",
		"column-rule-style",
		"column-rule-width",
		"column-span",
		"column-width",
		"columns",
		"content",
		"counter-increment",
		"counter-reset",
		"cursor",
		"direction",
		"display",
		"empty-cells",
		"filter",
		"flex",
		"flex-basis",
		"flex-direction",
		"flex-flow",
		"flex-grow",
		"flex-shrink",
		"flex-wrap",
		"float",
		"font",
		"@font-face",
		"font-family",
		"font-feature-settings",
		"@font-feature-values",
		"font-kerning",
		"font-language-override",
		"font-size",
		"font-size-adjust",
		"font-stretch",
		"font-style",
		"font-synthesis",
		"font-variant",
		"font-variant-alternates",
		"font-variant-caps",
		"font-variant-east-asian",
		"font-variant-ligatures",
		"font-variant-numeric",
		"font-variant-position",
		"font-weight",
		"gap", // Valid in display: flex
		"grid",
		"grid-area",
		"grid-auto-columns",
		"grid-auto-flow",
		"grid-auto-rows",
		"grid-column",
		"grid-column-end",
		"grid-column-gap",
		"grid-column-start",
		"grid-gap",
		"grid-row",
		"grid-row-end",
		"grid-row-gap",
		"grid-row-start",
		"grid-template",
		"grid-template-areas",
		"grid-template-columns",
		"grid-template-rows",
		"hanging-punctuation",
		"height",
		"hyphens",
		"image-rendering",
		"@import",
		"isolation",
		"justify-content",
		"@keyframes",
		"left",
		"letter-spacing",
		"line-break",
		"line-height",
		"list-style",
		"list-style-image",
		"list-style-position",
		"list-style-type",
		"margin",
		"margin-bottom",
		"margin-left",
		"margin-right",
		"margin-top",
		"mask",
		"mask-type",
		"max-height",
		"max-width",
		"@media",
		"min-height",
		"min-width",
		"mix-blend-mode",
		"object-fit",
		"object-position",
		"opacity",
		"order",
		"orphans",
		"outline",
		"outline-color",
		"outline-offset",
		"outline-style",
		"outline-width",
		"overflow",
		"Specifies",
		"overflow-wrap",
		"overflow-x",
		"overflow-y",
		"padding",
		"padding-bottom",
		"padding-left",
		"padding-right",
		"padding-top",
		"page-break-after",
		"page-break-before",
		"page-break-inside",
		"perspective",
		"perspective-origin",
		"pointer-events",
		"position",
		"quotes",
		"resize",
		"right",
		"scroll-behavior",
		"src", // valid for fonts
		"tab-size",
		"table-layout",
		"text-align",
		"text-align-last",
		"text-combine-upright",
		"text-decoration",
		"text-decoration-color",
		"text-decoration-line",
		"text-decoration-style",
		"text-indent",
		"text-justify",
		"text-orientation",
		"text-overflow",
		"text-shadow",
		"text-transform",
		"text-underline-position",
		"top",
		"transform",
		"transform-origin",
		"transform-style",
		"transition",
		"transition-delay",
		"transition-duration",
		"transition-property",
		"transition-timing-function",
		"unicode-bidi",
		"user-select",
		"vertical-align",
		"visibility",
		"white-space",
		"widows",
		"width",
		"word-break",
		"word-spacing",
		"word-wrap",
		"writing-mode",
		"z-index"
	];

	// TEST-CODE-START

	function renderRows(file, maxColumns) {
		var buffer = [];
		for(var row=0; row<file.rows.length; row++) buffer.push(file.renderRow(row, maxColumns));
		return buffer;
	}

	EDITOR.addTest(false, function testCssParser(callback) {
		EDITOR.openFile("testCssRuleWithComment.css", 'body {\n/* comment */\nborder: 1px solid red;\nlatcholajban: 3rem;\nbackground-image: url("data:image/svg+xml;base64,...");\n}\n', function (err, file) {
			if(err) throw err;

			var maxColumns = 100;
			var startRow = 0;
			var buffer = checkCssRules(renderRows(file, maxColumns), file, startRow, maxColumns);

			if(buffer[2].wave[0] === true) throw new Error("Expected line 3 to be valid CSS!\n" + JSON.stringify(buffer, null, 2));
			if(buffer[3].wave[0] !== true) throw new Error("Expected line 4 to NOT be valid CSS!\n" + JSON.stringify(buffer, null, 2));
			if(buffer[4].wave[0] === true) throw new Error("Expected line 5 to be valid CSS!\n" + JSON.stringify(buffer, null, 2));

			EDITOR.closeFile(file);
			callback(true);

		});
	});

	EDITOR.addTest(false, function testCssParser2(callback) {
		EDITOR.openFile("testCssParser2.css", 'body {\nfont-family: Arial,"Helvetica Neue",Helvetica,sans-serif;\ntjoflöjt: 1em;\n}\n', function (err, file) {
			if(err) throw err;

			var maxColumns = 100;
			var startRow = 0;
			var buffer = checkCssRules(renderRows(file, maxColumns), file, startRow, maxColumns);

			if(buffer[2].wave[0] !== true) throw new Error("Expected line 3 to have invalid CSS!\n" + JSON.stringify(buffer, null, 2));

			EDITOR.closeFile(file);
			callback(true);
		});
	});

	EDITOR.addTest(function testConvertPxToRem1(callback) {
		EDITOR.openFile("testConvertPxToRem1.css", 'div {\nwidth: 100;\n}\n', function (err, file) {
			if(err) throw err;

			file.moveCaretToIndex(16);

			EDITOR.mock("keypress", {charCode: 112}) // p
			EDITOR.mock("keypress", {charCode: 109}) // m

			var word = file.wordAtCaret(file.caret, " ;");

			if(word.word != "6.25rem") throw new Error("pm did not convert px to rem! word=" + JSON.stringify(word));

			EDITOR.closeFile(file);
			callback(true);
		});
	});

	EDITOR.addTest(function testConvertPxToRem2(callback) {
		EDITOR.openFile("testConvertPxToRem2.css", 'div {\nwidth: 100px;\n}\n', function (err, file) {
			if(err) throw err;

			file.moveCaretToIndex(18);

			EDITOR.mock("keypress", {charCode: 109}) // m

			var word = file.wordAtCaret(file.caret, " ;");

			if(word.word != "6.25rem") throw new Error("pxm did not convert px to rem! word=" + JSON.stringify(word));

			EDITOR.closeFile(file);
			callback(true);
		});
	});

	// TEST-CODE-END




})();