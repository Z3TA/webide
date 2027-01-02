(function() {
	"use strict";

	EDITOR.plugin({
		desc: "Copy/cut/paste via context menu",
		load: function loadContextCopy() {

			EDITOR.on("ctxMenu", contextCopyShowOptions);
			
		},
		unload: function unloadCOntextCopy() {
			
			EDITOR.removeEvent("ctxMenu", contextCopyShowOptions);
			
		}
	});
	
	function contextCopyShowOptions(file, combo, caret, target) {
		if(!file) return; // No file open
		if(target.className != "fileCanvas") return;
		if(file.selected == undefined) return;
		
		if(file.selected.length > 0) {
			EDITOR.ctxMenu.addTemp("Copy", false, ctxCopy);
			EDITOR.ctxMenu.addTemp("Cut", false, ctxCut);
		}
		
		// Always show Paste: We can not know if there is something to paste without reading the clipboard,
		// and then Firefox asks the user with its own "Paste" button
		EDITOR.ctxMenu.addTemp("Paste", true, ctxPaste);
	}
	
	function ctxCopy(file) {
		var textToPutOnClipboard = EDITOR.currentFile.getSelectedText();
		EDITOR.putIntoClipboard(textToPutOnClipboard);
		EDITOR.ctxMenu.hide();
	}
	
	function ctxCut(file) {
		var textToPutOnClipboard = EDITOR.currentFile.getSelectedText();
		EDITOR.putIntoClipboard(textToPutOnClipboard);
		
		file.deleteSelection();
		
		EDITOR.ctxMenu.hide();
	}
	
	function ctxPaste(file, combo, character, charCode, direction, clickEvent) {
		EDITOR.getClipboardContent(function(err, text) {
			EDITOR.ctxMenu.hide();
			
			//console.log("ctxPaste: EDITOR.getClipboardContent: err=" + (err && err.message) + " text=" + text);
			
			if(err && err.code != "CANCEL") {
				//console.log("ctxPaste: Using pseudoClipboard because of error from EDITOR.getClipboardContent: " + err.message);
				text = EDITOR.pseudoClipboard;
			}
			
			if(!text) return; // Nothing to paste. Do not delete the selected text
			
			// Do the editor default so that other plugins can take advantage of this copy/paste from context menu
			EDITOR.mock("paste", {data: text});

		});
	}
	
	// TEST-CODE-START
	
	EDITOR.addTest(false, function pasteIsAlwaysInContextMenuWithoutReadingClipboard(callback) {
		var getClipboardContent = EDITOR.getClipboardContent;
		var addTemp = EDITOR.ctxMenu.addTemp;
		var clipboardReads = 0;
		var menuItems = [];
		
		EDITOR.getClipboardContent = function countClipboardReads() {
			clipboardReads++;
		};
		EDITOR.ctxMenu.addTemp = function collectMenuItems(text) {
			menuItems.push(text);
		};
		
		contextCopyShowOptions({selected: []}, {}, {}, {className: "fileCanvas"});
		var itemsWithoutSelection = menuItems.join(",");
		
		menuItems.length = 0;
		contextCopyShowOptions({selected: [{start: 0, end: 1}]}, {}, {}, {className: "fileCanvas"});
		var itemsWithSelection = menuItems.join(",");
		
		EDITOR.getClipboardContent = getClipboardContent;
		EDITOR.ctxMenu.addTemp = addTemp;
		
		if(clipboardReads > 0) throw new Error("Opening the context menu read the clipboard. Firefox then shows its own Paste button!");
		if(itemsWithoutSelection != "Paste") throw new Error("Unexpected items when nothing is selected: " + itemsWithoutSelection);
		if(itemsWithSelection != "Copy,Cut,Paste") throw new Error("Unexpected items when text is selected: " + itemsWithSelection);
		
		callback(true);
	});
	
	EDITOR.addTest(false, function pasteFromContextMenuWithEmptyClipboardKeepsSelectedText(callback) {
		var getClipboardContent = EDITOR.getClipboardContent;
		
		EDITOR.openFile("pasteWithEmptyClipboard.txt", "foo bar", function fileOpened(err, file) {
			if(err) throw err;
			
			file.select(0, 2);
			
			EDITOR.getClipboardContent = function emptyClipboard(callback) {
				callback(null, "");
			};
			EDITOR.input = true;
			ctxPaste(file);
			EDITOR.getClipboardContent = getClipboardContent;
			
			var text = file.text;
			EDITOR.closeFile(file.path, true);
			
			if(text != "foo bar") throw new Error("Pasting nothing changed the text to: " + text);
			
			callback(true);
		});
	});
	
	// TEST-CODE-END
	
})();
