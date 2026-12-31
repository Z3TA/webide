/*
	The Global File interface. 
	Feel free to add additional methods to this object here! Don't extend it elsewhere!
	
	Can not be hotloaded
	
*/

"use strict";


var BrowserFile = window.File; // Native file object. todo: Rename our File variable to something else, or maybe incorporate the browsers File methods !?

var File; // File object is global

(function() { // Encapsulate so that we do not bleed out to global scope
	
	function funMap(f){return f.fun}
	
	// Note: No var infront. Expose File object to global scope!
	File = function File(text, path, fileIndex, bigFile, stateProps, callback) { 
		var file = this;
		
		if(typeof stateProps == "function") {
			callback = stateProps;
			stateProps = undefined;
		}

		if(!UTIL.isString(text)) throw new Error("text is not a string! text=" + text);
		
		if(!UTIL.isString(path)) throw new Error("path is not a string! path=" + path);
		
		file.hash = ""; // For storing the file hash for convenient access. Only the last saved state! To prevent overwriting changed files
		
		file.changed = false; // If the file has changed from last save
		file.isSaved = false; // file.isSaved is the opposit of file.changed, but can only be true if the file is also saved as!
		file.savedAs = false;
		file.lastChange = new Date();
		
		file.noChangeEvents = false; // Do not call file change event listeners if set to true
		
		file.isCallingChangeEventListeners = undefined; // Prevent fileChange event listeners from changing the file. Will point to the offending function
		
		file.noCollaboration = false; // Disable collaboration on this file if set to true

		file.disallowScrollingBeyondEof = false;

		file.text = text;
		file.path = path;
		file.isBig = bigFile ? true : false;
		file.index = fileIndex;
		file.order = fileIndex; // For ordering files, in for example a tab list
		file.name = UTIL.getFilenameFromPath(path);
		
		/*
			Check if a file has been parsed:
			file.parsed == null

			Forbid parsers from parsing a file:
			file.disableParsing = true

			Check if the file has been auto-indentated:
			file.fullAutoIndentation

		*/

		file.fileExtension = UTIL.getFileExtension(file.path); // Without the dot
		file.disableParsing = (stateProps && stateProps.disableParsing != undefined) ? stateProps.disableParsing : false;
		
		if(!stateProps || stateProps.disableParsing == undefined) {
			var fullAutoIndentation = file.checkFullAutoIndentationSupport();
		}
		else {
			var fullAutoIndentation = stateProps.fullAutoIndentation;
		}

		//console.warn("Set file.fullAutoIndentation=" + fullAutoIndentation);
		file.fullAutoIndentation = fullAutoIndentation;

		if( QUERY_STRING["plainTextOnly"] ) {
			// Use plain text mode in order to feel the pain
			file.fullAutoIndentation = false;
			file.disableParsing = true;
		}
		
		file.lineBreak = UTIL.determineLineBreakCharacters(text);
		
		
		//console.log("file.lineBreak=" + file.lineBreak.replace(/\r/g, "CR").replace(/\n/g, "LF"));
		file.text = UTIL.fixInconsistentLineBreaks(text, file.lineBreak); // Many functions count on the linebreak character being consistent
		file.indentation = UTIL.determineIndentationConvention(text, file.lineBreak);
		file.partStartRow = 0;
		file.tail = false; // We are on the last part of the stream if true
		file.head = false, // We are on the first part of the stream if true
		
		file.isStreaming = false; // If the file is currently pulling data from the file read stream
		file.render = true; // Can (temporary) disable rendering for this file by setting it to false
		
		file.startRow = 0;    // Scrolling up/down
		file.startColumn = 0; // Scrolling left/right
		
		// TEST-CODE-START
		// Trying to figure out annying bug for when you scroll and you scroll several pages away (when using the mouse scroll wheel)
		var _startRow = 0;
		if(Object.defineProperty && EDITOR.settings.devMode) {
			Object.defineProperty(file, 'startRow', {
				get: function() { return _startRow; },
				set: function(newValue) {
					var diff = Math.abs(_startRow - newValue);
					_startRow = newValue;
					if(diff > 10) {
						//var stack = UTIL.getStack("startRow");
						console.warn("Scrolled many bug ?");
					}
				},
				enumerable: true
			});
		}
		// TEST-CODE-END

		file.selected = []; // Selected ranges {start, end}
		file.highlighted = []; // Highlighted ranges {start, end}
		
		
		
		this.loadFilePartDialog = undefined; // To prevent many dialogs from loadFilePart
		
		if(file.fullAutoIndentation) {
			// Don't let the file start or end with a tab
			while(file.text.charAt(0) == "\t") file.text = file.text.slice(1);
			while(file.text.charAt(file.text.length-1) == "\t") file.text = file.text.slice(0, file.text.length-1);
		}
		
		file.styles = {};
		file.createRows();

		var checkRowsError = null;
		try {
			file.checkRows(); // Sanity check
		}
		catch(err) {
			checkRowsError = err;
		}

		file.totalRows = file.rows.length-1; // Only big files use this!
		if(file.isBig) file.totalRows = -1; // Leaving it to loadFilePart() to find totalRows

		file.caret = file.createCaret(0,0,0); // Create the caret, even if it's a stream

		if(file.isBig) {
			file.disableParsing = true; // Do not parse big files
			file.fullAutoIndentation = false; // Again, don't try to parse it
			file.loadFilePart(file.partStartRow, function filePartLoaded() {
				
				if(callback) callback(checkRowsError);
				
			});
			
		}
		else {
			
			// Q: Why is there a setTimeout here ?
			// A: Callback needs to be called *after* new File constructor has returned!
			// (otherwise the variable that new File will be assigned to will still be undefined when the callback functions runs) 
			if(callback) setTimeout(function newFileConstructorFinished() {
				callback(checkRowsError);
			}, 0);
			
		}
		
		//console.log("new file Reloading file.path=" + file.path + " file.fullAutoIndentation=" + file.fullAutoIndentation + " file.fileExtension=" + file.fileExtension);
		
	}
	
	File.prototype.checkFullAutoIndentationSupport = function() {
		var file = this;

		//console.log("File: file.disableParsing=" + file.disableParsing);

		var fullAutoIndentation = false;

		if(!file.disableParsing) {
			
			for(var i=0, canParseResult; i<EDITOR.parsers.length; i++) {
				canParseResult = EDITOR.parsers[i].canParse(file);
				//console.log("File: Parser " + i + " () canParseResult=", canParseResult);
				if(canParseResult && canParseResult.fullAutoIndentation) {
					fullAutoIndentation = true;
					break;
				}
			}
		}

		return fullAutoIndentation;
	}


	File.prototype.createRows = function() {
		/*
			file.text is the only copy of the file content. file.rows is an index of the lines:
			startIndex: index of the first visible character on the row (after the hidden indentation)
			indentationLength: number of white space characters hidden before startIndex (only with fullAutoIndentation)
			indentation: indentation level, set by parsers
			owned: whether the indentation on the row can be changed automatically
		*/
		var file = this;
		var text = file.text;
		var lbChar = file.lineBreak.charAt(file.lineBreak.length-1);
		var rows = [];
		var lineStart = 0;

		while(true) {
			var hidden = countIndentation(file, text, lineStart);
			rows.push({startIndex: lineStart + hidden, indentationLength: hidden, indentation: 0, owned: false});
			var lb = text.indexOf(lbChar, lineStart);
			if(lb == -1) break;
			lineStart = lb + 1;
		}

		file.rows = rows;
		file.parsed = null; // Reset the parsed data to force another parse
	}

	File.prototype.rowStart = function(row) {
		// Index of the first visible character on the row
		return this.rows[row].startIndex;
	}

	File.prototype.rowEnd = function(row) {
		// Index of the line break after the row (or text.length on the last row)
		var file = this;
		var next = file.rows[row+1];
		return next ? next.startIndex - next.indentationLength - file.lineBreak.length : file.text.length;
	}

	File.prototype.rowLength = function(row) {
		// Number of visible characters on the row (not including the hidden indentation)
		return this.rowEnd(row) - this.rows[row].startIndex;
	}

	File.prototype.charAt = function(row, col) {
		// Returns "" if there is no character on row,col
		var file = this;
		if(col < 0 || col >= file.rowLength(row)) return "";
		return file.text.charAt(file.rows[row].startIndex + col);
	}

	File.prototype.indentationCharactersOnRow = function(row) {
		var file = this;
		var r = file.rows[row];
		return file.text.substring(r.startIndex - r.indentationLength, r.startIndex);
	}

	File.prototype.whiteSpaceOnRow = function(row) {
		var file = this;

		if(row == undefined) row = file.caret.row;
		assertRow(file, row);

		var r = file.rows[row];
		var end = file.rowEnd(row);
		var i = r.startIndex;
		while(i < end && (file.text.charAt(i) == " " || file.text.charAt(i) == "\t")) i++;

		return file.text.substring(r.startIndex - r.indentationLength, i);
	}

	File.prototype.rowText = function(row, includeIndentationCharacters) {
		// Returns the characters on that row
		var file = this;

		if(row == undefined) row = file.caret.row;
		if(includeIndentationCharacters == undefined) includeIndentationCharacters = true;
		assertRow(file, row);

		var r = file.rows[row];
		var start = includeIndentationCharacters ? r.startIndex - r.indentationLength : r.startIndex;

		return file.text.substring(start, file.rowEnd(row));
	}

	/*
		File.rowLength = function rowLength(row) {
		var file = this;
		if(row == undefined) row = file.caret.row;
		return file.rowLength(row);
		}
	*/
	
	File.prototype.copyCaret = function copyCaret(caret) {
		var file = this;
		
		if(caret == undefined) caret = file.caret;
		
		return file.mutateCaret({}, caret);
	}

	File.prototype.currentLine = function currentLine(caret) {
		var file = this;

		if(caret == undefined) caret = file.caret;

		return caret.row + file.partStartRow + 1;
	}
	
	File.prototype.mutateCaret = function(oldCaret, newCaret) {
		var file = this;
		
		/*
			Takes all properties from newCaret and gives it to oldCaret
			Can be used to mutate, clone, or copy the caret object
			
			Consider using File.fixCaret() !
		*/
		
		if(typeof oldCaret != "object") {
			throw new Error("Caret (first argument) need to be an object! (but not necessarily a caret)");
		}
		
		//console.log("File:mutateCaret");
		
		file.checkCaret(newCaret);
		
		oldCaret.index = newCaret.index;
		oldCaret.col = parseInt(newCaret.col);
		oldCaret.row = parseInt(newCaret.row);
		oldCaret.eol = newCaret.eol;
		oldCaret.eof = newCaret.eof;
		
		if(oldCaret == file.caret) EDITOR.fireEvent("moveCaret", [file, file.caret]);
		
		return oldCaret;
	}
	
	
	File.prototype.moveCaret = function(index, row, col, caret) {
		var file = this;
		
		//console.log("File:moveCaret");
		
		if(caret == undefined) caret = file.caret;
		
		if(caret.index == index && caret.row == row && caret.col == col) {
			//console.warn("Caret already at " + JSON.stringify(file.caret));
			return caret;
		}
		
		if(index != undefined && row == undefined && col == undefined) return file.moveCaretToIndex(index, caret);
		else {

			if(index != undefined) caret.index = index;
			if(row != undefined) caret.row = parseInt(row);
			if(col != undefined) caret.col = parseInt(col);
		
			file.fixCaret(caret);

			if(caret == file.caret) {
				EDITOR.fireEvent("moveCaret", [file, file.caret]);
				if(EDITOR.currentFile == file) EDITOR.renderNeeded();
			}
			return caret;
		}

	}
	
	

	File.prototype.createCaret = function(index, row, col) {
		var file = this;

		// Returns a valid caret position

		if(row != undefined) row = parseInt(row);
		if(col != undefined) col = parseInt(col);

		var rows = file.rows;
		var caret = {index: index, row: row, col: col, eol: false, eof: false};

		if(index != undefined) {
			if(isNaN(index)) throw new Error("Index is not a number!");
			return file.moveCaretToIndex(index, caret);
		}

		if(row != undefined && isNaN(row)) throw new Error("row=" + row + " is not a number!");
		if(col != undefined && isNaN(col)) throw new Error("col=" + col + " is not a number!");
		if(row < 0 || row >= rows.length) throw new Error("File:createCaret: row=" + row + " outside file.rows.length=" + rows.length + " file.isBig=" + file.isBig);
		if(col < 0) throw new Error("col=" + col + " < 0");

		if(row == undefined) {
			// First row with at least col characters (at least one character)
			var wanted = col || 1;
			row = 0;
			while(row < rows.length && file.rowLength(row) < wanted) row++;

			if(row == rows.length) {
				// Didn't find any such row. Place caret at EOF
				row = rows.length-1;
				col = file.rowLength(row);
				caret.index = file.text.length;
				caret.row = row;
				caret.col = col;
				caret.eol = true;
				caret.eof = true;
				return caret;
			}
		}
		if(col == undefined) col = 0;

		var length = file.rowLength(row);
		if(col > length) throw new Error("col=" + col + " > length=" + length + " of row=" + row);

		caret.row = row;
		caret.col = col;
		caret.index = rows[row].startIndex + col;
		caret.eol = (col == length);
		caret.eof = (caret.eol && row == rows.length-1);

		file.checkCaret(caret);

		return caret;
	}


	File.prototype.checkRows = function() {
		// Sanity check: file.rows must be an accurate index of file.text

		if(EDITOR.settings.devMode == false) return;

		// TEST-CODE-START

		var file = this;
		var rows = file.rows;
		var text = file.text;
		var lbChar = file.lineBreak.charAt(file.lineBreak.length-1);

		if(file.fullAutoIndentation) {
			// Files ending up with a tab at the start or end is so common that we can't throw an error.
			if(text.charAt(0) == "\t") {
				console.warn("File sanity check error: File starts with a tab: " + file.path);
				if(!EDITOR.runningTests) alertBox("File starts with a tab: " + file.path);
			}
			if(text.charAt(text.length-1) == "\t") {
				console.warn("File sanity check error: File ends with a tab: " + file.path);
				if(!EDITOR.runningTests) alertBox("File now ends with a tab: " + file.path);
			}
		}

		if(file.startRow % 1 > 0) throw new Error("File sanity check error: file.startRow=" + file.startRow + " Needs to be an integer!");
		if(file.startRow < 0) throw new Error("File sanity check error: file.startRow=" + file.startRow);
		if(file.partStartRow > 0 && file.startRow >= (rows.length + file.partStartRow)) throw new Error("File sanity check error: file.startRow=" + file.startRow + " rows.length=" + rows.length + " file.partStartRow=" + file.partStartRow);

		var lineStart = 0;
		for(var row=0; row<rows.length; row++) {
			var r = rows[row];
			var lb = text.indexOf(lbChar, lineStart);
			if((lb == -1) != (row == rows.length-1)) throw new Error("File sanity check error: rows.length=" + rows.length + " does not match the line breaks in file.path=" + file.path);
			if(r.startIndex - r.indentationLength != lineStart) throw new Error("File sanity check error: Row " + row + " starts at " + (r.startIndex - r.indentationLength) + " but expected " + lineStart + " file.path=" + file.path + " text=" + UTIL.lbChars(text));
			if(r.indentationLength < 0 || r.startIndex > file.rowEnd(row)) throw new Error("File sanity check error: Bad indentationLength=" + r.indentationLength + " on row=" + row);
			if(!/^[ \t]*$/.test(file.indentationCharactersOnRow(row))) throw new Error("File sanity check error: Hidden characters on row=" + row + " are not white space: " + UTIL.lbChars(file.indentationCharactersOnRow(row)));
			if(typeof r.indentation != "number" || r.indentation < 0) throw new Error("File sanity check error: Indentation is " + r.indentation + " on row " + row + "!");
			lineStart = lb + 1;
		}

		if(EDITOR.currentFile == file && EDITOR.view.endingColumn != file.startColumn + EDITOR.view.visibleColumns) {
			throw new Error("File sanity check error: Scrolling bug:" +
			" EDITOR.view.endingColumn=" + EDITOR.view.endingColumn +
			" file.startColumn=" + file.startColumn +
			" EDITOR.view.visibleColumns=" + EDITOR.view.visibleColumns +
			" file.path=" + file.path);
		}

		// TEST-CODE-END

	}
	
	File.prototype.checkCaret = function(caret) {
		// Sanity check to detect possible bugs
		
		if(EDITOR.settings.devMode == false) {
			return;
		}
		
		// TEST-CODE-START

		var file = this,
		char;
		
		if(caret == undefined) {
			//console.warn("No caret specified, checking file.caret ...");
			caret = file.caret;
		}
		
		if(caret == undefined) throw new Error("File has no caret: " + file.path);
		
		//console.log("Checking caret=" + JSON.stringify(caret));
		
		if(caret.index == null) {
			throw new Error("Caret index is null! isFileCaret=" + (caret == file.caret) + " caret=" + JSON.stringify(caret));
		}
		else if(isNaN(caret.index)) {
			throw new Error("Caret index is NaN!");
		}
		else if(caret.eof == undefined) {
			throw new Error("Caret eof is undefined!");
		}
		else if(caret.eof == null) {
			throw new Error("Caret eof is null!");
		}
		else if(caret.eof != true && caret.eof != false) {
			throw new Error("Caret eof is not true or false!");
		}
		else if(caret.eol == undefined) {
			throw new Error("Caret eol is undefined!");
		}
		else if(caret.eol == null) {
			throw new Error("Caret eol is null!");
		}
		else if(caret.eol != true && caret.eol != false) {
			throw new Error("Caret eol is not true or false!");
		}
		else if(isNaN(caret.row)) {
			throw new Error("Caret row is NaN!");
		}
		else if(isNaN(caret.col)) {
			throw new Error("Caret col is NaN!");
		}
		
		
		if(caret.row >= file.rows.length) throw new Error("caret.row=" + caret.row + " >= file.rows.length=" + file.rows.length);

		if(caret.eof) {
			if(caret.row != (file.rows.length-1)) {
				throw new Error("Caret on row " + caret.row + " (caret=" + JSON.stringify(caret) + "). Expected it to be on row " + (file.rows.length-1) + " because caret.eof = true in file.path=" + file.path);
			}
			else if(caret.eol != true) {
				throw new Error("Caret should be on EOL when caret.eof = true\ncaret=" + JSON.stringify(caret) + "\n" + "file.text.length=" + file.text.length + " file.path=" + file.path);
			}
		}
		if(caret.eol) {
			if(caret.col != file.rowLength(caret.row)) {
				throw new Error("Caret on column " + caret.col + ". Expected it to be on column " + file.rowLength(caret.row) + " on row=" + caret.row + " because caret.eol=true");
			}
			if(!caret.eof) {
				char = file.text.charAt(caret.index);
				if(char != "\r" && char != "\n") {
					throw new Error("Character \"" + char + "\" at the caret.index=" + caret.index + " should be a line break when caret.eol=true and caret.eof=false. caret.row=" + caret.row + " caret.col=" + caret.col + " file.path=" + file.path + " file.text=" + UTIL.lbChars(file.text));
				}
			}
		}
		else if(caret.eof == false) {
			if(caret.col >= file.rowLength(caret.row)) throw new Error("caret.col=" + caret.col + " when caret.eol=false on row=" + caret.row + " with length=" + file.rowLength(caret.row) + " in file.path=" + file.path);
			if(caret.index != file.rows[caret.row].startIndex + caret.col) throw new Error("caret.index=" + caret.index + " does not match caret.row=" + caret.row + " caret.col=" + caret.col);
			if(caret.index==file.text.length) throw new Error("Caret should be on EOF! caret.index=" + caret.index);
		}

		// TEST-CODE-END
	}

	File.prototype.sanityCheck = function() {
		var file = this;
		
		if(EDITOR.settings.devMode == false) {
			return;
		}
		
		// TEST-CODE-START
		file.checkRows();
		file.checkCaret();
		
		// TEST-CODE-END

	}
	

	File.prototype.write = function(text, addLineBreak) {
		// Writes text at EOF (faster then insertText). Does not call change event listeners!

		// Note: Try to avoid console.log in this function in order to prevent recursion with debug_console.js plugin

		if(FILE_WRITE_RECURSION !== 0) throw new Error("File.write recursion! file.path=" + file.path + " text=" + text);

		if(typeof text != "string") text = UTIL.toString(text);

		if(!UTIL.isString(text)) throw new Error("text is not a string! text=" + text);

		if(text.length == 0) return;

		FILE_WRITE_RECURSION++;

		var file = this;

		appendText(file, sanitizeRows(file, text));

		file.checkRows();

		if(addLineBreak) {
			var caret = file.createCaret(file.text.length);
			file.insertLineBreak(caret);
		}

		FILE_WRITE_RECURSION--;
	}

	File.prototype.writeLine = function(text) {
		/*
			Insert a new line at EOF

			Always add another row because it's more simple, sligly faster and less bug prone.
			If you want to add text to the first row, open the file using that text.
			Use File.insertTextRow() to insert a row before EOF.

			Note: Try to avoid console.log in this function in order to prevent recursion with debug_console.js plugin
		*/
		var file = this;

		text = text + ''; // Convert to string if it's not already a string

		if(text.length == 0) return;

		file.sanityCheck();

		appendText(file, file.lineBreak + sanitizeRows(file, text));

		file.sanityCheck();
	}

	File.prototype.writeLineBreak = function() {
		// Inserts a line break at EOF
		var file = this;

		if(!file.lineBreak) throw new Error("File has no line break! file.lineBreak=" + file.lineBreak);

		file.sanityCheck();

		appendText(file, file.lineBreak);

		file.sanityCheck();

		// Should I call file.change !?!?!?
	}
	
	File.prototype.insertTextOnRow = function(text, row) {
		// Inserts text at the first column at row
		
		var file = this;
		
		if(text == undefined) throw new Error("File.insertTextOnRow: First parameter text is undefined!");
		if(text.length == 0) {
			//throw new Error("File.insertTextOnRow: First parameter text has zero length!");
			//console.warn("File.insertTextOnRow doing nothing because text.length=" + text.length);
			return;
		}
		if(row == undefined) throw new Error("File.insertTextOnRow: Second parameter row is undefined!");
		if(row >= file.rows.length) throw new Error("row=" + row + " is above file.rows.length=" + file.rows.length);
		if(row < 0) throw new Error("row=" + row + " is below zero!");
		
		//console.log("insertTextOnRow row=" + row);
				
		//file.moveCaretToIndex(startIndex);
		
		file.moveCaret(undefined, row, 0);
		
		file.insertText(text);
		
	}
	
	File.prototype.insertTextRow = function(text, row) {
		//console.log("Insert a new row of text=" + text + " at row=" + row);
		
		var file = this;

		if(text == undefined) throw new Error("Argument text is undefined!");
		if(row == undefined) throw new Error("Argument row is undefined!");

		if(row >= file.rows.length) {
			//console.warn("row=" + row + " is above file.rows.length=" + file.rows.length + " text will be inserted at EOL");
			file.writeLine(text);
			return true;
		}
		
		if(row < 0) throw new Error("row=" + row + " is below zero!");
		
		file.moveCaret(undefined, row, 0);

		if(text.length == 0) {
			// Only insert a line-break
			file.insertLineBreak();
			return true;
		}
		
		file.insertText(text + file.lineBreak);
		
	}
	
	File.prototype.removeText = function(text, firstIndex) {
		// Removes the text, starting at firstIndex
		// Similar to deleteTextRange, but it figures out the range itself
		
		var file = this;
		
		if(firstIndex == undefined) firstIndex = -1;
		
		firstIndex= file.text.indexOf(text, firstIndex);
		
		if(firstIndex == -1) throw new Error("Text not found in file: " + file.path + ": " + text);
		
		var lastIndex = firstIndex + text.length - 1;
		
		file.deleteTextRange(firstIndex, lastIndex);
		
	}
	

	File.prototype.removeRow = function(row) {
		// Removes all text on that row, plus the line break

		var file = this;

		file.sanityCheck();

		if(row == undefined) throw new Error("removeRow: Argument row is undefined!");
		assertRow(file, row);

		var rows = file.rows;
		var firstIndex = rows[row].startIndex - rows[row].indentationLength;
		var end = row < rows.length-1 ? rows[row+1].startIndex - rows[row+1].indentationLength : file.text.length;
		// The last row has no line break after it, so remove the one before it
		if(row == rows.length-1 && row > 0) firstIndex -= file.lineBreak.length;
		var endCol = file.rowEnd(row) - firstIndex - 1;

		var removedText = file.text.substring(firstIndex, end);

		spliceText(file, firstIndex, end - firstIndex, "");

		file.fixCaret();

		file.sanityCheck();

		EDITOR.renderNeeded();

		file.change("removeRow", removedText, firstIndex, row, 0, row, endCol);

		return removedText;
	}

	File.prototype.removeAllTextOnRow = function(row) {
		// Removes all text on that row, but keep the line-break
		var file = this;

		if(row == undefined) throw new Error("Argument row is undefined!");
		assertRow(file, row);

		if(file.rowLength(row) === 0) return "";

		var firstIndex = file.rows[row].startIndex - file.rows[row].indentationLength;

		return file.deleteTextRange(firstIndex, file.rowEnd(row)-1);
	}
	
	File.prototype.rowColFromMouse = function(mouseX, mouseY) {
		var file = this;
		
		var mouseRow = Math.floor((mouseY - EDITOR.settings.topMargin) / EDITOR.settings.gridHeight) + file.startRow;
		var clickFeel = EDITOR.settings.gridWidth / 2;
		var indentation = file.rows[mouseRow] ? file.rows[mouseRow].indentation : 0;
		var mouseCol = Math.floor((mouseX - EDITOR.settings.leftMargin - (indentation * EDITOR.settings.tabSpace - file.startColumn) * EDITOR.settings.gridWidth + clickFeel) / EDITOR.settings.gridWidth);
		
		return {row: mouseRow, col: mouseCol};
	}
	
	File.prototype.insertSpace = function(spaceCount, caret) {
		// Insert spaceCount spaces at caret
		var file = this;
		
		if(spaceCount == undefined) spaceCount = 1;
		if(caret == undefined) caret = file.caret;
		
		var spaces = "";
		for(var j=0; j<spaceCount; j++) {
			spaces += " ";
		}
		
		return file.insertText(spaces, caret);
	}
	
	File.prototype.insertText = function(text, caret) {
		
		// Inserts text on the position of the caret 
		
		var file = this;
		
		if(caret == undefined) {
			caret = file.caret;
		}
		
		if(text == undefined) {
			throw new Error("insertText: No text to insert! text is undefined!");
		}
		else if(typeof text == "object") {
			throw new Error("insertText: First argument to file.insertText should be the text string. The second argument should be the caret (or undefined to use the file caret)");
		}
		else if(!UTIL.isString(text)) {
			throw new Error("insertText: text=" + text + " need to be a string!\n" + text);
		}
		else if(text.length === 0) {
			//console.warn("insertText: No text to insert! (text.length=" + text.length + ")");
			return;
		}
		
		file.sanityCheck();
		
		//console.log("insertText: Inserting '" + text + "' (text.length=" + text.length + ") on " + JSON.stringify(caret) + " (file.text.length=" + file.text.length + ")");
		
		//console.time("insertText");
		
		var index = caret.index;
		
		
		// Fix inconsistent line breaks ? No, we should not alter the text or it will cause undo/redo history indexes to become off. It's up to the caller to sanitize
		//text = text.replace(/\r/g, "");
		//if(file.lineBreak.length > 1) text = text.replace(/\n/g, file.lineBreak);
		

		spliceText(file, index, 0, text);

		// Save row and col
		var row = caret.row,
		col = caret.col;
		
		// Save row and col
		var row = caret.row,
		col = caret.col;
		
		// Place the caret at the end of the inserted text
		var newCaret = file.createCaret(index + text.length); //  + 
		file.mutateCaret(caret, newCaret);
		
		if(caret != file.caret) file.fixCaret(file.caret);
		
		//console.timeEnd("insertText");
		
		
		file.sanityCheck();
		
		file.change("text", text, index, row, col);
		
		
		EDITOR.renderNeeded();
		
		
		
		return caret;
		
	}
	
	
	
	File.prototype.putCharacter = function(character, caret) {
		/*
			
			The caller needs to explicitly call EDITOR.renderNeeded()
			
			Do not worry about Word-wrap here, we'll only word-wrap the buffer on the fly!
			
			
			perf: Make box into a plain object ?
			Slighly higher spikes in Chrome, no difference in Opera Mobile.
			
			perf: row variable in nested for loop ?
			Higher spikes in Chrome, no differeence in Opera Mobile
			
			
			
		*/
		var file = this;
		
		if(character.length > 1) {
			//console.warn("Multiple characters are going to be inserted!");
			for(var i=0; i<character.length; i++) {
				file.putCharacter(character[i], caret);
			}
			return;
		}
		
		if(caret == undefined) {
			caret = file.caret;
		}
		
		file.checkCaret(caret);
		
		// Typing replaces the selection. Inserting at another caret (eg. a change made by another user) does not
		if(file.selected.length > 0 && caret == file.caret) {
			file.deleteSelection();
			caret = file.caret;
		}
		

		var row = caret.row;
		var col = caret.col;
		var index = caret.index;


		if(character == undefined) {
			throw new Error("character is undefined!");
		}
		else if(character.charCodeAt(0) == 10) {
			throw new Error("Tried to insert a line feed character");
		}
		else if(character.charCodeAt(0) == 13) {
			throw new Error("Tried to insert a carriage return character");
		}
		else if(EDITOR.mode == "default" && character.charCodeAt(0) == 9) {
			throw new Error("Tried to insert a tab character");
		}
		else if(character.charCodeAt(0) == 8) {
			throw new Error("Tried to insert a backspace character");
		}
		else if(EDITOR.mode == "default" && character.charCodeAt(0) < 32) {
			throw new Error("Tried to insert a control character (" + character + " = " + character.charCodeAt(0) + ") EDITOR.lastKeyDown=" + EDITOR.lastKeyDown);
		}

		EDITOR.lastTimeCharacterInserted = new Date();

		// Sanity check in case someting is wrong
		file.sanityCheck();

		var overwrite = EDITOR.settings.insert && !caret.eof && !caret.eol;

		file.overwritten = overwrite ? file.text.charAt(index) : ""; // For change listeners
		spliceText(file, index, overwrite ? 1 : 0, character);

		if(!overwrite) {
			// Update the caret
			caret.col++;
			caret.index++;

			if(caret == file.caret) file.scrollToCaret(caret);
		}

		// The other caret's might now be off
		if(caret != file.caret && !overwrite) {
			if(file.caret.index >= index) file.caret.index++
			if(file.caret.row == row && file.caret.col >= col) file.caret.col++;
		}

		// Call file edit listeners
		file.change("insert", character, index, row, col) // change, text, index, row, col
		
		//console.timeEnd("putCharacter");
		
		file.sanityCheck();
		
	}
	

	File.prototype.checkSelection = function() {
		// Sanity check: file.selected is a sorted list of {start, end} ranges (end is inclusive)

		if(EDITOR.settings.devMode == false) return; // Do not check in production

		// TEST-CODE-START

		var file = this;
		var selected = file.selected;

		for(var i=0; i<selected.length; i++) {
			if(!(selected[i].start >= 0 && selected[i].end >= selected[i].start && selected[i].end < file.text.length)) throw new Error("Bad selection range: " + JSON.stringify(selected[i]) + " file.text.length=" + file.text.length);
			if(i > 0 && selected[i].start <= selected[i-1].end) throw new Error("Selection ranges are not sorted: " + JSON.stringify(selected));
		}

		// TEST-CODE-END
	}

	File.prototype.select = function(start, end) {
		// Adds the characters from start to end (inclusive) to the selection
		var file = this;

		var range = selectableRange(file, start, end);
		if(!range) return;

		addRange(file.selected, range.start, range.end, undefined, true);

		selectionChanged(file);
	}

	File.prototype.toggleSelection = function(start, end) {
		// Selected characters between start and end (inclusive) gets deselected, the others get selected
		var file = this;

		var range = selectableRange(file, start, end);
		if(!range) return;

		var overlapping = cutRange(file.selected, range.start, range.end);
		var from = range.start;
		for(var i=0; i<=overlapping.length; i++) {
			var to = i < overlapping.length ? overlapping[i].start-1 : range.end;
			var gap = to >= from && selectableRange(file, from, to);
			if(gap) addRange(file.selected, gap.start, gap.end, undefined, true);
			if(i < overlapping.length) from = overlapping[i].end+1;
		}

		selectionChanged(file);
	}

	File.prototype.deselect = function(start, end) {
		// Without arguments: Deselects everything
		var file = this;
		var selected = file.selected;

		if(selected.length == 0) return; // Early return optimization

		if(start == undefined) {
			selected.length = 0;
		}
		else {
			if(end == undefined) end = start;
			if(EDITOR.eventListeners.deselect.length > 0) EDITOR.fireEvent("deselect", [ file, [{start: start, end: end}] ]);
			cutRange(selected, start, end);
		}

		file.checkSelection();

		EDITOR.renderNeeded();
	}

	File.prototype.isSelected = function(index) {
		return findRange(this.selected, index) != null;
	}

	File.prototype.selectionStart = function() {
		// Index of the first selected character, or -1 if nothing is selected
		return this.selected.length > 0 ? this.selected[0].start : -1;
	}

	File.prototype.selectionEnd = function() {
		// Index of the last selected character, or -1 if nothing is selected
		return this.selected.length > 0 ? this.selected[this.selected.length-1].end : -1;
	}
	
	File.prototype.deleteTextRange = function(firstIndex, lastIndex) {
		var file = this;
		
		//console.log("deleteTextRange: firstIndex=" + firstIndex + " lastIndex=" + lastIndex + " " + JSON.stringify(file.rowFromIndex(firstIndex)));
		
		file.sanityCheck();
		
		if(firstIndex > lastIndex) throw new Error("deleteTextRange: firstIndex=" + firstIndex + " can not be larger then lastIndex=" + lastIndex + " file.path=" + file.path);
		if(lastIndex >= file.text.length) throw new Error("deleteTextRange: lastIndex=" + lastIndex + " can not be equal or larger then file.text.length=" + file.text.length  + " file.path=" + file.path);
		if(firstIndex < 0) throw new Error("deleteTextRange: firstIndex=" + firstIndex + " can not be less then 0 file.path=" + file.path);

		if(file.lineBreak == "\r\n") {
			if(file.text.charAt(firstIndex) == "\n") throw new Error("deleteTextRange: First index can not be between line-break characters " + UTIL.lbChars(file.lineBreak) + " file.path=" + file.path);
			if(file.text.charAt(lastIndex) == "\n") throw new Error("deleteTextRange: Last index can not be between line-break characters " + UTIL.lbChars(file.lineBreak) + " file.path=" + file.path);
		}
		
		/*
			This function need to be able to reverse File.inserText()!
			The challange is updating file.rows and the hidden indentation
		*/
		
		//console.log("++++++++ deleteTextRange ++++++++");
		
		//console.time("deleteTextRange");
		
		var removedText = file.text.substring(firstIndex, lastIndex+1); // Second argument in String.substring is "up to, but not including"
		

		var startCaret = file.createCaret(firstIndex);
		// note: firstIndex can be inside indentation characters!
		// note: iff firstIndex is on a linebreak, the caret will have col=[end col] and eol=true
		if(startCaret.index > firstIndex) { // firstIndex is inside indentation characters!
			var startColIndentationCharCount = firstIndex-startCaret.index;
		}
		else var startColIndentationCharCount = file.rows[startCaret.row].indentationLength;

		var endCaret = file.createCaret(lastIndex);
		var endRow = endCaret.row;
		if(endCaret.eol) endRow++;

		var endColIndentCharCount = file.rows[endCaret.row].indentationLength;

		spliceText(file, firstIndex, lastIndex - firstIndex + 1, "");

		file.rows[startCaret.row].owned = true;
		
		if(file.caret.index >= firstIndex) {
			file.fixCaret(file.caret);
		}
		
		// Update the view if it's below

		if(  file.startRow >= (file.rows.length - EDITOR.view.visibleRows / 2)  ) file.scrollToCaret();
		
		
		//console.timeEnd("deleteTextRange");
		
		file.sanityCheck();
		
		EDITOR.renderNeeded();
		
		file.change("deleteTextRange", removedText, firstIndex, startCaret.row, startCaret.col, startColIndentationCharCount, endRow, endColIndentCharCount);
		
		return removedText;
	}
	

	File.prototype.deleteSelection = function() {
		// Deletes the selected text
		var file = this;

		file.checkSelection(); // Sanity check

		var selection = file.selected.slice();

		if(selection.length == 0) return;

		var firstIndex = selection[0].start;

		var rowsBefore = file.rows.length;

		file.selected.length = 0;

		// Merge ranges that only have white space between them
		var ranges = [{start: firstIndex, end: selection[0].end}];
		for(var i=1; i<selection.length; i++) {
			var last = ranges[ranges.length-1];
			if(/^[ \t\r\n]*$/.test(file.text.substring(last.end+1, selection[i].start))) last.end = selection[i].end;
			else ranges.push({start: selection[i].start, end: selection[i].end});
		}

		// Delete from the bottom so that the indexes of the other ranges stay the same
		for(var i=ranges.length-1; i>=0; i--) file.deleteTextRange(ranges[i].start, ranges[i].end);

		var rowsDeleted = rowsBefore - file.rows.length;
		if(rowsDeleted > 0 && file.caret.index > firstIndex) file.caret.row = Math.max(0, file.caret.row - rowsDeleted);

		if(file.rows[file.caret.row] && file.rowLength(file.caret.row) > 0) {
			// Place the caret where the selection started
			file.moveCaretToIndex(Math.min(firstIndex, file.text.length));
		}
		else file.fixCaret(file.caret);

		EDITOR.renderNeeded();

		// file.change is called by file.deleteTextRange
	}

	File.prototype.getSelectedText = function() {
		// The hidden indentation is not included in the selected text
		var file = this,
		text = "",
		selected = file.selected;

		for(var i=0; i<selected.length; i++) {
			if(i > 0) {
				// See what we skipped. Keep the line breaks. Separate columns with a comma
				var gap = file.text.substring(selected[i-1].end+1, selected[i].start);
				var space = gap.indexOf(" ");
				var lineBreaks = (space == -1 ? gap : gap.substring(0, space)).split("\n").length - 1;
				if(lineBreaks > 0) {
					for (var j=0; j<lineBreaks; j++) text += file.lineBreak;
				}
				else if(space != -1) text = text.trim() + ", ";
			}

			var index = selected[i].start;
			var row = lineRowFromIndex(file, index);
			while(index <= selected[i].end) {
				var next = file.rows[row+1];
				if(next && next.startIndex <= selected[i].end) {
					text += file.text.substring(index, next.startIndex - next.indentationLength);
					index = next.startIndex;
					row++;
				}
				else {
					text += file.text.substring(index, selected[i].end+1);
					break;
				}
			}
		}

		return text;
	}
	
	File.prototype.getFileSize = function size(humanReadable) {
		var file = this;

		var size = UTIL.byteSize(file.text);

		if(!humanReadable) return size;
		else return EDITOR.humanReadableNumber(size) + "B";
	}

	File.prototype.insertLineBreak = function(caret) {
		// Inserts a line break at the file caret
		var file = this;
		
		
		if(caret == undefined) {
			caret = file.caret;
		}
		
		
		//console.warn("Inserting line break at caret=" + JSON.stringify(caret) + " grid.length=" + file.rows.length);
		
		//if(caret != file.caret) console.warn("caret=" + JSON.stringify(caret) + " is not file.caret=" + JSON.stringify(file.caret) + "");

		file.sanityCheck(); // Sanity check in case someting is wrong
		
		

		var row = caret.row;
		var col = caret.col;
		var index = caret.index;
		var movedCharacters = file.rowLength(row) - col;

		spliceText(file, index, 0, file.lineBreak);

		// Move caret to the new row
		caret.row++;
		caret.col = 0;
		caret.index += file.lineBreak.length;
		caret.eol = (movedCharacters === 0); // Caret should be on eol if no characters where moved
		caret.eof = caret.eol && caret.index == file.text.length;
		//console.log("row=" + row + " " + file.startRow + " + " + EDITOR.view.visibleRows + " = " + (file.startRow + EDITOR.view.visibleRows) + "");
		
		// Scroll down if we ended up under visible space
		if(row >= file.startRow + EDITOR.view.visibleRows - 1 ) {
			file.startRow++;
		}
		
		// Scroll all the way to the left
		file.startColumn = 0;
		EDITOR.view.endingColumn = EDITOR.view.visibleColumns;
		
		file.checkCaret(caret);

		if(caret != file.caret) file.fixCaret(file.caret);
		
		file.sanityCheck();

		// Call file edit listeners
		file.change("linebreak", file.lineBreak, index, row, col) // change, text, index, row, col
		
		
		EDITOR.fireEvent("moveCaret", [file, caret]);
		
		EDITOR.renderNeeded();
		
	}
	
	File.prototype.moveCaretRight = function(caret, repeat) {
		var file = this;
		
		if(caret == undefined) caret = file.caret;
		if(repeat === undefined) repeat = 1;
		if(repeat === 0) return;
		if(repeat < 0) throw new Error("repeat=" + repeat);
		
		file.checkCaret(caret);
		
		file.sanityCheck();
		
		//console.log("moveCaretRight: caret.index=" + caret.index + " file.text.length=" + file.text.length);
		
		if(caret.index < file.text.length) {
			

			if(caret.eol) {
				// Move to next line
				caret.row++;
				caret.col = 0;
				caret.index = file.rows[caret.row].startIndex;
				caret.eol = (file.rowLength(caret.row) == 0);
			}
			else if(caret.col == file.rowLength(caret.row) - 1) {
				// Move to EOL
				caret.col++;
				caret.eol = true;
				caret.index++;
			}
			else {

				// Step over the surrogates etc.
				var walker = EDITOR.textWalker(file.rowText(caret.row, false), caret.col);
				while(!walker.done) walker.next();
				caret.col += walker.charCodePoints;
				caret.index += walker.charCodePoints;

				caret.eol = (file.rowLength(caret.row) == caret.col);
			}
			
			if(caret.index == file.text.length) {
				caret.eof = true;
			}
			else {
				caret.eof = false;
			}
			
		}
		
		repeat = repeat - 1;
		
		if(repeat > 0) {
			file.moveCaretRight(caret, repeat);
			return;
		}
		
		
		file.sanityCheck();
		
		EDITOR.fireEvent("moveCaret", [file, caret]);
		
		//if(caret == file.caret) EDITOR.renderNeeded();

	}
	
	
	File.prototype.moveCaretLeft = function(caret, times) {
		/*
			Moves any caret one step to the left in this file.
			Caret must pass the sanity check!
			
		*/
		var file = this;
		
		if(times == undefined) times = 0;
		if(times < 0) throw new Error("times=" + times);
		
		//console.log("moveCaretLeft: ");
		
		if(caret == undefined) {
			caret = file.caret;
		}
		else {
			// Is it a real caret, or did we place "times" as the first argument!?
			if(caret.index == null) throw new Error("First argument should be a caret! arguments=" + JSON.stringify(arguments));
		}
		
		file.checkCaret(caret);
		
		

		var row = caret.row;
		
		//console.log("moveCaretLeft: Moving caret left from " + JSON.stringify(caret) + "...");
		
		
		// Sanity check in case something is wrong (don't want to run a full sanity check as it would also test the file.caret but caret might not be the same as file caret and currently chaning)
		file.checkCaret(caret);
		
		if(caret.col > 0 || caret.row > 0) {
			caret.col--;
			
			if(caret.col == -1) {
				// Move one row up
				//console.log("moveCaretLeft: Moving one row up");
				caret.row--;

				caret.col = file.rowLength(caret.row);
				caret.eol = true;
				caret.index -= file.lineBreak.length;
				caret.index -= file.rows[row].indentationLength;
				
			}
			else {
				caret.eol = false;
				caret.index--;
				
				unicodeSkip();
			}
			
			caret.eof = false;
			
		}
		
		file.checkCaret(caret);
		
		times = times - 1;
		
		if(times > 0) {
			file.moveCaretLeft(caret, times);
		}
		
		EDITOR.fireEvent("moveCaret", [file, caret]);
		
		if(caret == file.caret) EDITOR.renderNeeded();
		
		return caret;
		

		function unicodeSkip() {
			// We can't use textWalker when moving left.
			// We have to walk backwards.
			// When modifying this we also have to modify EDITOR.textWalker and vice versa

			var text = file.rowText(caret.row, false);

			if( text.charAt(caret.col) && UTIL.isVariationSelector(text.charAt(caret.col)) ) {
				caret.col--;
				caret.index--;
			}

			if(caret.col == 0) return;

			skipSurrogates(caret.col);

			if(caret.col == 0) return;

			checkZeroWidthJoiner();

			function checkZeroWidthJoiner() {
				if( text.charAt(caret.col-1) == "\u200D" ) {
					caret.col--;
					caret.index--;

					if(caret.col == 0) return; // Might be a ZWJ without anything before it due to corrution (deleted chars)

					caret.col--;
					caret.index--;
					skipSurrogates(caret.col);

					checkZeroWidthJoiner();
				}
			}

			function skipSurrogates(col) {
				if( text.charAt(col) && UTIL.isSurrogateModifierEnd(text.charAt(col)) && text.charAt(col-1) && UTIL.isSurrogateModifierStart(text.charAt(col-1)) ) {
					caret.col--
					caret.index--;
					col--;
					// We might be between a surrogate and modifier
					if( col > 1 && UTIL.isSurrogateEnd( text.charAt(col-1)) && UTIL.isSurrogateStart( text.charAt(col-2)) ) {
						caret.col-=2;
						caret.index-=2;
					}
				}
				else if( text.charAt(col) && UTIL.isSurrogateEnd(text.charAt(col)) && text.charAt(col-1) && UTIL.isSurrogateStart( text.charAt(col-1)) ) {
					caret.col--;
					caret.index--;
				}
			}
		}
		
	}
	
	

	File.prototype.moveCaretUp = function(caret) {
		var file = this;

		if(caret == undefined) caret = file.caret;
		file.checkCaret(caret);

		file.sanityCheck();

		if(caret.row > 0) {
			moveCaretVertically(file, caret, caret.row-1);
			caret.eof = false;
		}
		else {
			// Move the the start of the file
			file.moveCaretToIndex(0, caret);
		}

		file.sanityCheck();

		EDITOR.fireEvent("moveCaret", [file, caret]);

		return caret;
	}

	File.prototype.moveCaretDown = function(caret) {
		var file = this;

		if(caret == undefined) caret = file.caret;
		file.checkCaret(caret);

		file.sanityCheck();

		if(caret.row < (file.rows.length-1)) {
			if(caret.row+1 >= file.startRow + EDITOR.view.visibleRows) file.startRow++;

			moveCaretVertically(file, caret, caret.row+1);

			if(caret.eol && caret.row == file.rows.length-1) caret.eof = true;
		}

		file.sanityCheck();

		EDITOR.fireEvent("moveCaret", [file, caret]);

		return caret;
	}
	
	
	File.prototype.unindentRow = function(row) {
		
	}
	
	File.prototype.deleteCharacter = function(caret) {
		/*
			Removes the character the caret is on.
			Behaves like delete in most editors.	
			
			The caller needs to explicitly call EDITOR.renderNeeded()
			
			Only deletes forward (to the right) so caller need to be aware of surrogates!
			eg. will delete surrogate end if characters is a surrogate start, 
			but will not delete surrogate start if character is a surrogate end.
		*/
		
		var file = this;
		
		if(caret == undefined) caret = file.caret;
		
		file.sanityCheck();
		
		
		//console.log("deleteCharacter: Deleting character at " + JSON.stringify(caret) + " ...");
		

		var row = caret.row;
		var col = caret.col;
		var index = caret.index;
		var startColIndentationCharCount = file.rows[row].indentationLength; // For change event
		var endRow = caret.row; // For change event
		var endCol = caret.col; // For change event
		var endColIndentCharCount = startColIndentationCharCount;
		var indexDecrementor = 1; // How many characters to remove

		file.checkCaret(caret); // Sanity check in case something is wrong

		if(caret.eof) {
			//console.warn("deleteCharacter: Can not delete at EOF!");
			return;
		}

		if(caret.eol) {
			/*
				The caret is positioned on a line break.
				Remove the line break (and row). Plus all indentation characters
			*/
			endRow++; // For change event
			endCol = 0;
			indexDecrementor = file.lineBreak.length + file.rows[row+1].indentationLength;
		}
		else {
			var walker = EDITOR.textWalker(file.rowText(row, false), col, col);
			walker.next();
			indexDecrementor = walker.charCodePoints;
			if(indexDecrementor > 1) endCol += indexDecrementor;
		}

		// Give deleted characters for edit listeners
		var character = file.text.substr(index, indexDecrementor);

		spliceText(file, index, indexDecrementor, "");

		// Did we delete the last character on the row?
		caret.eol = (file.rowLength(caret.row) == caret.col);
		if(caret.eol && caret.index == file.text.length) caret.eof = true;

		// The other caret's might now be off
		if(caret != file.caret) {
			file.fixCaret(file.caret);
		}

		// Call file edit listeners
		if(character.length == 1) {
			file.change("delete", character, index, row, col, startColIndentationCharCount, endRow, endCol, endColIndentCharCount) // change, text, index, row, col
		}
		else {
			file.change("deleteTextRange", character, index, row, col, startColIndentationCharCount, endRow, endCol, endColIndentCharCount);
		}

		file.sanityCheck();

		file.scrollToCaret();

		return caret;

	}
	
	File.prototype.moveCaretToCol = function(col, caret) {
		var file = this;
		
		if(caret == undefined) caret = file.caret;
		
		col = parseInt(col);
		if(isNaN(col)) throw new Error("col=" + col + " needs to be a numeric value!");
		
		if(col < 0) col = caret.col + col;
		if(col < 0) col = 0;
		if(file.rowLength(caret.row) < col) col = file.rowLength(caret.row);
		
		var index = caret.index;
		caret.index = index - (caret.col - col);
		caret.col = col;

		
		if(file.rowLength(caret.row) <= col) caret.eol = true;
		else caret.eol = false;
		
		if(file.text.length <= caret.index) caret.eof = true;
		else caret.eof = false;
		
		file.checkCaret();
		
		if(caret == file.caret) {
			EDITOR.fireEvent("moveCaret", [file, caret]);
		}
		
		return caret;
		
	}
	

	File.prototype.moveCaretToIndex = function(index, caret) {
		var file = this;
		var gridIndex;
		
		//console.log("File:moveCaretToIndex");
		
		if(index == undefined) {
			throw new Error("moveCaretToIndex: index=" + index + " caret=" + JSON.stringify(caret));
		}
		else if(index < 0) {
			throw new Error("moveCaretToIndex: index=" + index + " can not be less then zero!");
		}
		else if(index > file.text.length) {
			throw new Error("moveCaretToIndex: index=" + index + " can not be over file.text.length=" + file.text.length + " file.path=" + file.path);
		}
		else if(isNaN(index)) throw new Error("moveCaretToIndex: index=" + index + " is not a number!");
		
		if(caret == undefined) {
			caret = file.caret;
		}
		
		

		var row = lineRowFromIndex(file, index);
		var col = Math.max(0, index - file.rows[row].startIndex);
		var length = file.rowLength(row);

		if(col > length) {
			// Between the line break characters
			row++;
			col = 0;
			length = file.rowLength(row);
		}

		caret.row = row;
		caret.col = col;
		caret.index = file.rows[row].startIndex + col;
		caret.eol = (col == length);
		caret.eof = (caret.index == file.text.length);
	
		
		file.checkCaret(caret);
		
		if(caret == file.caret) {
			EDITOR.fireEvent("moveCaret", [file, caret]);
			file.scrollToCaret();
			EDITOR.renderNeeded();
		}
		
		return caret;
		
	}
	
	File.prototype.moveCaretToStartOfLine = function(caret) {
		var file = this;
		
		//console.warn("File:moveCaretToStartOfLine");
		
		if(caret == undefined) caret = file.caret;
		
		if(caret.col > 0) caret.eof = false; // We will no longer be at EOF
		
		caret.index -= caret.col;
		caret.col = 0;
		
		if(file.rowLength(caret.row) == 0) caret.eol = true;
		else caret.eol = false;
		
			file.checkCaret(caret);
			
			EDITOR.fireEvent("moveCaret", [file, caret]);
			
			return caret;
		}
	
	File.prototype.moveCaretToEndOfLine = function(caret) {
		var file = this;
		
		//console.log("File:moveCaretToEndOfLine");
		
		if(caret == undefined) caret = file.caret;
		
		caret.index -= caret.col;
		caret.col = file.rowLength(caret.row);
		caret.index += caret.col;
		caret.eol = true;
		
		if(file.text.length == caret.index) caret.eof = true;
		
		file.checkCaret(caret);
		
			EDITOR.fireEvent("moveCaret", [file, caret]);
			
			return caret;
		}
	
	File.prototype.moveCaretToEndOfFile = function(caret, cb) {
		var file = this;
		
		//console.log("File:moveCaretToEndOfFile");
		
		if(caret == undefined) caret = file.caret;
		
		if(file.isBig && !file.tail) {
			
			//console.log("file is a stream! And it's not at the end");
			
			if(caret != file.caret) throw new Error("Can not place virtual caret, only file.caret if the file is big!");
			
			if(file.totalRows == -1) {
				alert("Please wait for the stream to finish");
				//throw new Error("totalRows not yet found! Wait ...?");
			}
			
			var partStartRow = file.totalRows - EDITOR.settings.bigFileLoadRows + 1;
			
			if(partStartRow < 0) throw new Error("The file has less then EDITOR.settings.bigFileLoadRows=" + EDITOR.settings.bigFileLoadRows + " rows!");
			
			file.loadFilePart(partStartRow, function loadPartDone() {
				
				//console.log("loadPartDone! partStartRow=" + partStartRow + " file.partStartRow=" + file.partStartRow);
				
				file.caret.row = file.rows.length-1;
				
				file.fixCaret();
				
				if(cb) cb(file.caret);
				
			});
			
		}
		else {
			
			//console.log("file Not a stream or it's at the end.");
			
			caret.row = file.rows.length-1;
			caret.col = file.rowLength(caret.row);
			caret.eol = true;
			caret.eof = true;
			
			file.fixCaret(caret);
			
			if(cb) {
				cb(caret);
			}
			else {
				return caret;
			}
		}
		
	}
	
	

	File.prototype.getIndexFromRowCol = function(row, col) {
		var file = this;

		if(row == undefined) throw new Error("row is undefined!");
		if(col == undefined) throw new Error("col is undefined!");
		assertRow(file, row);
		if(col < 0 || col > file.rowLength(row)) throw new Error("col=" + col + " outside row=" + row + " with length=" + file.rowLength(row));

		// Note: caret always represent the position on the row and index in file.text (not the whole file in big files)
		return file.rows[row].startIndex + col;
	}
	
	File.prototype.reload = function(text, options) {
		// Used for example in reopening the file in another encoding
		
		var file = this;
		
		var isCurrentFile = (EDITOR.currentFile == file);

		//console.log("Reloading file.path=" + file.path + " file.fullAutoIndentation=" + file.fullAutoIndentation + " file.fileExtension=" + file.fileExtension);
		
		if(text == undefined) throw new Error("No text!");
		
		for(var prop in options) {
			if(file.hasOwnProperty(prop)) file[prop] = options[prop];
			else throw new Error("Unknown file property: " + prop);
		}
		
		var fullAutoIndentation = file.checkFullAutoIndentationSupport();
		//console.warn("Set file.fullAutoIndentation=" + fullAutoIndentation);
		file.fullAutoIndentation = fullAutoIndentation;

		var index = 0, row = 0, col = 0, startColIndentationCharCount = 0, 
		endRowBeforeChange =  file.rows.length-1, 
		endColBeforeChange = file.rowLength(endRowBeforeChange)-1, 
		endColIndentCharCount = file.rows[endRowBeforeChange].indentationLength;
		
		file.lineBreak = UTIL.determineLineBreakCharacters(text);
		file.indentation = UTIL.determineIndentationConvention(text, file.lineBreak);
		file.text = UTIL.fixInconsistentLineBreaks(text, file.lineBreak);
		
		// The old selection, highlights and styles do not make sense in the new text
		file.selected.length = 0;
		file.highlighted.length = 0;
		file.styles = {};

		file.createRows();
		file.caret = file.createCaret(0,0,0);

		file.checkRows();
		
		EDITOR.renderNeeded();
		
		file.change("reload", text, index, row, col, startColIndentationCharCount, endRowBeforeChange, endColBeforeChange, endColIndentCharCount); // Fire events
		
		//console.log("After Reloading file.path=" + file.path + " file.fullAutoIndentation=" + file.fullAutoIndentation + " file.fileExtension=" + file.fileExtension);
	
		// Should we call fileClose and fileOpen events!?
		// For example highlight listens for fileOpen before deciding if it should parse or not

		EDITOR.fireEvent("fileClose", [file]);
		EDITOR.fireEvent("fileOpen", [file]);

		if(isCurrentFile) EDITOR.fireEvent("fileShow", [file]);
	}
	

	File.prototype.renderRow = function(row, maxColumns) {
		/*
			The data for one row in the render buffer. Pre-renders decorate it by setting
			color[col], bgColor[col], wave[col] etc, and renderers draw it.
		*/
		var file = this;

		assertRow(file, row);
		if(!(maxColumns > 0)) throw new Error("maxColumns=" + maxColumns + " can not be zero or less!");

		var startIndex = file.rows[row].startIndex;
		var text = file.text.substring(startIndex, Math.min(file.rowEnd(row), startIndex + maxColumns));

		var renderRow = {
			row: row,
			lineNumber: row+1,
			startIndex: startIndex,
			text: text,
			length: text.length,
			indentation: file.rows[row].indentation,
			color: [],
			bgColor: [],
			wave: [],
			circle: [],
			quote: [],
			comment: []
		};

		for(var name in file.styles) applyStyle(renderRow, name, file.styles[name]);

		return renderRow;
	}

	File.prototype.setStyle = function(name, start, end, value) {
		/*
			Styles a range of characters (end is inclusive). The style follows the text when the file is edited.
			name is color, bgColor or wave
		*/
		var file = this;
		if(!file.styles[name]) file.styles[name] = [];
		addRange(file.styles[name], start, end, value);
	}

	File.prototype.styleAt = function(name, index) {
		var range = this.styles[name] && findRange(this.styles[name], index);
		return range ? range.value : undefined;
	}

	File.prototype.removeStyle = function(name, start, end) {
		// Without start and end: Removes the style from the whole file
		var file = this;
		if(!file.styles[name]) return;
		if(start == undefined) file.styles[name].length = 0;
		else cutRange(file.styles[name], start, end);
	}
	
	File.prototype.change = function(change, text, index, row, col, startColIndentationCharCount, endRowBeforeChange, endColBeforeChange, endColIndentCharCount) {
		/*
			This method is hopefully called every time the file changes.
			So that we can know if the file has been saved or not.
			
			
			endRow and endColIncludingIndentationCharsLength wanted by LSP protocol (https://microsoft.github.io/language-server-protocol/specifications/specification-3-14/)
			While it's not explicitly documented (LSP documentation sux) I assume endRow and endCol is *before* the change.
			And most LSP implementations don't support Range and require you to send the whole file content on each change ... 
			
			
		*/
		var file = this;
		
		if(file.noChangeEvents===true) return;
		
		if(file.isCallingChangeEventListeners) {
			throw new Error("fileChange event listeners (" + UTIL.getFunctionName(file.isCallingChangeEventListeners) + 
			") are not allowed to change the file! Or it could cause a never ending loop. This error is likely due to a prior error, so try restarting the editor.\n(If you are developing an editor plugin, try binding to a key event instead.)")
		}
		
		file.changed = true;
		
		file.isSaved = false;
		
		file.lastChange = new Date();
		
		/*
			Call file edit listeners ...
			
			Problem: A edit listener can make another change, witch makes it unessesary to run the remaining (with old state)
			Not a solution: file.recursiveFileChange variable. Abort if it's true (It will not work because all changeEvent listeners must run IN ORDER to give them a chanse to track file changes)
			Solution: Throw an error if the file is changed while for-looping the event listeners
			Possible other solution: queue up recursive changes and run them afterwards, so that event listeners are called in the same order as changes where made
			
		*/
		
		// Optimization note: console.time adds around 1ms, so for 6 eventListeners it adds 6ms!
		//console.time("fileChange eventListeners");
		var f = EDITOR.eventListeners.fileChange.map(funMap);
		for(var i=0; i<f.length; i++) {
			file.isCallingChangeEventListeners = f[i];
			//console.log("Calling fileChange event listener: " + UTIL.getFunctionName(f[i]) + " (file.recursiveFileChange=" + file.recursiveFileChange + ")");
			//console.time("fileChange event listener: " + UTIL.getFunctionName(f[i]) + "");
			f[i](file, change, text, index, row, col, startColIndentationCharCount, endRowBeforeChange, endColBeforeChange, endColIndentCharCount);
			//console.timeEnd("fileChange event listener: " + UTIL.getFunctionName(f[i]) + "");
		}
		//console.timeEnd("fileChange eventListeners");
		file.isCallingChangeEventListeners = undefined;
	}
	
	File.prototype.fixCaret = function(caret) {
		var file = this;
		
		/*
			Moves the caret to a possible position 
		*/
		
		//console.log("File:fixCaret");
		//console.log("before: " + JSON.stringify(caret));
		
		if(caret == undefined) caret = file.caret
		else {
			if(!caret.hasOwnProperty("index")) throw new Error("caret has no index property! You probably want to use file.createCaret() instead."); // caret.index = 0;
			if(!caret.hasOwnProperty("row"))  throw new Error("caret has no row property! You probably want to use file.createCaret() instead."); // caret.row = 0;
			if(!caret.hasOwnProperty("col"))  throw new Error("caret has no col property! You probably want to use file.createCaret() instead."); // caret.col = 0;
			if(!caret.hasOwnProperty("eof"))  throw new Error("caret has no eof property! You probably want to use file.createCaret() instead."); // caret.eof = false;
			if(!caret.hasOwnProperty("eol"))  throw new Error("caret has no eol property! You probably want to use file.createCaret() instead."); // caret.eol = false;
		}
		
		if(caret.row < 0) caret.row = 0;
		else if(caret.row >= file.rows.length) {
			if(file.rows.length == 0) caret.row = 0;
			else caret.row = file.rows.length-1;
		}
		
		if(file.rows.length == 0) {
			caret.col = 0;
			caret.eol = true;
			caret.eof = true;
		}
		else {
			if(caret.col < 0) caret.col = 0;
			else if(caret.col > file.rowLength(caret.row)) {
				caret.col = file.rowLength(caret.row);
			}
			
			if(caret.col == file.rowLength(caret.row)) {
				caret.eol = true;
				
				if(caret.row == file.rows.length-1) {
					caret.eof = true;
				}
				else {
					caret.eof = false;
				}
			}
			else {
				caret.eol = false;
				caret.eof = false;
			}
		}
		caret.index = file.getIndexFromRowCol(caret.row, caret.col);
		
		//console.log("after: " + JSON.stringify(caret));
		
		file.checkCaret(caret);
		
		if(caret == file.caret) EDITOR.fireEvent("moveCaret", [file, caret]);
		
		return caret;
		}
	
	File.prototype.scrollToCaret = function(caret, lookAhead) {
		var file = this;
		/*
			note: Caret is bound to the rows! And caret.index is the index in file.text
			This function only scrolls the view (not the whole file)
			
			lookAhead: How much you want to see on the right side of the caret
		*/
		
		if(caret == undefined) caret = file.caret;
		if(lookAhead == undefined) lookAhead = 0;
		
		file.checkCaret(caret);
		
		//console.log("scrollToCaret: scrolling to caret:" + JSON.stringify(caret) + " EDITOR.view.visibleRows=" + EDITOR.view.visibleRows);
		
		var startRow = file.startRow;
		var startColumn = file.startColumn;
		
		//console.log("scrollToCaret: visibleRows=" + EDITOR.view.visibleRows);
		//console.log("scrollToCaret: caret.row=" + caret.row + " < file.startRow=" + file.startRow + " ? " + (caret.row < file.startRow))
		//console.log("scrollToCaret: caret.row=" + caret.row + " > file.startRow=" + file.startRow + " + EDITOR.view.visibleRows=" + EDITOR.view.visibleRows + " (" + (file.startRow + EDITOR.view.visibleRows) + ")? " + (caret.row > file.startRow + EDITOR.view.visibleRows))
		
		if(caret.row < file.startRow) {
			// Caret is above the visible space. 
			startRow = caret.row;
			
		}
		
		/*
			rev 2529 - annoying that the editor scrolls down one step when scrolling to the last visible row => Removed - 1
			That resultet in the the text sometimes getting half visible, eg outside the screen. (unable to repeat the issue in 2529)
			So added back - 1 again.
		*/
		
		else if(caret.row >= (file.startRow + EDITOR.view.visibleRows - 1)) {
			//console.log("scrollToCaret: Caret is below the visible space");
			
			startRow = caret.row - EDITOR.view.visibleRows + 2;
		}
		
		if(startRow < 0) startRow = 0;
		
		
		if(file.rows.length == 0) {
			//console.warn("scrollToCaret: The grid is zero");
			if(caret.row != 0) throw new Error("Can't scroll to caret.row=" + caret.row + " because zero grid");
			return file.scrollTo(0, 0);
		}
		
		if(caret.row >= file.rows.length) throw new Error("Can't scroll to caret.row=" + caret.row + " because file.rows.length=" + file.rows.length);
		
		
		
		// ##########################################
		// #            Left & Right                #
		// ##########################################
		var delta = 0;
		var startColumn = file.startColumn;
		
		//console.log("scrollToCaret: caret.col=" + caret.col + " > EDITOR.view.endingColumn=" + EDITOR.view.endingColumn + " ? " + (caret.col > EDITOR.view.endingColumn));
		//console.log("scrollToCaret: caret.col=" + caret.col + " < file.startColumn=" + file.startColumn + " ? " + (caret.col < file.startColumn));
		
		
		var indentationWidth = file.rows[caret.row].indentation * EDITOR.settings.tabSpace;
		
		
		
		/*
			
			Note: caret.col does not take indentation into account! But startColumn does!
			
		*/
		
		var minIndentation = file.rows[caret.row].indentation;
		for(var row=file.startRow; row<(file.startRow+EDITOR.view.visibleRows) && row<file.rows.length; row++) {
			//console.log("scrollToCaret: row=" + row + " indentation=" + file.rows[row].indentation + " minIndentation=" + minIndentation);
			if(file.rows[row].indentation < minIndentation) minIndentation = file.rows[row].indentation;
		}
		
		var textWidth = file.measureText(caret.row, caret.col, false);
		
		//console.log("scrollToCaret: textWidth=" + textWidth + " indentationWidth=" + indentationWidth + " EDITOR.view.endingColumn=" + EDITOR.view.endingColumn + " lookAhead=" + lookAhead + " startColumn=" + startColumn + " caret.col=" + caret.col + " ");
		
		if((textWidth+indentationWidth) > (EDITOR.view.endingColumn-lookAhead)) {
			//console.log("scrollToCaret: Caret is after the visible space");
			// We want to see a bit forward, but not more then to eol ? No, it's actually easier to read if we do not make a big jump!
			delta = ((textWidth+indentationWidth) - (EDITOR.view.endingColumn-lookAhead)) //+ Math.max(0, Math.min(Math.floor(EDITOR.view.visibleColumns/2), file.rowLength(caret.row) - caret.col));
			//EDITOR.view.endingColumn += delta; // Do I need to do this!?
			startColumn += delta;
		}
		else if(caret.col < (file.startColumn-indentationWidth)) {
			
			delta = (file.startColumn-indentationWidth) - caret.col;
			
			//EDITOR.view.endingColumn -= delta;  // Do I need to do this!? or does file.scrollTo do it!?
			startColumn -= delta;
			
			//console.log("scrollToCaret: Caret is left of the visible space! delta=" + delta + " startColumn=" + startColumn + " indentationWidth=" + indentationWidth);
			
			if((startColumn-indentationWidth) >= 0) {
				// We would prefer if the startColumn was 0
				// But we don't need to see the indentation
				// it's annoying if it jumps while reading, but we usually don't read from right to left
				
				if((caret.col+indentationWidth) < EDITOR.view.visibleColumns) startColumn = minIndentation*EDITOR.settings.tabSpace;
				//console.log("scrollToCaret: Adjusted startColumn=" + startColumn + " from minIndentation=" + minIndentation);
			}
		}
		
		
		// We want to see the whole line if possible
// but we also want to see the whole line of the line we are currently on.
		var widthOfWholeLine =  file.measureText(caret.row, file.rowLength(caret.row));
		//console.log("scrollToCaret: widthOfWholeLine=" + widthOfWholeLine + " file.rowLength(" + caret.row + ")=" + file.rowLength(caret.row) + " EDITOR.view.visibleColumns=" + EDITOR.view.visibleColumns);
		if(widthOfWholeLine <= EDITOR.view.visibleColumns) {
			// If possible we would also like to see the start of all lines on the screen
			// just make sure we can see the caret on the line we are on!
if(startColumn-indentationWidth > minIndentation*EDITOR.settings.tabSpace) {
				startColumn = minIndentation*EDITOR.settings.tabSpace + indentationWidth;
			}
			
// If we need to scroll, we might just as well scroll a lot,
// so that we need to scroll less.
			
			// We prefer seeing the start of each line, it's OK if we don't see the end of some lines
			// We however want to see as much as possible of the line the caret is currently on
		} 
		
		
		//console.log("scrollToCaret: startColumn=" + startColumn + " minIndentation=" + minIndentation + " lookAhead=" + lookAhead + " delta=" + delta);
		
		//console.log("scrollToCaret: EDITOR.view.endingColumn=" + EDITOR.view.endingColumn);
		
		
		file.scrollTo(startColumn, startRow);
		
		//EDITOR.renderNeeded(); // Don't need to render until actually scrolled
		
	}
	
	
	File.prototype.saved = function(callback) {
		/*
			Not to be confused with isSaved property

			This method sets the state to saved and calls afterSave event listeners.
			(Let the editor handle saving and loading from disk)

			*/
		var file = this;
		
		file.isSaved = true;
		file.changed = false;
		file.savedAs = true;
		
		// The afterSave event listeners need to take a callback or return something, so we can know when they're done'
		EDITOR.callEventListeners("afterSave", file, function allListenersCalled(errors) {
			
			//if(errors.length > 0) {console.warn("Some afterSave event listeners failed:");}

			// see error stacktraces in dev tools!
			for (var i=0; i<errors.length; i++) {
				console.error(errors[i]);
			}
			
			var err = null;

			if(errors.length > 0) {
				var errorStrings = errors.map(function mapError(err) {
					return err.message;
				}).join(" ");
				var err = new Error("Errors: " + errorStrings);
			}

			if(callback) callback(err);
		});
		
	}
	
	// Prevent setting file.saved = true
	Object.defineProperty(File.prototype, "saved", {
		value: File.prototype.saved,
		writable: false
	});
	

	File.prototype.highlightText = function(text, startAt, stopAt) {
		// Searches for all instances of text and highlights it
		var file = this;

		if(text.length == 0) throw new Error("No text to highlight!");

		var start = (startAt == undefined) ? 0 : startAt;

		if(stopAt == undefined) stopAt = file.text.length;

		while(true) {
			start = file.text.indexOf(text, start);

			if(start == -1 || start >= stopAt) break;

			file.highLightTextRange(start, start + text.length - 1);

			start += text.length; // Continue search at the end of the word to prevent loop
		}
	}

	File.prototype.highLightTextRange = function highLightTextRange(start, end) {
		// Highlights text from start to end (inclusive)
		addRange(this.highlighted, start, end, undefined, true);
	}

	File.prototype.removeHighLightTextRange = function removeHighLightTextRange(start, end) {
		cutRange(this.highlighted, start, end);
	}

	File.prototype.isHighlighted = function(index) {
		return findRange(this.highlighted, index) != null;
	}

	File.prototype.removeHighlights = function() {
		this.highlighted.length = 0;
	}
	
	File.prototype.haveParsed = function(parseData) {
		/*
			Language persers need to call this function so that we can listen on the fileParse event

		*/ 

		var file = this;
		
		file.parsed = parseData; // After the file has been parsed, "file.parsed" property should hold the parsed data
		
		var f = EDITOR.eventListeners.fileParse.map(funMap);
		for(var i=0; i<f.length; i++) {
			f[i](file); // Call function
		}
		
	}
	
	File.prototype.gotoLine = function(line, callback) {
		// Goes to a line in a file. Loads part of a file if necessary (big files)
		
		//console.log(UTIL.getStack("Going to line=" + line + " " + (typeof line) + " ..."));
		
		var file = this;
		
		if(file.isStreaming) throw new Error("File.gotoLine: Can't goto line in a file that is streaming!");
		
		if(undefined == line) {
			throw new Error("File.gotoLine: line=" + line + " is undefined!");
		}
		else if(isNaN(line)) {
			throw new Error("File.gotoLine: line=" + line + " is not a number!");
		}
		else if(line < 1) {
			//console.warn("Can't go to line=" + line + " because it's below 1!");
			line = 1;
		}
		else if(!file.isBig && line > Math.max(file.rows.length, (file.totalRows+1))) {
			//console.warn("Can't go to line=" + line + " because it's above file.totalRows=" + file.totalRows + "");
			line = file.totalRows+1;
		}
		
		//var maxFileRow = Math.max(0, Math.max(file.rows.length, (file.totalRows+1)) - EDITOR.view.visibleRows);
		
		var fileRow = line-1;
		
		var topSpace = 1; // How many lines that should be visible above the caret
		
		if(fileRow >= file.partStartRow && (fileRow + file.partStartRow) < file.rows.length) {
			//console.log("fileRow=" + fileRow + " file.partStartRow=" + file.partStartRow + " file.rows.length=" + file.rows.length + " file.totalRows=" + file.totalRows);
			
			// We gan go to the line without loading a new part
			file.caret = file.createCaret(undefined, fileRow);
			//file.scrollTo(undefined, Math.min(maxFileRow, Math.max(0, fileRow-2)));
			//file.scrollTo(undefined, Math.max(0, fileRow-topSpace));
			file.scrollToCaret();
			
			EDITOR.fireEvent("moveCaret", [file, file.caret]); // Always fire an event when we move the file caret!
			
			EDITOR.renderNeeded();
			if(callback) callback(null);
		}
		else if(file.isBig) {
			// It's a big file and we'll have to load another part of the file ...
			var column = 0;
			var partStartRow = Math.round(fileRow - EDITOR.settings.bigFileLoadRows / 2);
			
			if(partStartRow < 0) partStartRow = 0;
			
			if(file.totalRows == 0) throw new Error("File.gotoLine: Problem in large file: file.totalRows=" + file.totalRows + " file.path=" + file.path + " file.rows.length=" + file.rows.length);
			
			file.loadFilePart(partStartRow, function placeCaretAfterLoadingPart(err) {
				
				if(err) {
					if(callback) return callback(err);
					else throw err;
				}
				
				var gridRow = fileRow - file.partStartRow; // This is the line we want to go to, translated to the new file part
				
				if(gridRow < 0 || gridRow >= file.rows.length) throw new Error("File.gotoLine: Problem in large file: gridRow=" + gridRow + " fileRow=" + fileRow + " file.partStartRow=" + file.partStartRow + " line=" + line + " file.rows.length=" + file.rows.length);
				
				file.caret = file.createCaret(undefined, gridRow); // index, row, col
				file.scrollToCaret();
				
				EDITOR.renderNeeded();
				
				if(callback) callback(null);
				
			});
		} 
		else {
			throw new Error("File.gotoLine: fileRow=" + fileRow + " >= file.rows.length=" + file.rows.length + " (line=" + line + " file.totalRows=" + file.totalRows + " file.isBig=" + file.isBig + ")");
		}
		
	}
	
	File.prototype.scrollToLine = function(line) {
		/* 
			Only scrolls on the grid. 
			Do not support large files. 
			Does not move the caret!
			
		*/
		//console.log("Scrolling to line=" + line + " ...");
		
		var file = this;
		
		if(file.isStreaming) throw new Error("Can't scroll to line in a file that is streaming!");
		
		if(line == undefined) {
			throw new Error("line=" + line + " is undefined!");
		}
		else if(isNaN(line)) {
			throw new Error("line=" + line + " is not a number!");
		}
		else if(line < 1) {
			throw new Error("Can't scroll to line=" + line + " because it's below 1! line=" + line);
		}
		else if(line > file.rows.length) {
			throw new Error("Can't scroll to line=" + line + " because it's above file.rows.length=" + file.rows.length + "");
		}
		
		//console.log("Line " + line);
		
		var maxStartRow = Math.max(0, file.rows.length - EDITOR.view.visibleRows);
		
		var startRow = line-2;
		
		if(startRow > maxStartRow) {
			startRow = maxStartRow;
		}
		
		if(startRow < 0) {
			startRow = 0;
		}
		
		file.scrollTo(undefined, startRow);
		
		//console.log("file.startRow=" + file.startRow);
		//console.log("maxStartRow=" +maxStartRow);
		
		EDITOR.renderNeeded();
	}
	
	
	File.prototype.scrollTo = function(x, y) {
		/*
			Sets the startColumn and startRow
			
			Use this function instead of modifying file.startColumn and file.startRow directly!
			
			This function is ONLY used to scroll the grid. It should NOT be used to load parts of large files. 
			Although it will automatically load "ahead" in large files. 
			
			Function parameter y is the row in the grid (not large file)
			
		*/
		
		var file = this;

		if(EDITOR.currentFile != file) {
			//console.warn( "File.scrollTo: Scrolling in a file that is not the current file! file.path=" + file.path + " EDITOR.currentFile.path=" + (EDITOR.currentFile && EDITOR.currentFile.path) );
			// If the file is not in view, just set the state.
			if( UTIL.isNumeric(x) ) file.startColumn = parseInt(x);
			if( UTIL.isNumeric(y) ) file.startRow = parseInt(y);
			return;
		}

		if(EDITOR.currentFile != file) {
			throw new Error("Scrolling in a file that is not the current file! EDITOR.currentFile.path=" + (EDITOR.currentFile && EDITOR.currentFile.path) + " file.path=" + file.path);
		}

		var startColumn = file.startColumn;
		var startRow = file.startRow;
		var scrolled = false;
		var oldPartStartRow = file.partStartRow;
		
		if((x == undefined || x == startColumn) && (y == undefined || y == startRow)) {
			//console.warn("File.scrollTo: No need to scroll! x=" + x + " y=" + y + " startRow=" + startRow + " startColumn=" + startColumn + "");
			return;
		}
		
		//console.log("File.scrollTo: scrollTo: x=" + x + " y=" + y + " file.startColumn=" + file.startColumn + " file.startRow=" + file.startRow + " file.partStartRow=" + file.partStartRow + " callsite: " + UTIL.getStack("scroll"));
		
		if(x != undefined) startColumn = parseInt(x);
		
		if(y != undefined) {
			
			y = parseInt(y);
			
			if(file.isBig && file.rows.length > 1) {
				
				// We only want to "load more" of "large files" if the caret is near the "edge"
				
				if(y < 0) throw new Error("y=" + y + " < 0");
				if(y >= file.rows.length) throw new Error("y=" + y + " >= file.rows.length=" + file.rows.length);
				
				var high = Math.min((file.rows.length - EDITOR.view.visibleRows), Math.floor(file.rows.length * .85 - EDITOR.view.visibleRows));
				var low = Math.floor(file.rows.length * .15);
				var middle = Math.floor(file.rows.length * .5);
				var moveRows = Math.floor(file.rows.length * .25);
				
				if(high < low) throw new Error("high=" + high + " < low=" + low + ". file.rows.length=" + file.rows.length + " path=" + file.path);
				
				//console.log(UTIL.getStack("scrollTo"));
				
				//console.log("File.scrollTo: Scrolling in big file: file.isStreaming=" + file.isStreaming + " file.totalRows=" + file.totalRows + " file.startRow=" + file.startRow + " file.partStartRow=" + file.partStartRow + " y=" + y + " high=" + high + " low=" + low + " middle=" + middle);
				
				if(file.isStreaming) {
					console.warn("File.scrollTo: Scrolling while the file is streaming ...");
				}
				else if(y > high && !file.tail) {
					file.loadFilePart(file.partStartRow + moveRows, streamLoaded);
					return;
				}
				else if(y < low && !file.head) {
					file.loadFilePart(Math.max(0, file.partStartRow - moveRows), streamLoaded);
					return;
				}
			}
			
			// Allow user to scroll so that the last line appears at the middle, but not so that the text get invisible
			var maxY = Math.floor(file.rows.length - EDITOR.view.visibleRows / 2);
			if(file.disallowScrollingBeyondEof) {
				var maxY = Math.floor(file.rows.length - EDITOR.view.visibleRows);
			}
			
			startRow = Math.min(y, maxY);
			
			if(startRow < 0) {
				//console.warn("File.scrollTo: y=" + y + " maxY=" + maxY + " file.rows.length=" + file.rows.length);
				startRow = 0;
			}
		}
		
		doTheScrolling(false);
		
		function doTheScrolling(scrolled) {
			
			//console.log("File.scrollTo: Doing the scrolling ... file.startRow=" + file.startRow + " startRow=" + startRow + " file.startColumn=" + file.startColumn + " startColumn=" + startColumn);
			
			if(file.startColumn != startColumn || file.startRow != startRow) {
				file.startColumn = startColumn;
				file.startRow = startRow;
				scrolled = true;
			}
			
			/*
				if(file.startRow > maxY) {
				console.warn("File.scrollTo: Attempted to scroll below visible veiw");
				file.startRow = maxY;
				scrolled = true;
				}
				
				if(file.startRow < 0) {
				console.warn("File.scrollTo: We can not scroll up higher then the first row."); // But we can increase the top margin!? erm noo
				file.startRow = 0;
				scrolled = true;
				}

			*/
			
			// Update endingcolumn and render?
			
			var newEndingColumnValue = (file.startColumn + EDITOR.view.visibleColumns)
			if(EDITOR.view.endingColumn != newEndingColumnValue) {
				
				if( (file.startColumn + EDITOR.view.visibleColumns) != newEndingColumnValue ) {
					throw new Error("This should never throw! newEndingColumnValue=" + newEndingColumnValue + " file.startColumn=" + file.startColumn + " EDITOR.view.visibleColumns=" + EDITOR.view.visibleColumns + " EDITOR.view.endingColumn=" + EDITOR.view.endingColumn);
				}

				/*
					Error: Scroll bug: EDITOR.view.endingColumn=211 new value for EDITOR.view.endingColumn 203 but EDITOR.view.visibleColumns=203 EDITOR.currentFile.startColumn =8 (code=undefined)
				*/

				//console.log("File.scrollTo: Going to set newEndingColumnValue=" + newEndingColumnValue + " file.startColumn=" + file.startColumn + " EDITOR.view.visibleColumns=" + EDITOR.view.visibleColumns + " EDITOR.view.endingColumn=" + EDITOR.view.endingColumn + " file.path=" + file.path + " EDITOR.currentFile.path=" + EDITOR.currentFile.path + " file.isBig=" + file.isBig );

				EDITOR.view.endingColumn = newEndingColumnValue;
				scrolled = true;
			}
			
			//console.log("File.scrollTo: scrolled=" + scrolled + " file.startColumn=" + file.startColumn + " file.startRow=" + file.startRow);
			
			if(scrolled) EDITOR.renderNeeded();
			
		}
		
		function streamLoaded() {
			// Adjust position
			
			var diff = oldPartStartRow - file.partStartRow;
			
			//console.log("File.scrollTo: streamLoaded scroll y=" + y + " file.partStartRow=" + file.partStartRow + " oldPartStartRow=" + oldPartStartRow + " diff=" + diff + " file.startRow=" + file.startRow);
			
			y = y + diff;
			
			//if(diff < 0) {console.log("File.scrollTo: We scrolled up y--");y--;}
			
			
			//console.log("y=" + y + " low=" + low + " diff=" + diff);
			
			if(y < low) console.warn("File.scrollTo: You are scrolling too fast ... Or Increase EDITOR.settings.bigFileLoadRows=" + EDITOR.settings.bigFileLoadRows + " to at least " + ( EDITOR.settings.bigFileLoadRows + (low-y) )  );
			
			// Allow user to scroll so that the last line appears at the middle, but not so that the text get invisible
			var maxY = Math.floor(file.rows.length - EDITOR.view.visibleRows / 2);
			
			startRow = Math.max(Math.min(y, maxY), 0);
			
			//console.log("File.scrollTo: startRow=" + startRow + " maxY=" + maxY);
			
			doTheScrolling(true);
			
		}
	}
	
	File.prototype.scroll = function(deltaX, deltaY) {
		/*
			Adds to the current scroll possition.
			
			Use this function instead of modifying file.startColumn and file.startRow directly!
			
			This function only scrolls on the grid!
			
		*/
		var file = this;
		
		if(deltaX == undefined) deltaX = 0;
		if(deltaY == undefined) deltaY = 0;
		
		file.scrollTo(file.startColumn + deltaX, file.startRow + deltaY);
	}
	
	
	File.prototype.getWordOnCaret = function(caret, callback) {
		// to be deprecated. Use wordAtCaret instead!
		
		var file = this;
		
		if(callback === undefined) {
			throw new Error("Expected a callback function!");
			return;
		}
		
		if(caret === undefined) caret = file.caret;
		
		var word = "";
		var char = "";
		
		
		// First go left, and break on non-letter
		for(var i=caret.index-1; i>-1; i--) {
			char = file.text.charAt(i);
			
			if(isLetter(char)) {
				word = char + word; 
			}
			else {
				break;
			}
		}
		var start = i+1;
		
		// Then go right, and break on non-letter
		for(var i=caret.index; i<file.text.length; i++) {
			char = file.text.charAt(i);
			
			if(isLetter(char)) {
				word = word + char; 
			}
			else {
				break;
			}
		}
		var end = i-1;
		
		/*
			console.log("start=" + start + "=" + file.text.charAt(start));
			console.log("end=" + end + "=" + file.text.charAt(end));
		*/
		
		callback(word, start, end);
		
		function isLetter(char) {
			var wordDelimiters = " .,[]()=:\"<>/{}\t\n\r!*-+;_";
			return wordDelimiters.indexOf(char) == -1;
		}
		
	}
	
	File.prototype.wordAtCaret = function(caret, wordDelimiters) {
		// Returns {word: wholeWord, left: leftSide, right: rightSide} at caret
		var file = this;
		
		if(caret === undefined) caret = file.caret;
		else if(caret == null || typeof caret != "object") throw new Error("First argument to file.wordAtCaret: caret=" + caret + " need to be a file caret. Or undefined to use the file caret.");
		else if(typeof caret.index != "number") throw new Error("First argument to file.wordAtCaret: caret=" + caret + " doesn't appear to be a file caret!");
		
		if(wordDelimiters === undefined) wordDelimiters = " .,[]()=:\"<>/{}\t\n\r!*-+;_";
		
		var word = "";
		var char = "";
		
		// First go left, and break on non-letter
		for(var i=caret.index-1; i>-1; i--) {
			char = file.text.charAt(i);
			
			if(wordDelimiters.indexOf(char) == -1) {
				word = char + word;
			}
			else {
				break;
			}
		}
		var leftSide = file.text.substring(i+1, caret.index);
		var start = i+1;
		
		// Then go right, and break on non-letter
		for(var i=caret.index; i<file.text.length; i++) {
			char = file.text.charAt(i);
			
			if(wordDelimiters.indexOf(char) == -1) {
				word = word + char;
			}
			else {
				break;
			}
		}
		var rightSide = file.text.substring(caret.index, i);
		var end = i-1;
		
		/*
			console.log("start=" + start + "=" + file.text.charAt(start));
			console.log("end=" + end + "=" + file.text.charAt(end));
		*/
		
		return {word: word, left: leftSide, right: rightSide, start: start, end: end};
		
	}
	
	File.prototype.rowVisible = function (gridRow) {
		var file = this;
		
		// Is the row visible?
		var startRow = file.startRow;
		var endRow = Math.min(file.rows.length, file.startRow+EDITOR.view.visibleRows);
		
		return !(gridRow < startRow || gridRow > endRow);
	}
	
	File.prototype.loadFilePart = function loadFilePart(partStartRow, callback) {
		var file = this;
		
		/*
			if(this.loadFilePartDialog && this.loadFilePartDialog.isOpen()) {
			var error = new Error("File.loadFilePart: Waiting for user dialog to choose if to save the current buffer/chunk or abort ...");
			if(callback) callback(error);
			else console.warn(error);
			return;
			}
		*/
		
		if(!file.isSaved && file.totalRows != -1) {
			var yes = "Save now";
			var no = "Abort";
			if(this.loadFilePartDialog) this.loadFilePartDialog.close();
			this.loadFilePartDialog = confirmBox("Current chunk/buffer need to be saved before loading a new one!", [yes, no], function(answer) {
				if(answer == yes) {
					EDITOR.saveFile(file, function(err) {
						if(err) {
							if(callback) return callback(err);
							else throw err;
						}
						file.loadFilePart(partStartRow, callback);
					});
				}
				else {
					var error = new Error("File.loadFilePart: Aborted by user because unsaved changes.");
					if(callback) callback(error);
					else console.warn(error.message);
				}
			});
			return;
		}
		
		if(partStartRow == undefined) partStartRow = 0;
		
		if(partStartRow < 0) throw new Error("File.loadFilePart: Can not begin stream in negative row:" + partStartRow);
		
		if(file.totalRows != -1) {
			if(partStartRow >= file.totalRows) {
				throw new Error("File.loadFilePart: Can not begin stream in above file.totalRows=" + file.totalRows + " (partStartRow=" + partStartRow + ")");
			}
		}
		
		//if(callback == undefined) console.warn("File.loadFilePart: loadFilePart with no callback!");
		
		var endRow = partStartRow + EDITOR.settings.bigFileLoadRows;
		
		//alertBox("File.loadFilePart: file.rows.length=" + file.rows.length + " file.path=" + file.path);
		
		CLIENT.cmd("readLines", {path: file.path, start: partStartRow+1, end: endRow+1, lineBreak: file.rows.length > 1 && file.lineBreak, max: EDITOR.settings.bigFileLoadRows}, function readLines(err, resp) {
			
			if(err) {
				if(callback) callback(err);
				else alertBox("Unable to load file part: " + err.message);
			}
			else {
				
				// resp: {path, lines, end, totalLines, lineBreak?}
				
				if(resp.lineBreak) file.lineBreak = resp.lineBreak;
				file.text = resp.lines.join(file.lineBreak);
				
				var endReached = resp.end == resp.totalLines;
				
				
				file.indentation = UTIL.determineIndentationConvention(file.text, file.lineBreak);
				
				file.selected.length = 0;
				file.highlighted.length = 0;
				file.styles = {};
				file.createRows();
				
				//console.log("File.loadFilePart: Loaded " + file.rows.length + " rows! EDITOR.settings.bigFileLoadRows=" + EDITOR.settings.bigFileLoadRows);
				
				//console.log("File.loadFilePart: Fixing caret ... ");
				//console.log("File.loadFilePart: file.caret.row=" + file.caret.row + " ");
				
				var diff = (file.partStartRow - partStartRow);
				
				//console.log("File.loadFilePart: diff=" + diff);
				
				// Move the caret to the same position it was on
				file.caret.row += diff;
				//console.log("File.loadFilePart: Placed it at file.caret.row=" + file.caret.row + " ");
				
				if(file.caret.row < 0) {
					// Place the caret at the top
					//console.log("File.loadFilePart: Place the caret at the top");
					file.caret.row = 0;
					file.caret.col = 0;
					
					
					if(file.rowLength(0) > 0) {
						file.caret.eol = false;
						file.caret.eof = false;
					}
					else {
						file.caret.eol = true;
						if(file.caret.row == (file.rows.length-1)) {
							file.caret.eof = true;
						}
						else {
							file.caret.eof = false;
						}
					}
					
				}
				else if(file.caret.row >= (file.rows.length)) {
					// Place the caret at EOF
					//console.log("File.loadFilePart: Place the caret at EOF");
					file.caret.row = file.rows.length-1;
					file.caret.col = file.rowLength(file.rows.length-1) -1;
					file.caret.eol = true;
					file.caret.eof = true;
				}
				
				file.fixCaret();
				
				//console.log("File.loadFilePart: After fixing caret: file.caret.row=" + file.caret.row + " ");
				
				file.partStartRow = partStartRow;
				
				if(endReached) {
					file.tail = true;
					file.head = false;
				}
				else if(partStartRow == 0) {
					file.head = true;
					file.tail = false;
				}
				else {
					file.head = false;
					file.tail = false;
				}
				
				//console.log("File.loadFilePart: file.totalRows=" + file.totalRows);
				var totalLineBreaks = resp.totalLines-1;
				file.totalRows = totalLineBreaks;
				
				if(callback) callback(null);
			
			}
		});
		}
	
	

	File.prototype.setIndentationCharacters = function(row, characters) {
		// Replaces the hidden indentation on a row. Does not call change event listeners!
		var file = this;
		assertRow(file, row);

		var r = file.rows[row];
		var lineStart = r.startIndex - r.indentationLength;
		var diff = characters.length - r.indentationLength;

		spliceText(file, lineStart, r.indentationLength, "");
		spliceText(file, lineStart, 0, characters);
		r.indentationLength = characters.length;
		r.startIndex = lineStart + characters.length;

		if(file.caret.row >= row) file.caret.index += diff;
	}

	File.prototype.fixIndentation = function fixIndentation(indentationCharacters) {
		var file = this;
		var text = file.text;
		var rows = file.rows;

		if(!indentationCharacters) indentationCharacters = file.indentation;

		var parts = [];
		var copiedTo = 0;

		for(var row=0; row<rows.length; row++) {
			var shouldHave = "";
			for(var i=0; i<rows[row].indentation; i++) shouldHave += indentationCharacters;

			if(shouldHave != file.indentationCharactersOnRow(row)) {
				parts.push(text.substring(copiedTo, rows[row].startIndex - rows[row].indentationLength), shouldHave);
				copiedTo = rows[row].startIndex;
			}
		}
		parts.push(text.substring(copiedTo));

		file.reload(parts.join(""));
	}
	
	
	// Private functions ...
	

	function assertRow(file, row) {
		if(!(row >= 0 && row < file.rows.length)) throw new Error("row=" + row + " outside file.rows.length=" + file.rows.length + " file.path=" + file.path);
	}

	function countIndentation(file, text, start) {
		// Number of characters that should be hidden on a line starting at start
		if(!file.fullAutoIndentation) return 0;
		var i = start;
		var char = text.charAt(i);
		while(char == "\t" || char == " ") char = text.charAt(++i);
		return i - start;
	}

	function lineRowFromIndex(file, index) {
		// The row of the line (including hidden indentation and line break) that index is on. Binary search!
		var rows = file.rows;
		var low = 0;
		var high = rows.length-1;
		while(low < high) {
			var middle = (low + high + 1) >> 1;
			if(rows[middle].startIndex - rows[middle].indentationLength <= index) low = middle;
			else high = middle - 1;
		}
		return low;
	}

	function spliceText(file, index, removeLength, insert) {
		// The only function (with createRows) that changes file.text and file.rows
		var rows = file.rows;
		var rowNr = lineRowFromIndex(file, index);
		var row = rows[rowNr];
		var lineStart = row.startIndex - row.indentationLength;

		if(removeLength > 0) {
			var end = index + removeLength;
			var endRowNr = lineRowFromIndex(file, end);
			var endRow = rows[endRowNr];

			if(rowNr == endRowNr && end <= row.startIndex) row.indentationLength -= removeLength;
			else if(index == lineStart && endRowNr > rowNr && end <= endRow.startIndex) {
				// The end row moves up and keeps its indentation
				row.indentationLength = endRow.startIndex - end;
				row.indentation = endRow.indentation;
			}
			else if(index < row.startIndex) row.indentationLength = index - lineStart;
		}
		else {
			var endRowNr = rowNr;
			if(index < row.startIndex) row.indentationLength = index - lineStart;
		}
		row.startIndex = lineStart + row.indentationLength;

		// Change the text
		if(removeLength == 0 && index == file.text.length) file.text += insert;
		else file.text = file.text.substring(0, index) + insert + file.text.substring(index + removeLength);

		if(endRowNr > rowNr) rows.splice(rowNr+1, endRowNr - rowNr);

		var diff = insert.length - removeLength;
		for(var i=rowNr+1; i<rows.length; i++) rows[i].startIndex += diff;

		var lbChar = file.lineBreak.charAt(file.lineBreak.length-1);
		var lb = insert.indexOf(lbChar);
		if(lb != -1) {
			var newRows = [rowNr+1, 0];
			while(lb != -1) {
				var start = lb + 1;
				lb = insert.indexOf(lbChar, start);
				var segment = insert.substring(start, lb == -1 ? insert.length : lb);
				var hidden = countIndentation(file, segment, 0);
				newRows.push({startIndex: index + start + hidden, indentationLength: hidden, indentation: 0, owned: true});
			}
			if(newRows.length > 10000) file.rows = rows.slice(0, rowNr+1).concat(newRows.slice(2), rows.slice(rowNr+1)); // Too many arguments for splice
			else rows.splice.apply(rows, newRows);
		}

		// Selection, highlights and styles follow the text
		shiftRanges(file.selected, index, removeLength, insert.length);
		shiftRanges(file.highlighted, index, removeLength, insert.length);
		for(var name in file.styles) shiftRanges(file.styles[name], index, removeLength, insert.length);
	}

	function appendText(file, text) {
		// Adds text at EOF and moves the caret if it was at EOF
		spliceText(file, file.text.length, 0, text);

		var caret = file.caret;
		if(caret.eof) {
			caret.index = file.text.length;
			caret.row = file.rows.length - 1;
			caret.col = file.rowLength(caret.row);
			file.checkCaret();
			file.scrollToCaret();
		}
	}

	function sanitizeRows(file, text) {
		// Remove CR and LF that are not part of the line breaks used in the file
		var rows = text.split(file.lineBreak);
		for(var i=0; i<rows.length; i++) rows[i] = rows[i].replace(/\n|\r/g, "");
		return rows.join(file.lineBreak);
	}

	// Ranges are lists of {start, end, value} sorted by start, not overlapping. end is inclusive

	function firstRangeEndingAt(ranges, index) {
		// Position of the first range with end >= index
		var low = 0;
		var high = ranges.length;
		while(low < high) {
			var middle = (low + high) >> 1;
			if(ranges[middle].end < index) low = middle + 1;
			else high = middle;
		}
		return low;
	}

	function findRange(ranges, index) {
		var range = ranges[firstRangeEndingAt(ranges, index)];
		return (range && range.start <= index) ? range : null;
	}

	function cutRange(ranges, start, end) {
		// Removes start to end. Returns the parts that where removed
		var first = firstRangeEndingAt(ranges, start);
		var last = first;
		var removed = [];
		var keep = [];
		while(last < ranges.length && ranges[last].start <= end) {
			var range = ranges[last++];
			removed.push({start: Math.max(range.start, start), end: Math.min(range.end, end), value: range.value});
			if(range.start < start) keep.push({start: range.start, end: start-1, value: range.value});
			if(range.end > end) keep.push({start: end+1, end: range.end, value: range.value});
		}
		if(last > first) Array.prototype.splice.apply(ranges, [first, last-first].concat(keep));
		return removed;
	}

	function addRange(ranges, start, end, value, merge) {
		cutRange(ranges, start, end);
		var i = firstRangeEndingAt(ranges, start);
		var range = {start: start, end: end, value: value};
		ranges.splice(i, 0, range);
		if(merge) {
			if(ranges[i+1] && ranges[i+1].start == end+1) range.end = ranges.splice(i+1, 1)[0].end;
			if(i > 0 && ranges[i-1].end == start-1) ranges[i-1].end = ranges.splice(i, 1)[0].end;
		}
	}

	function shiftRanges(ranges, index, removeLength, insertLength) {
		if(ranges.length == 0) return;
		var removeEnd = index + removeLength;
		var i = firstRangeEndingAt(ranges, index);
		var keep = i;
		for(; i<ranges.length; i++) {
			var range = ranges[i];
			if(removeLength > 0) {
				if(range.start >= removeEnd) range.start -= removeLength;
				else if(range.start > index) range.start = index;
				if(range.end >= removeEnd) range.end -= removeLength;
				else range.end = index - 1;
			}
			if(insertLength > 0) {
				if(range.start >= index) range.start += insertLength;
				if(range.end >= index) range.end += insertLength;
			}
			if(range.end >= range.start) ranges[keep++] = range;
		}
		ranges.length = keep;
	}

	function applyStyle(renderRow, name, ranges) {
		var rowEnd = renderRow.startIndex + renderRow.length - 1;
		for(var i=firstRangeEndingAt(ranges, renderRow.startIndex); i<ranges.length && ranges[i].start <= rowEnd; i++) {
			var from = Math.max(ranges[i].start, renderRow.startIndex);
			var to = Math.min(ranges[i].end, rowEnd);
			for(var index=from; index<=to; index++) renderRow[name][index - renderRow.startIndex] = ranges[i].value;
		}
	}

	function selectableRange(file, start, end) {
		// Line breaks and hidden indentation can not be at the edges of a selection
		if(start == undefined) return null;
		if(end == undefined) end = start;
		if(start > end) {
			var tmp = start;
			start = end;
			end = tmp;
		}
		if(start < 0) start = 0;
		if(end >= file.text.length) end = file.text.length-1;

		while(start <= end && !isSelectable(start)) start++;
		while(end >= start && !isSelectable(end)) end--;

		return start <= end ? {start: start, end: end} : null;

		function isSelectable(index) {
			var char = file.text.charAt(index);
			if(char == "\n" || char == "\r") return false;
			return index >= file.rows[lineRowFromIndex(file, index)].startIndex;
		}
	}

	function selectionChanged(file) {
		file.checkSelection();

		if(EDITOR.eventListeners.select.length > 0) {
			EDITOR.fireEvent("select", [ file, file.selected.map(function copyRange(range) {return {start: range.start, end: range.end}}) ]);
		}

		EDITOR.renderNeeded();
	}

	function moveCaretVertically(file, caret, row) {
		// Keep the caret at the same screen column
		var fromRow = caret.row;
		var walker = EDITOR.textWalker(file.rowText(fromRow, false), caret.col);
		while( !walker.done) walker.next();
		var width = walker.totalWidth;
		if(!caret.eol) width -= walker.charWidth;
		width += (file.rows[fromRow].indentation - file.rows[row].indentation) * EDITOR.settings.tabSpace;

		var text = file.rowText(row, false);
		walker = EDITOR.textWalker(text);
		while(!walker.done && walker.totalWidth <= width) walker.next();

		var col = walker.col;
		if(walker.totalWidth <= width && walker.done) col += walker.charCodePoints; // Step to EOL

		caret.row = row;
		caret.col = Math.max(0, Math.min(col, text.length));
		caret.eol = (caret.col == text.length);
		caret.index = file.rows[row].startIndex + caret.col;
	}

	File.prototype.rowFromIndex = function rowFromIndex(index) {
		/*
			Returns {row, col}, or {row, indentChar} if index is in the hidden indentation,
			or {row, lbChar} if index is at the line break (or end of file)
		*/
		var file = this;
		var row = lineRowFromIndex(file, index);
		var start = file.rows[row].startIndex;

		if(index < start) return {row: row, indentChar: start - index};

		var end = file.rowEnd(row);
		if(index >= end) return {row: row, lbChar: end - index};

		return {row: row, col: index - start};
	}

	File.prototype.rowIndentationLevel = function getRowIndentation(row) {
		// Returns the level of indentation on a row, for both code and plain text
		var file = this;

		if(row == undefined) row = file.caret.row;

		if(file.fullAutoIndentation) return file.rows[row].indentation;

		return Math.floor(file.whiteSpaceOnRow(row).length / file.indentation.length);
	}

	File.prototype.rowIsEmpty = function rowIsEmpty(row) {
		var file = this;

		if(row == undefined) row = file.caret.row;

		return file.rowLength(row) == 0;
	}

	File.prototype.measureText = function measureText(row, endCol, includeEndCol) {
		// Returns the total monospace (glyph) width from first column until and including endCol
		if(typeof row != "number") throw new Error("measureText: First argument row=" + row + " should be a number!");
		var file = this;

		var walker = EDITOR.textWalker(file.rowText(row, false), endCol);
		while(!walker.done) walker.next();

		var totalWidth = walker.totalWidth;

		if(includeEndCol === false) totalWidth -= walker.charWidth;

		return totalWidth;
	}

	File.prototype.canvasPosition = function(row, col) {
		var file = this;
		// Returns the x and y coordinate for a column

		var columns = file.measureText(row, col, false);

		var indentationWidth = file.rows[row].indentation * EDITOR.settings.tabSpace;
		var x = EDITOR.settings.leftMargin + (columns + indentationWidth - file.startColumn) * EDITOR.settings.gridWidth;
		var y = EDITOR.settings.topMargin + (row-file.startRow) * EDITOR.settings.gridHeight;

		return {x: x, y: y};
	}

	File.prototype.getCharacterAt = function getCharacterAt(caretOrIndex) {
		var file = this;
		var index = caretOrIndex.index || caretOrIndex || file.caret.index;
		var r = file.rowFromIndex(index);

		if(r.indentChar) return r.indentChar;
		if(r.lbChar) return r.lbChar;

		var walker = EDITOR.textWalker(file.rowText(r.row, false), r.col, r.col);
		walker.next();

		return walker.char;
	}

})();

