(function() {
	"use strict";
	
	// todo: Make into a plugin!
	
	var footer, div, regexOption, subfolderOption, inputInDir, inputFileFilter, optionCaseSensitive;
	
	var inputFind;
	
	var inputFindGotFocus = false;
	
	var divVisible = false; 
	
	// It's a good idea to have a limit for example if we accidently saarch for spaces
	var searchMaxFiles = 100000;
	var maxTotalMatches = 500;
	
	var defaultSearchTerm = "";
	var defaultSearchFilter = "\.js$|\.htm$|\.html$|\.css$";
	var searchReportCounter = 0;
	var linePadSpace = 6;
	var filesMatched = {};
	var lastRowNr = -1;
	var progressBar;
	var winMenuFindInFiles;
	
	var reFifLine = /Line\s*?(\d*):/;
	
	var mouseMoveEventRegistered = false;
	
	var _findReplace;


	EDITOR.plugin({
		desc: "Find and replace in files",
		load: findReplaceInFiles_load,
		unload: findReplaceInFiles_unload
	});


	function findReplaceInFiles_load() {
		var keyF = 70;
		var keyEnter = 13;
		var keyEscape = 27;

		// Pressing Ctrl + shift + F should hide or show the search window
		EDITOR.bindKey({desc: S("find_in_files"), charCode: keyF, combo: SHIFT + CTRL, fun: findInFiles}); // Ctrl + Shift + F

		if(CHROMEBOOK) {
			EDITOR.bindKey({desc: S("find_in_files"), key: "Meta", combo: CTRL+SHIFT, fun: findInFilesViaChromebookSearch});
		}

		EDITOR.bindKey({desc: S("hide_find_in_files_widget"), charCode: keyEscape, fun: hideFindInFilesGui});

		winMenuFindInFiles = EDITOR.windowMenu.add(S("find_in_files"), [S("File"), 8], findInFiles);

		EDITOR.registerAltKey({char: "f", alt:2, label: S("search"), fun: findInFiles});

		// Point variables to the document object model
		footer = document.getElementById("footer");

		//buildDiv();

		EDITOR.on("dblclick", fifdblclick);
		EDITOR.on("findInFiles", findInFilesTool);
		EDITOR.on("fileShow", fiffileshow);
	}

	function findReplaceInFiles_unload() {
	
		EDITOR.unbindKey(findInFiles);
		EDITOR.unbindKey(findInFilesViaChromebookSearch);
		EDITOR.unbindKey(hideFindInFilesGui);

		EDITOR.windowMenu.remove(winMenuFindInFiles);

		EDITOR.unregisterAltKey(findInFiles);

		EDITOR.removeEvent("dblclick", fifdblclick);
		EDITOR.removeEvent("findInFiles", findInFilesTool);
		EDITOR.removeEvent("fileShow", fiffileshow);

		_findReplace = undefined;

	}

	
	function foundInFile(json) {
		
		//console.log("foundInFile!!");
		//console.log(json);
		
		var fileId = json.id;
		
		if(!progressBar) {
			// Probably a collaborator (editor opened elsewhere that did the search)
			searchReportCounter = fileId; // Keep this synced cross all collaborators to avoid filename conflicts
			return;
		}

		var filePath = searchReportFileName(fileId);
		var file;
		
		if(EDITOR.files.hasOwnProperty(filePath)) {
			file = EDITOR.files[filePath];
			append(file);
		}
		else {
			//console.log("Creating search report file: " + filePath + " fileId=" + fileId);
			EDITOR.openFile(filePath, "", function(err, file) {
				
				//console.log("Search report file creted: " + file.path + " fileId=" + fileId);
				
				if(err) throw err;
				
				append(file);
				
			});
		}
		
		function append(reportFile) {
			
			//console.log("Appending to search report file: " + reportFile.path + " grid.length=" + reportFile.rows.length + " text.length=" + reportFile.text.length + " fileId=" + fileId + " json.lineNr=" + json.lineNr);
			
			// Make sure the second line of the report file has the regexp meta
			// Even if there's only one row, grid length is 1
			if(reportFile.rows.length <= 1) {
				if(reportFile.text.trim() == "") reportFile.writeLine("Find in File(s) Report");
				reportFile.writeLine("RegExp: " + json.regExp);
			}
			else {
				var secondLineOfReportFile = reportFile.rowText(1);
				if(secondLineOfReportFile.slice(0, 8) != "RegExp: ") reportFile.insertTextRow("RegExp: " + json.regExp, 1);
			}
			
			if(!filesMatched.hasOwnProperty(fileId)) filesMatched[fileId] = [];
			
			var matchFound = (filesMatched[fileId].indexOf(json.file) != -1)
			
			if(!matchFound) {
				reportFile.writeLineBreak();
				reportFile.writeLineBreak();
				reportFile.write(json.file);
				reportFile.writeLineBreak();
				reportFile.write(underline(json.file));
				reportFile.writeLineBreak();
				
				filesMatched[fileId].push(json.file);
				
				if(json.replaceWith) {
					// Do the replace operation on the file if it's open
					if(EDITOR.files.hasOwnProperty(json.file)) {
						EDITOR.files[json.file].reload(EDITOR.files[json.file].text.replace(regExpFromString(json.regExp), json.replaceWith));
					}
					
				}
			}
			
			var rowNr = json.lineNr-1;
			
			//console.log("foundInFile!!");
			//console.log(json);
			
			// if the row is the same as last row, the line will be ignored (because it would look the same)
			if(rowNr != lastRowNr) {
				// Print all content of that line
				reportFile.write( linePad(json.lineNr) + json.lineText );
				
				if(json.replaceWith) {
					var replacedLineText = json.lineText.replace(regExpFromString(json.regExp), json.replaceWith);
					if(replacedLineText != json.lineText) reportFile.write( " => " + replacedLineText );
				}
				
				reportFile.writeLineBreak();
			}
			
			EDITOR.renderNeeded();
			
			lastRowNr = rowNr;
			
			matchFound = true;
			
			
		}
	}
	
	function regExpFromString(regExpString) {
		var flags = regExpString.replace(/.*\/([gimy]*)$/, '$1');
		var pattern = regExpString.replace(new RegExp('^/(.*?)/'+flags+'$'), '$1');
		
		//var regex = new RegExp(pattern, flags);
		//var regex = new RegExp(regExpString);
		
		var match = regExpString.match(new RegExp('^/(.*?)/([gimy]*)$'));
		
		//console.log("regExpFromString match=" + JSON.stringify(match));
		
		return new RegExp(match[1], match[2]);
	}
	
	function isSearchReport(file) {
		
		if(!file) return false;
		
		var text = file.text;
		
		if(text == undefined) return false;
		
		if(file.rows.length < 2) return false;
		
		if(file.rowText(1).slice(0,8) != "RegExp: ") {
			//console.log("isSearchReport: Second line does not start with RegExp: ");
			return false;
		}
		
		if(text.search(/Line\s*?\d*:/) == -1) {
			//console.log("isSearchReport: Text does not contain Line ddd ");
			return false;
		}
		
		if(text.search(/^-*$/m) == -1) {
			//console.log("isSearchReport: Text does not contain -------- ");
			return false;
		}
		
		return true;
	}
	
	function fifmousemove(mouseX, mouseY, target, mouseMoveEvent) {
		var file = EDITOR.currentFile;
		
		// Prevent this from running in files that are not search reports!
		if(!isSearchReport(file)) throw new Error("file.path=" + file.path + " is not a search report! This mousemove event should only be triggered on search reports! mouseMoveEventRegistered=" + mouseMoveEventRegistered);
		
		var caret = EDITOR.mousePositionToCaret(mouseX, mouseY);
		var row = caret.row;
		var rowText = file.rowText(row);
		
		var matchFifLine = rowText.match(reFifLine);
		
		//console.log("fifmousemove: caret.row=" + caret.row + " rowText=" + rowText + " matchFifLine=" + matchFifLine);
		
		if(matchFifLine && matchFifLine.length == 2) {
			// Indicate that the line can be clicked
			EDITOR.canvas.style.cursor = 'default';
			var lineNr = matchFifLine[1];
			// Get the file path
			
			while(row > 0 && file.charAt(row, 0) != "-") row--; // Search up for a row that starts with "--------" (below a path)
			var path = file.rowText(row-1);
			EDITOR.canvas.title = "Double click to go to line " + lineNr + " in " + path;
		}
		else {
			EDITOR.canvas.style.cursor = 'text';
			EDITOR.canvas.title = "";
		}
		
	}
	
	function fiffileshow(file) {
		
		if(isSearchReport(file)) {
// Prevent adding another mouseMove listener when we go from one search report to another search report
			if(!mouseMoveEventRegistered) {
EDITOR.on("mouseMove", fifmousemove);
				mouseMoveEventRegistered = true;
			}
		}
		else {
			if(mouseMoveEventRegistered) {
				EDITOR.canvas.style.cursor = 'text';
				EDITOR.canvas.title = "";
				EDITOR.removeEvent("mouseMove", fifmousemove);
			mouseMoveEventRegistered = false;
			}
		}
	}
	
	function fifdblclick(mouseX, mouseY, caret, button, target, keyboardCombo) {
		var file = EDITOR.currentFile;
		
		if(isSearchReport(file) && caret) {
			
			// Get the line number
			var clickedRowText = file.rowText(caret.row);
			
			var arr = clickedRowText.match(reFifLine);
			
			if(arr == null) {
				//console.warn("Doesn't seem to be a line: " + clickedRowText);
				return;
			}
			else if(arr.length != 2) throw new Error("arr.length=" + arr.length + " arr=" + JSON.stringify(arr) + "\nPattern doesn't match. Did you change how the line number is formatted?\nOr did the JavaScript engine update!? (then go write an angry message on the ECMAScript mailing list for changing the spec.)");
			
			var lineNr = arr[1]; // The part captured by the group (parenthesis)
			
			
			//clickedRowText = clickedRowText.substring(clickedRowText.indexOf(":")); // Remove the line part
			
			
			// Get the file path
			var row = caret.row;
			while(row > 0 && file.charAt(row, 0) != "-") row--; // Search up for a row that starts with "--------" (below a path)
			var path = file.rowText(row-1);
			
			// Find the search string (to be highlighted when/if the files is opened)
			var firstRowText = file.rowText(0);
			var secondRowText = file.rowText(1);
			
			var matchSearchString = secondRowText.match(/RegExp: (.*)/);
			
			if(!matchSearchString) {
				//console.warn("Could not find the search string that was used!");
			return;
			}
			
			var regExpString = matchSearchString[1];
			
			//console.log("regExpString=" + regExpString);
			
			
			// Create a regEx to find the word(s) to highlight
			var flags = regExpString.replace(/.*\/([gimy]*)$/, '$1');
			var pattern = regExpString.replace(new RegExp('^/(.*?)/'+flags+'$'), '$1');
			
			//var regex = new RegExp(pattern, flags);
			//var regex = new RegExp(regExpString);
			
			var match = regExpString.match(new RegExp('^/(.*?)/([gimy]*)$'));
			// sanity check here
			
			//console.log("match=" + JSON.stringify(match));
			
			var regex = new RegExp(match[1], match[2]);
			
			//console.log("regex=" + regex);
			
			//console.log("flags=" + flags);
			//console.log("pattern=" + pattern);
			//console.log("regex.flags=" + regex.flags);
			//console.log("regex.source=" + regex.source);
			
			// Open the file, then go to the line, and highlight the search word
			
			//console.log("line=" + lineNr);
			//console.log("path=" + path);
			
			EDITOR.openFile(path, undefined, function highlightGoto(err, file) {
				if(err) return alertBox("Failed to open file. Maybe it has moved?\npath=\n" + path + "\nError: " + err.message);
				
				//console.log("file opened=" + file.path);
				
				// Scroll to and place the caret on the line
				file.gotoLine(lineNr, function afterScrolled() {
					
					//console.log("scrolled to the right place!?")
					
					// Find all matches in the whole file (can be many!)
					var result;
					var words = [];
					while ((result = regex.exec(file.text)) !== null) { // Find the word(s)
						if(words.indexOf(result[0]) == -1) words.push(result[0]); 
					}
					
					// Highlight the matched words
					//console.log("words=" + words);
					//console.log("regex flags=" + regex.flags + " source=" + regex.source);
					for(var i=0; i<words.length; i++) {
						file.highlightText(words[i]);						
					}
					
					
				});
				
				
			});
			
			
		}
		//else console.log("File is not a search report!");
		
	}
	
	
	function show_find_in_files() {
		if(!divVisible) {
			var footerHeight = parseInt(footer.style.height);
			var heightNeeded = 120;
			
			//if(!div) buildDiv();
			buildDiv(); // Always build!
			
			
			div.style.display="block";
			//footer.style.display = "table-cell";
			
			if(footerHeight < heightNeeded) {
				footer.style.height = footerHeight + heightNeeded + "px";
				EDITOR.resizeNeeded();
			}
			
			// Remove focus from the editor when bringing up the search box.
			var file = EDITOR.currentFile;
			if(file) {
				EDITOR.input = false;
			}
			
			//console.log("Search visible! EDITOR.input=" + EDITOR.input);
			
			EDITOR.resizeNeeded();
			EDITOR.renderNeeded();
		}		
		
	}
	
function findInFilesTool(file, combo) {
findInFiles(file);
return true;
}

function findInFilesViaChromebookSearch(file) {
return findInFiles(file);
}

	function findInFiles(file) {
		
		//console.log("divVisible=" + divVisible);
			if(!divVisible) {
				show_find_in_files();
				var selectedText = file ? file.getSelectedText() : "";
				if(selectedText.length > 0) {
					// Put the selected text into the search box
					inputFind.value = selectedText;
				}
			}
			
		if(!inputFindGotFocus) {
			inputFind.focus();
			}
			
			EDITOR.input = false; // Remove focus from the file
			
		winMenuFindInFiles.hide();
		
			return false; // Prevent default (browser) action
	}
	
	function pressEnter() {
		// Only search if there is anything in the search field, and the search box has focus
		if(divVisible && inputFindGotFocus) {
			if(inputFind.value.length > 0 && EDITOR.input===false) {
				searchFiles(inputFind.value, regexOption.checked, subfolderOption.checked, inputInDir.value, inputFileFilter.value, optionCaseSensitive.checked);
				return false; // Prevent default
			}
		}
		return true;
	}
	
	function hideFindInFilesGui() {
		
		if(_findReplace) _findReplace.abort(function(err) {
			if(err) console.error(err);
		});

		if(divVisible) {
			hide_find_in_files();
			return false;
		}
		return true;
	}
	
	function hide_find_in_files() {
		// Clear the search box?
		if(divVisible) {
			
			// Hide the search window
			//div.style.display="none"; // Need to hide this, or the footer will not scrimp
			
			div.parentNode.removeChild(div);
			divVisible = false;
			
			//footer.style.height = "0px"; // Hmm, can't be less then one px
			//footer.style.display = "none"; // But we can hide the table cell! nope :/
			
			//footer.style.border = ""
			
			// Bring back focus to the current file
			var file = EDITOR.currentFile;
			if(file) {
				EDITOR.input = true;
			}
			
			EDITOR.resizeNeeded();
			EDITOR.renderNeeded();
		}
		
		if(_findReplace) _findReplace.abort(function(err) {
			if(err) alertBox("Failed to cancel find in files: " + err.message, "CMD_FAIL", "error");
		});
		
	}
	
	function buildDiv() {
		if(!footer) {
			throw new Error("Can not find the footer!");
		}
		
		div = document.createElement("div");
		
		div.setAttribute("id", "findInFile");
		div.setAttribute("class", "findInFile");
		
		var searchFolder = EDITOR.currentFile ? UTIL.getDirectoryFromPath(EDITOR.currentFile.path) : EDITOR.workingDirectory;
if(typeof searchFolder != "string") throw new Error("searchFolder=" + searchFolder + " is not a string! EDITOR.currentFile=" + EDITOR.currentFile + " EDITOR.workingDirectory=" + EDITOR.workingDirectory);
		var size = searchFolder.length;
		if(size > 40) size = 40;
		if(size < 20) size = 20;
		
		//console.log("EDITOR.currentFile.path=" + (EDITOR.currentFile ? EDITOR.currentFile.path : undefined) + " EDITOR.workingDirectory=" + EDITOR.workingDirectory + " size=" + size);
		
		progressBar = document.createElement("progress");
		progressBar.setAttribute("class", "progress findFiles");
		progressBar.setAttribute("value", "0");
		progressBar.setAttribute("max", "1");
		
		inputFind = document.createElement("input");
		inputFind.setAttribute("type", "text");
		inputFind.setAttribute("id", "inputFindInFiles");
		inputFind.setAttribute("class", "inputtext");
		inputFind.setAttribute("size", size);
		inputFind.value = defaultSearchTerm;
		
		var inputReplace = document.createElement("input");
		inputReplace.setAttribute("type", "text");
		inputReplace.setAttribute("id", "inputReplaceInFiles");
		inputReplace.setAttribute("class", "inputtext replace");
		inputReplace.setAttribute("size", size);
		
		inputInDir = document.createElement("input");
		inputInDir.setAttribute("type", "text");
		inputInDir.setAttribute("id", "inputInDir");
		inputInDir.setAttribute("class", "inputtext indir");
		inputInDir.value = searchFolder;
		inputInDir.setAttribute("size", size);
		
		inputFileFilter = document.createElement("input");
		inputFileFilter.setAttribute("type", "text");
		inputFileFilter.setAttribute("id", "inputFileFilter");
		inputFileFilter.setAttribute("class", "inputtext inputFileFilter");
		inputFileFilter.value = defaultSearchFilter
		inputFileFilter.setAttribute("size", size);
		
		
		var labelFind = document.createElement("label");
		labelFind.setAttribute("for", "inputFindInFiles");
		labelFind.appendChild(document.createTextNode("Find:")); // Language settings!?
		
		var labelReplace = document.createElement("label");
		labelReplace.setAttribute("for", "inputReplaceInFiles");
		labelReplace.appendChild(document.createTextNode("Replace with:")); // Language settings!?
		
		var labelInDir = document.createElement("label");
		labelInDir.setAttribute("for", "inputInDir");
		labelInDir.appendChild(document.createTextNode("In directory:")); // Language settings!?
		
		var labelFileFilter = document.createElement("label");
		labelFileFilter.setAttribute("for", "inputFileFilter");
		labelFileFilter.appendChild(document.createTextNode("File filter (regex):")); // Language settings!?
		
		var buttonFindInFiles = document.createElement("input");
		buttonFindInFiles.setAttribute("type", "button");
		buttonFindInFiles.setAttribute("class", "button");
		buttonFindInFiles.setAttribute("id", "buttonFindInFiles");
		buttonFindInFiles.setAttribute("value", "Search in files");
		
		var buttonReplaceInFiles = document.createElement("input");
		buttonReplaceInFiles.setAttribute("type", "button");
		buttonReplaceInFiles.setAttribute("class", "button");
		buttonReplaceInFiles.setAttribute("id", "buttonReplaceInFiles");
		buttonReplaceInFiles.setAttribute("value", "Replace in files");
		
		var buttonBrowseFolder = document.createElement("input");
		buttonBrowseFolder.setAttribute("type", "button");
		buttonBrowseFolder.setAttribute("class", "button");
		buttonBrowseFolder.setAttribute("value", "Browse folder");
		
		var buttonCancel = document.createElement("input");
		buttonCancel.setAttribute("type", "button");
		buttonCancel.setAttribute("class", "button");
		buttonCancel.setAttribute("value", "Cancel search");
		buttonCancel.onclick = function() {
			
			if(_findReplace) _findReplace.abort(function(err) {
				if(err) alertBox("Failed to cancel find in files!", "CMD_FAIL", "error");
				else alertBox("Find in files canceled!");
			});
			
		}
		
		var closeDialogButton = document.createElement("button");
		closeDialogButton.classList.add("button");
		closeDialogButton.innerText = "Close dialog"
		closeDialogButton.onclick = hide_find_in_files;
		
		var closeDialogKeyBind = document.createElement("span");
		closeDialogKeyBind.appendChild(document.createTextNode( EDITOR.getKeyFor(hideFindInFilesGui) ));
		closeDialogKeyBind.setAttribute("class", "key inline");
		closeDialogButton.appendChild(closeDialogKeyBind);
		
		
		
		
		
		
		regexOption = document.createElement("input");
		regexOption.setAttribute("type", "checkbox");
		regexOption.setAttribute("id", "regexOptionInFiles");
		regexOption.setAttribute("class", "option regex");
		var labelRegexOption = document.createElement("label");
		labelRegexOption.setAttribute("for", "regexOptionInFiles");
		labelRegexOption.appendChild(regexOption);
		labelRegexOption.appendChild(document.createTextNode("Use regex")); // Language settings!?
		
		
		
		optionCaseSensitive = document.createElement("input");
		optionCaseSensitive.setAttribute("type", "checkbox");
		optionCaseSensitive.setAttribute("id", "optionCaseSensitive");
		optionCaseSensitive.setAttribute("class", "option optionCaseSensitive");
		var labelCaseSensitive = document.createElement("label");
		labelCaseSensitive.setAttribute("for", "optionCaseSensitive");
		labelCaseSensitive.appendChild(optionCaseSensitive);
		labelCaseSensitive.appendChild(document.createTextNode("Case-sensitive")); // Language settings!?
		
		
		subfolderOption = document.createElement("input");
		subfolderOption.setAttribute("type", "checkbox");
		subfolderOption.setAttribute("id", "subfolderOption");
		subfolderOption.setAttribute("class", "option subfolder");
		var labelSubFolderOption = document.createElement("label");
		labelSubFolderOption.setAttribute("for", "subfolderOption");
		labelSubFolderOption.appendChild(subfolderOption);
		labelSubFolderOption.appendChild(document.createTextNode("Search subfolders")); // Language settings!?
		
		
		
		var table = document.createElement("table"),
		tr = document.createElement("tr"),
		td = document.createElement("td");
		
		table.setAttribute("cellspacing", "5");
		
		// ### Find in files
		td = document.createElement("td");
		td.setAttribute("align", "right");
		td.appendChild(labelFind);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(inputFind);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(buttonFindInFiles);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(labelRegexOption);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(labelCaseSensitive);
		tr.appendChild(td);
		
		table.appendChild(tr);
		
		
		// ### Replace in files
		tr = document.createElement("tr"),
		
		td = document.createElement("td");
		td.setAttribute("align", "right");
		td.appendChild(labelReplace);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(inputReplace);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(buttonReplaceInFiles);
		tr.appendChild(td);
		
		table.appendChild(tr);
		
		
		
		// ### In dir
		tr = document.createElement("tr"),
		
		td = document.createElement("td");
		td.setAttribute("align", "right");
		td.appendChild(labelInDir);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(inputInDir);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(buttonBrowseFolder);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(labelSubFolderOption);
		tr.appendChild(td);
		
		table.appendChild(tr);
		
		
		// ### File filter
		tr = document.createElement("tr"),
		
		td = document.createElement("td");
		td.appendChild(labelFileFilter);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(inputFileFilter);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(buttonCancel);
		tr.appendChild(td);
		
		td = document.createElement("td");
		td.appendChild(closeDialogButton);
		tr.appendChild(td);
		
		
		
		table.appendChild(tr);
		
		
		// wow, adding dom elements is really tedious!
		
		div.appendChild(progressBar);
		
		div.appendChild(table);
		
		footer.appendChild(div);
		
		
		// Add event listeners
		inputFind.addEventListener("focus", function() {
			inputFindGotFocus = true;
		}, false);
		inputFind.addEventListener("blur", function() {
			inputFindGotFocus = false;
		}, false);
		inputFind.addEventListener("keyup", function(keyUpEvent) {
			var keyEnter = 13;
			var keyEscape = 27;
			
			keyUpEvent.preventDefault();
			
			if (keyUpEvent.keyCode == keyEnter) {
				buttonFindInFiles.click();
			}
		}, false);
		buttonFindInFiles.addEventListener("click", function() {
			searchFiles(inputFind.value, regexOption.checked, subfolderOption.checked, inputInDir.value, inputFileFilter.value, optionCaseSensitive.checked);
		}, false);		
		buttonReplaceInFiles.addEventListener("click", function() {
			searchFiles(inputFind.value, regexOption.checked, subfolderOption.checked, inputInDir.value, inputFileFilter.value, optionCaseSensitive.checked, inputReplace.value);
		}, false);
		buttonBrowseFolder.addEventListener("click", function browseFolder() {
			var defaultPath = "";
			
			if(EDITOR.currentFile) defaultPath = UTIL.getDirectoryFromPath(EDITOR.currentFile.path)
			else defaultPath = EDITOR.workingDirectory;
			
			EDITOR.directoryDialog(defaultPath, function selectKey(path) {
				inputInDir.value = path;
			});
			
		}, false);
		
		divVisible = true;
		
		
		
		
	}
	
	function searchReportFileName(searchReportCounter) {
		return "search_report " + (searchReportCounter) + ".tmp"
	}
	
	function searchFiles(searchString, useRegEx, searchSubfolders, searchPath, fileFilter, caseSensitive, replaceWith) {
		
		var reportFile;
		var reportFilePath = searchReportFileName(searchReportCounter);
		
		if(!useRegEx) {
			// Convert to a regexp
			searchString= UTIL.escapeRegExp(searchString);
		}
		
		
		inputInDir.setAttribute("class", "inputtext indir");
		
		
		
		
		// Do not overwrite opened files!
		while(EDITOR.files.hasOwnProperty(reportFilePath)) {
			reportFilePath = searchReportFileName(++searchReportCounter);
		}
		
		// File extension (.tmp) so that it's not formatted by the JS parser
		var content = "";
var stateProps = {
isSaved: false,
savedAs: false,
			disableParsing: true,
			fullAutoIndentation: false
		};
		EDITOR.openFile(reportFilePath, content, {props: stateProps}, function(err, file) {
			
			if(err) throw err;
			
			reportFile = file;
			
			EDITOR.renderNeeded();
			
			reportFile.insertText("Files in '" + searchPath + "' (" + fileFilter + ") that match '" + searchString + "'" + (caseSensitive ? " (case sensitive) ": "") + ":");
			reportFile.insertLineBreak();
			
			filesMatched[searchReportCounter] = [];
			lastRowNr = -1;
			
			var json = {
				searchString: searchString,
				searchSubfolders: searchSubfolders,
				searchPath: searchPath,
				fileFilter: fileFilter,
				caseSensitive: caseSensitive,
				id: searchReportCounter,
				found: foundInFile,
				progress: findInFilesProgressStatus,
				finish: findReplaceFinish
			};
			
			if(replaceWith) json.replaceWith = replaceWith;
			var timeout = (1000 * 60 * 3);
			_findReplace = EDITOR.findReplace(json, timeout);
			
		});
		
		
		
		return false;
		
		function findReplaceFinish(err, json) {
			if(err) {
				alertBox(err.message);
				reportFile.writeLine(err.message);
				EDITOR.renderNeeded();

				//inputInDir.setAttribute("class", "inputtext indir error");
				//return alert("Can't do a search in a path that don't exist");

			}
			else {

				reportFile.writeLine(json.msg);

				// Highlight the matches
				var matches = json.matches;
				//console.log("matches=" + matches);
				for(var i=0; i<matches.length; i++) {
					reportFile.highlightText(matches[i]);
				}

				progressBar.style.display = "none";

				EDITOR.renderNeeded();

				EDITOR.stat("find_in_files");

			}


		}

	}
	
	function linePad(nr) {
		// Add spacing and a colon
		var str = "" + nr + "";
		var length = str.length;
		
		for(var i=length; i<linePadSpace; i++) {
			str = " " + str;
		}
		return "Line " + str + ": ";
	}
	
	function underline(txt) {
		// Make a line as long as the text
		var line = [];
		
		for(var i=0; i<txt.length; i++) {
			line.push("-");
		}
		
		return line.join("");
		
	}
	
	function findInFilesProgressStatus(status) {
		//console.log("findInFilesProgressStatus: " + JSON.stringify(status));
		
		if(!progressBar) return; // Probably a collaborator (editor opened elsewhere that did the search)

		// Whatever gives the highest percentage
		progressBar.max = status.totalFoldersToSearch + status.totalFiles;
		progressBar.value = status.totalFoldersSearched + status.totalFilesSearched;
		
		if(progressBar.max == progressBar.value) {
			progressBar.style.display = "none";
			EDITOR.resizeNeeded();
			progressBar.max = 1;
			progressBar.value = 0;
		}
		else {
			var oldStyleDisplay = progressBar.style.display;
			progressBar.style.display = "block";
			if(oldStyleDisplay != "block") EDITOR.resizeNeeded();
		}
	}

	// TEST-CODE-START

	EDITOR.addTest(function testFindWidgetLabelsPointAtTheirOwnInputs(callback) {
		// Both find widgets can be open at the same time. A click on a label goes to the first element with the id in label's "for" attribute
		EDITOR.openFile("findWidgetLabels.txt", "foo", function opened(err, file) {
			if(err) throw err;

			var keyF = 70;
			var keyEscape = 27;

			EDITOR.mock("keydown", {charCode: keyF, ctrlKey: true});
			findInFiles(file);

			var widgetIds = ["findReplace", "findInFile"];
			var wrongLabels = [];
			widgetIds.forEach(findWrongLabels);

			hide_find_in_files();
			EDITOR.mock("keydown", {charCode: keyEscape});
			EDITOR.closeFile(file.path);

			if(wrongLabels.length > 0) throw new Error("Labels pointing outside of their own widget: " + wrongLabels.join(", "));

			callback(true);

			function findWrongLabels(widgetId) {
				var widget = document.getElementById(widgetId);
				if(!widget) throw new Error("Widget not open: " + widgetId);

				var labels = widget.getElementsByTagName("label");
				if(labels.length == 0) throw new Error("No labels found in " + widgetId);

				for (var i=0; i<labels.length; i++) {
					var inputId = labels[i].getAttribute("for");
					if(!widget.contains(document.getElementById(inputId))) wrongLabels.push(widgetId + " label for=" + inputId);
				}
			}
		});
	});

	// TEST-CODE-END

})();