(function() {
	/*
		
		Warn if there is an assigment inside an if statement (a common JS bug)
		
		if (foo = bar) ...
		
		Quotes and comments are looked up in file.parsed
		
		We do not have to check across several rows because having additional conditions with a=b will throw an error anyway!
		
		will Not throw error: if(a=b)
		will Not throw error: if(a=b && 1==1)
		but this will: if(1==1 && a=b) Invalid left-hand side in assignment
		
	*/
	
	EDITOR.on("start", main);
	
	function main() {
	EDITOR.preRenderFunctions.push(lonelyEq);
	}
	
	function lonelyEq(buffer, file, bufferStartRow) {
		// Prerenders must return the buffer!!
		
		// Only do this on .js files!
		if(file.fileExtension != "js" || !file.parsed || buffer.length == 0) return buffer;
		
		
		//console.time("lonelyeq");
		
		var insideIf = false;
		var insideIfP = false;
		var left = 0;
		var right = 0;
		var lastChar = "";
		var llChar = "";
		var char = "";
		
		var lonely = [];
		
		var comments = file.parsed.comments || [];
		var quotes = file.parsed.quotes || [];
		
		// Both are sorted by position, so we only move forward in them
		var nextComment = findFirstRangeEndingAtOrAfter(comments, buffer[0].startIndex);
		var nextQuote = findFirstRangeEndingAtOrAfter(quotes, buffer[0].startIndex);
		
		for (var row=0; row<buffer.length; row++) {
			for (var col=0; col<buffer[row].length; col++) {
				
				llChar = lastChar;
				lastChar = char;
				
				char = buffer[row].text.charAt(col);
				
				// Nothing to do unless we are in, or right after, an if
				if(!insideIf && !(lastChar == "f" && llChar == "i")) continue;
				
				if(file.caret.row == bufferStartRow + row) continue;
				
				var index = buffer[row].startIndex + col;
				while(nextComment < comments.length && comments[nextComment].end < index) nextComment++;
				if(nextComment < comments.length && comments[nextComment].start <= index) continue;
				while(nextQuote < quotes.length && quotes[nextQuote].end < index) nextQuote++;
				if(nextQuote < quotes.length && quotes[nextQuote].start <= index) continue;
				
				if(char == " " && lastChar == "f" && llChar == "i") {
					insideIf = true;
				}
				else if(char == "(" && lastChar == "f" && llChar == "i") {
					insideIf = true;
					insideIfP = true;
					left = 1;
				}
				else if(insideIf) {
					
					if(char=="(") {
						insideIfP = true;
						left++;
					}
					else if(char == ")") {
						if(insideIfP) right++;
						
						if(left == right) {
							insideIfP = false;
							insideIf = false;
							left=0;
							right=0;
						}
					}
					else if(char == "/" && startsRegExp(buffer[row].text, col)) {
						col = findEndOfRegExp(buffer[row].text, col); // A = inside a regexp is not an assignment
					}
					else if(char == "=" && isAssignment(lastChar, buffer[row].text.charAt(col+1))) {
						lonely.push([row, col]);
					}
				}
			}
			
			// End of row
			
			insideIf = false;
			left = 0;
			right = 0;
		}
		
		for (var i=0; i<lonely.length; i++) {
			buffer[ lonely[i][0] ].circle[ lonely[i][1] ] = true;
		}
		
		//console.timeEnd("lonelyeq");
		
		return buffer;
	}
	
	
	
	function findFirstRangeEndingAtOrAfter(ranges, index) {
		// Binary search, because there can be thousands of ranges above the view
		var low = 0;
		var high = ranges.length;
		while(low < high) {
			var middle = (low + high) >> 1;
			if(ranges[middle].end < index) low = middle + 1;
			else high = middle;
		}
		return low;
	}
	
	function isAssignment(charBefore, charAfter) {
		// Not part of == === != !== <= >= or =>
		return charBefore != "=" && charBefore != "!" && charBefore != "<" && charBefore != ">" && charAfter != "=" && charAfter != ">";
	}
	
	function startsRegExp(text, col) {
		// A slash is a division unless it comes after an operator or an opening bracket
		return /[(,=:!&|?\[{;]\s*$/.test(text.substring(0, col));
	}
	
	function findEndOfRegExp(text, startCol) {
		var insideCharacterClass = false;
		for (var col=startCol+1; col<text.length; col++) {
			var char = text.charAt(col);
			if(char == "\\") col++;
			else if(char == "[") insideCharacterClass = true;
			else if(char == "]") insideCharacterClass = false;
			else if(char == "/" && !insideCharacterClass) return col;
		}
		return startCol; // No closing slash, so it was not a regexp
	}
	
	// TEST-CODE-START
	
	EDITOR.addTest(function testLonelyEqIgnoresStringsCommentsAndRegexps(callback) {
		var linesWithoutWarning = [
			'callback(new Error("Could not figure out if it is a file or a directory: oldPath=" + oldPath));',
			'//console.warn("Checking if word=" + word + " matches function name=" + functionName);',
			'if(value == undefined) throw new Error("value=" + value);',
			'if(text.match(/src=/i)) {}',
			'if(!data.match(/^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/)) {}',
			'if (lines[t].search(/TTL=[0-9]+/i) > 0) {}',
			'if(a === b && c !== d && e <= f && list.some(x => x)) {}',
			'if(path.match(/[/]a=1\\/b=2/) && a / 2 == 1) {}'
		];
		var linesWithWarning = [
			'if(err.code="ENOENT") {}',
			'if(data.type="temperature") {}',
			'if(a / 2 > 1 && (b = c)) {}'
		];
		var lines = linesWithoutWarning.concat(linesWithWarning);
		
		// The last line is empty, because there are no warnings on the line where the caret is
		EDITOR.openFile("testLonelyEq.js", lines.join("\n") + "\n", function(err, file) {
			if(err) throw err;
			
			file.moveCaretToIndex(file.text.length);
			
			var rowsWithCircle = [];
			EDITOR.preRenderFunctions.push(collectCircles); // Last, to see the result of the others
			// Page through the file, as only a few rows might fit on the screen
			for(var startRow=0; startRow<file.rows.length; startRow+=Math.max(1, EDITOR.view.visibleRows)) {
				file.scrollTo(0, startRow);
				EDITOR.renderNeeded();
				EDITOR.render();
			}
			EDITOR.preRenderFunctions.splice(EDITOR.preRenderFunctions.indexOf(collectCircles), 1);
			
			UTIL.assert(rowsWithCircle.join(","), [linesWithoutWarning.length, linesWithoutWarning.length+1, linesWithoutWarning.length+2].join(","));
			
			EDITOR.closeFile(file);
			callback(true);
			
			function collectCircles(buffer, file, bufferStartRow) {
				for(var row=0; row<buffer.length; row++) {
					for(var col=0; col<buffer[row].length; col++) {
						if(buffer[row].circle[col]) {
							// The same row can be on more than one page
							if(rowsWithCircle.indexOf(bufferStartRow + row) == -1) rowsWithCircle.push(bufferStartRow + row);
							break;
						}
					}
				}
				return buffer;
			}
		});
	});
	
	EDITOR.addTest(function testLonelyEqNoWarningOnCaretRowWhenScrolled(callback) {
		var startRow = 1; // Both rows need to be visible also when the view only fits a few
		var caretRow = 2;
		var otherRow = startRow + caretRow; // Has the same position on the screen as caretRow has in the file
		
		var lines = [];
		for(var i=0; i<100; i++) lines.push("");
		lines[caretRow] = "if(a=1) {}";
		lines[otherRow] = "if(b=2) {}";
		
		EDITOR.openFile("testLonelyEqScrolled.js", lines.join("\n"), function(err, file) {
			if(err) throw err;
			
			file.moveCaret(undefined, caretRow, 0);
			file.scrollTo(0, startRow);
			
			var rowsWithCircle = [];
			EDITOR.preRenderFunctions.push(collectCircles);
			EDITOR.renderNeeded();
			EDITOR.render();
			EDITOR.preRenderFunctions.splice(EDITOR.preRenderFunctions.indexOf(collectCircles), 1);
			
			UTIL.assert(rowsWithCircle.join(","), otherRow.toString());
			
			EDITOR.closeFile(file);
			callback(true);
			
			function collectCircles(buffer, file, bufferStartRow) {
				for(var row=0; row<buffer.length; row++) {
					for(var col=0; col<buffer[row].length; col++) {
						if(buffer[row].circle[col]) {
							rowsWithCircle.push(bufferStartRow + row);
							break;
						}
					}
				}
				return buffer;
			}
		});
	});
	
	EDITOR.addTest(function testLonelyEqWorksWithoutColors(callback) {
		var lines = [
			'var a = "if(a=1)"; // if(b=2)',
			'/* if(c=3) */ if(d == "=") {}',
			'if(e="f") {}',
			''
		];
		
		EDITOR.openFile("testLonelyEqWithoutColors.js", lines.join("\n"), function(err, file) {
			if(err) throw err;
			
			file.moveCaretToIndex(file.text.length);
			
			var preRenderFunctions = EDITOR.preRenderFunctions.slice();
			var rowsWithCircle = [];
			EDITOR.preRenderFunctions = preRenderFunctions.filter(function isNotColors(fun) { return fun.name != "applyJScolors" });
			EDITOR.preRenderFunctions.push(collectCircles);
			EDITOR.renderNeeded();
			EDITOR.render();
			EDITOR.preRenderFunctions = preRenderFunctions;
			
			UTIL.assert(rowsWithCircle.join(","), "2");
			
			EDITOR.closeFile(file);
			callback(true);
			
			function collectCircles(buffer, file, bufferStartRow) {
				for(var row=0; row<buffer.length; row++) {
					for(var col=0; col<buffer[row].length; col++) {
						if(buffer[row].circle[col]) {
							rowsWithCircle.push(bufferStartRow + row); // The view is scrolled if it only fits a few rows
							break;
						}
					}
				}
				return buffer;
			}
		});
	});
	
	// TEST-CODE-END
	
})();
