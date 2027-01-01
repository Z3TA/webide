EDITOR.addTest(false, function doNotScrollWhenDeletingSelection(testCallback) { // Not in parallel: other tests change which file is shown
	/*

		Do not scroll/jump when deleting a selection unless file.startRow >= file.rows.length - EDITOR.veiw.visibleRows / 2

	*/

	EDITOR.openFile("testDelSelectionScrolling.txt", '', function(err, file) {
		
		if(err) throw err;
		
		for(var i=2; i<100; i++) {
			file.writeLine("line" + i);
		}
		
		
		var selRow = 10;
		file.scrollToLine(selRow); // Not on the last visible row, in case only a few rows fit
		
		var startRow = file.startRow;

		if(startRow != (selRow-2)) throw new Error("Expected file.startRow=" + file.startRow + " to be " + (selRow-2));
		
		file.select(file.rowStart(selRow), file.rowStart(selRow)+3);
		
		
		//throw new Error("hey0");
		
		file.deleteSelection();
		
		if(file.startRow != startRow) throw new Error("The file scrolled when deleting selection.\nExpected startRow=" + startRow + " but file.startRow=" + file.startRow);
		
		
		EDITOR.closeFile(file.path);
		
		testCallback(true);
		
	});
	
});
