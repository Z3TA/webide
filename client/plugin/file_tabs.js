(function file_tabs_plugin() {
	/*
		
		Show open files as tabs.
		
		This plugin should be "dumb". Let the editor or other plugins decide what file to open if one is closed
		
	*/
	
	"use strict";

	var fileTabsActive = true;

	if(QUERY_STRING["disable"] && QUERY_STRING["disable"].indexOf("file_tabs") != -1) {
		var fileTabsActive = false;
	}

	var winMenuLastTab, winMenuMoveTabLeft, winMenuMoveTabRight, winMenuTabLeft, winMenuTabRight, winMenuToggleFileTabs;

	var hiddenBecauseEmty = false;

	var tabindex = 300; // See tabindex.txt

	var closedTabs = [];

	EDITOR.plugin({
		desc: "File tabs",
		load: loadFileTabs,
		unload: unloadFileTabs
	});

	function loadFileTabs() {
		winMenuToggleFileTabs = EDITOR.windowMenu.add(S("file_tabs"), [S("View"), 90], toggleFileTabs);

		if(!fileTabsActive) return;
		if(winMenuToggleFileTabs) winMenuToggleFileTabs.activate();

		//console.log("file_tabs: Loading file_tabs ...");

		buildTabs();

		EDITOR.on("fileOpen", tabFileOpen, 2);
		EDITOR.on("fileClose", closeFile_tabs, 2);
		EDITOR.on("fileChange", tabFileChange);
		EDITOR.on("afterSave", tabFileSave);
		EDITOR.on("fileShow", tabFileShow);

		var key_pageUP = 33;
		var key_pageDown = 34;
		var key_tab = 9;
		var key_backspace = 8;
		var key_ArrowLeft = 37;

		// Can not bind to Ctrl + Tab when in the browser
		// Ctrl+Shift+Tab doesn't work in Firefox
		// Shift+Tab is used for deindention
		// Alt+Backspace is the Del button on most programs
		// Ctrl+Shift+left conflicts with stepping words when selecting left

		EDITOR.bindKey({desc: S("switch_to_last_active_file"), charCode: key_tab, combo: CTRL+SHIFT, fun: switchTab});

		EDITOR.bindKey({desc: S("switch_to_last_active_file"), charCode: key_backspace, combo: CTRL+SHIFT, fun: switchTabCtrlShiftBackspace});


		if(DISPLAY_MODE == "standalone" || CHROMEBOOK) {
			// We can bind to Ctrl + Tab when the app was launched from the desktop or home screen
			EDITOR.bindKey({desc: S("switch_to_last_active_file"), charCode: key_tab, combo: CTRL, fun: switchTabInStandaloneMode}); // Ctrl + tab
		}


		EDITOR.bindKey({desc: S("move_tab_left"), charCode: key_pageUP, combo: CTRL + SHIFT, fun: orderTabLeft});
		EDITOR.bindKey({desc: S("move_tab_right"), charCode: key_pageDown, combo: CTRL + SHIFT, fun: orderTabRight});
		// todo: implement tab drag and drop to change order

		EDITOR.bindKey({desc: S("switch_to_left_tab"), charCode: key_pageUP, combo: CTRL, fun: switchTabLeft});
		EDITOR.bindKey({desc: S("switch_to_right_tab"), charCode: key_pageDown, combo: CTRL, fun: switchTabRight});

		winMenuLastTab = EDITOR.windowMenu.add(S("switch_to_last_active_file"), [S("Edit"), 10], switchTab);
		winMenuMoveTabLeft = EDITOR.windowMenu.add(S("move_tab_left"), [S("Edit"), 10], orderTabLeft, "top");
		winMenuMoveTabRight = EDITOR.windowMenu.add(S("move_tab_right"), [S("Edit"), 10], switchTabRight);
		winMenuTabLeft = EDITOR.windowMenu.add(S("switch_to_left_tab"), [S("Edit"), 10], switchTabLeft);
		winMenuTabRight = EDITOR.windowMenu.add(S("switch_to_right_tab"), [S("Edit"), 10], switchTabRight, "bottom");

		EDITOR.registerAltKey({char: "space", alt:1, label: S("last_tab"), fun: switchTab});

		/*
			setTimeout(function hideIfEmpty() {
			if(Object.keys(EDITOR.files).length == 0) {
			//console.log("file_tabs: Hiding file tabs because no files are open!");
			hiddenBecauseEmty = true;
			hideFileTabs();
			}
			}, 1000);
		*/
		// There will likely always be a file open ... Not hiding the file tabs as load optimization - to prevent it from first hiding then showing again on slow device  

	}

	function unloadFileTabs() {

		hideFileTabs();

		EDITOR.removeEvent("fileOpen", tabFileOpen);
		EDITOR.removeEvent("fileClose", closeFile_tabs);
		EDITOR.removeEvent("fileChange", tabFileChange);
		EDITOR.removeEvent("afterSave", tabFileSave);
		EDITOR.removeEvent("fileShow", tabFileShow);

		EDITOR.unbindKey(switchTab);
		EDITOR.unbindKey(switchTabCtrlShiftBackspace);
		EDITOR.unbindKey(switchTabInStandaloneMode);
		EDITOR.unbindKey(orderTabLeft);
		EDITOR.unbindKey(orderTabRight);
		EDITOR.unbindKey(switchTabLeft);
		EDITOR.unbindKey(switchTabRight);

		EDITOR.windowMenu.remove(winMenuToggleFileTabs);
		EDITOR.windowMenu.remove(winMenuLastTab);
		EDITOR.windowMenu.remove(winMenuMoveTabLeft);
		EDITOR.windowMenu.remove(winMenuMoveTabRight);
		EDITOR.windowMenu.remove(winMenuTabLeft);
		EDITOR.windowMenu.remove(winMenuTabRight);

		EDITOR.unregisterAltKey(switchTab);
	}

	function toggleFileTabs() {
		if(fileTabsActive) {
			hiddenBecauseEmty = false;
			hideFileTabs();
		}
		else showFileTabs();
	}
	
	function hideFileTabs() {
		var header = document.getElementById("header");
		var tabList = document.getElementById("tabList");
		
		if(tabList && tabList.parentNode == header) header.removeChild(tabList);
		fileTabsActive = false;
		
		if(winMenuToggleFileTabs) winMenuToggleFileTabs.deactivate();
		
		EDITOR.resizeNeeded();
		
		EDITOR.stat("hide_fileTabs");
	}
	
	function showFileTabs(excludeFile) {
		console.warn("showFileTabs: hiddenBecauseEmty=" + hiddenBecauseEmty);
		
		hiddenBecauseEmty = false;
		
		buildTabs(excludeFile);
		fileTabsActive = true;
		if(winMenuToggleFileTabs) winMenuToggleFileTabs.activate();

		console.warn("showFileTabs: calling EDITOR.resizeNeeded()");

		EDITOR.resizeNeeded();
	}
	
	function switchTabLeft() {
		var list = EDITOR.sortFileList(); // Array sorted by file.order
		list.sort(sortListByFolder);
		if(EDITOR.currentFile.order == 0) {
			EDITOR.showFile(list[list.length-1]); // Show the last file
		}
		else if(list.length > 0) {
			for(var i=0; i<list.length; i++) {
				if(list[i] == EDITOR.currentFile) break;
			}
			EDITOR.showFile(list[i-1]); // Show the file to the left
		}
		return false;
	}
	
	function switchTabRight() {
		var list = EDITOR.sortFileList(); // Array sorted by file.order
		/*
			for(var i=0; i<list.length; i++) {
			console.log(i + ": " + list[i].path);
			}
			console.log("file_tabs: efter");
		*/
		list.sort(sortListByFolder);
		if(EDITOR.currentFile.order == (list.length-1)) {
			EDITOR.showFile(list[0]); // Show the first file
		}
		else if(list.length > 0) {
			for(var i=0; i<list.length; i++) {
				//console.log(i + ": " + list[i].path);
				if(list[i] == EDITOR.currentFile) break;
			}
			//console.log("file_tabs:  i=" + i + " / " + (list.length-1));
			EDITOR.showFile(list[i+1]); // Show the file to the right
		}
		return false;
	}
	
	function sortListByFolder(a, b) {
		var fA = getFolder(a.path);
		var fB = getFolder(b.path);
		if(!document.getElementById("tab_folder_" + fA) || !document.getElementById("tab_folder_" + fB) ) {
			if(a.order > b.order) return 1
			else if(b.order > a.order) return -1
			else return 0;
		}
		if(fA > fB) return 1 + (a.order-b.order)
		else if(fB > fA) return -1 +  + (a.order-b.order)
		else return 0;
	}
	
	function getFolder(path) {
		var folderSeparator = path.indexOf("\\") > -1 ? "\\" : "/";
		var folders = path.split(folderSeparator);
		if(folders.length >= 2) { // foo/bar.txt
			return folders[folders.length-2];
		}
		else {
			return null;
		}
	}
	
	function orderTabLeft() {
		
		//orderFilesByFolder();
		
		//console.log("file_tabs: Orderleft");
		
		EDITOR.currentFile.order-=1.5;
		/*
			var currentFileFolder = getFolder(EDITOR.currentFile.path)
			var folder;
			if(currentFileFolder) {
			for(var filePath in EDITOR.files) {
			folder = getFolder(filePath);
			if(folder && folder == currentFileFolder) EDITOR.files[filePath].order--;
			}
			}
			else {
			EDITOR.currentFile.order--;
			}
		*/
		buildTabs(); // sorts again
		
		return false;
		
	}
	
	function orderTabRight() {
		//console.log("file_tabs: Orderright");
		
		EDITOR.currentFile.order+=1.5;
		/*
			var currentFileFolder = getFolder(EDITOR.currentFile.path)
			var folder;
			if(currentFileFolder) {
			for(var filePath in EDITOR.files) {
			folder = getFolder(filePath);
			if(folder && folder == currentFileFolder) EDITOR.files[filePath].order++;
			}
			}
			else {
			EDITOR.currentFile.order++;
			}
		*/
		buildTabs(); // sorts again
		
		return false;
	}
	
	
	
function switchTabInStandaloneMode() {
		return switchTab();
	}

	function switchTabCtrlShiftBackspace() {
		return switchTab();
	}

	function switchTab() {
		// Open last file
		
		if(EDITOR.lastFileShowed == EDITOR.currentFile) throw new Error("EDITOR.lastFileShowed = EDITOR.currentFile = " + EDITOR.currentFile.path);
		
		if(EDITOR.lastFileShowed) EDITOR.showFile(EDITOR.lastFileShowed);
		//else console.warn("No file to switch to!");
		
		return PREVENT_DEFAULT;
		
	}
	
	function tabFileChange(file, change, text, index, row, col) {
		//console.warn("tabFileChange: hiddenBecauseEmty=" + hiddenBecauseEmty);
		
		if(hiddenBecauseEmty) return showFileTabs();
		if(!fileTabsActive) return;
		
		var el = document.getElementById("tabFileItem_" + file.path);
		
		if(!el) throw new Error("file_tabs: Unable to find file-tab for file.path=" + file.path + " (has it been closed?)"); // Possible due to tab being closed
		
		showUnsavedStatus(el);
	}
	
	function showUnsavedStatus(el) {
		// What will happen when the file is unsaved:
		el.style.fontWeight = "bold";
	}
	
	function tabFileSave(file) {
		if(hiddenBecauseEmty) return showFileTabs();
		if(!fileTabsActive) return;
		
		var el = document.getElementById("tabFileItem_" + file.path);
		
		if(!el) {
			// Most likely the file was closed before the "finish saving" event listeners was called
			//console.warn("Saving '" + file.path + "', but it doesn't exist in file tabs!");
			return true;
		}
		
		// What will happen when the file is saved:
		el.style.fontWeight = "normal";
		el.setAttribute("title", file.path + " (" + file.getFileSize(true) + ")");
		
		var closeFileButton = document.getElementById("close_" + file.path);
		
		closeFileButton.setAttribute("class", "closeFileTab");
		
		return true;
	}
	
	
	function tabFileOpen(file) {
		if(hiddenBecauseEmty) return showFileTabs();
		if(!fileTabsActive) return;
		
		buildTabs();
	}
	
	function tabFileShow(file) {

		//console.log("tabFileShow: inside!");

		if(hiddenBecauseEmty) return showFileTabs();
		if(!fileTabsActive) return;
		
		//console.log("tabFileShow: calling buildTabs() ...");

		buildTabs();
	}
	
	function closeFile_tabs(file) {
		if(hiddenBecauseEmty) return showFileTabs(file);
		if(!fileTabsActive) return;
		
		closedTabs.push(file.path);
		
		buildTabs(file);
		
		EDITOR.renderNeeded();
		EDITOR.resizeNeeded();
	}
	
	
	function switchToFile(path) {
		EDITOR.ctxMenu.hide();
		EDITOR.dashboard.hide(); // Hide dashboard when switching to a file
		
		if(!EDITOR.files.hasOwnProperty(path)) {
			//console.warn("Trying to swith to a file that is not open! path=" + path + " EDITOR.files=" + JSON.stringify(Object.keys(EDITOR.files)));
			return;
		}
		
		//console.warn("Swithing to " + path);
		
		EDITOR.showFile(EDITOR.files[path]);
		
		/*
			buildTabs();
			
			EDITOR.resizeNeeded();
			EDITOR.renderNeeded();
		*/
		//console.log("file_tabs: Switched file to: " + path);
		
		
	}
	
	
	function buildTabs(excludeFile) {
		var tabList = document.getElementById("tabList");
		
		if(tabList !== null) {
			// Empty the list
			//console.warn("buildTabs: emptying list...");
			while(tabList.firstChild ) {
				tabList.removeChild( tabList.firstChild );
			}
			//console.warn("buildTabs: Done emptying list! tabList=" + JSON.stringify(tabList));
		}
		
		var fileList = EDITOR.sortFileList(); // An array of files sorted by file.order
		
		//console.warn("buildTabs: excludeFile=" + excludeFile + " fileList=" + JSON.stringify(fileList.map(function(f) {return f.path})));
		
		if(excludeFile) {
			if(fileList.indexOf(excludeFile) == -1) throw new Error("The file we want to exclude is not in the file list! excludeFile.path=" + excludeFile.path);
			
			var removed = fileList.splice(fileList.indexOf(excludeFile), 1);
			
			//console.log("file_tabs: Excluded removed.path=" + removed.path);
		}
		
		// Create tabs
		for(var i=0; i<fileList.length; i++) {
			//console.log("file_tabs:buildTabs: file_tab_" + i + "=" + fileList[i].path);
			openTab(fileList[i].path);
		}
		
	}
	
	
	function openTab(path) {
		
		if(path == undefined) throw new Error("Path is undefined!");
		
		//console.log("file_tabs: openTab: " + path);
		
		var header = document.getElementById("header");
		var tabList = document.getElementById("tabList");
		var folderSeparator = path.indexOf("\\") > -1 ? "\\" : "/";
		var folders = path.split(folderSeparator);
		var folderName = "";
		var fileName = path.substring(path.lastIndexOf(folderSeparator)+1, path.lenght);
		var folderList;
		var single = ""; // Single file in tabgroup
		var tabFolderItem;
		var active = EDITOR.currentFile ? (EDITOR.currentFile.path==path) : false;
		
		
		//console.log("file_tabs: path=" + path + " active=" + active);
		
		
		if(!tabList) createTabList();
		
		//if(fileName == "file2.txt") active = true;
		
		var tabFileItem = document.createElement("li");
		
		var fileSize = EDITOR.files[path] && EDITOR.files[path].getFileSize(true);

		tabFileItem.setAttribute("class", "tabFileItem");
		tabFileItem.setAttribute("title", path + " (" + fileSize + ")");
		tabFileItem.setAttribute("role", "tab");
		tabFileItem.setAttribute("id", "tabFileItem_" + path);
		
		tabFileItem.addEventListener("keydown", keyPressOnFileTab, false); // Wasn't able to capture keypress (when screen reader was on), so need to use keydown
		
		if(!EDITOR.files.hasOwnProperty(path)) throw new Error("path=" + path + " is not in " + JSON.stringify(Object.keys(EDITOR.files)));
		
		if(EDITOR.files[path].isSaved == false) {
			showUnsavedStatus(tabFileItem)
		}
		
		var closeFileButton = document.createElement("button");
		closeFileButton.setAttribute("class", "closeFileTab");
		closeFileButton.setAttribute("title", "Close file: " + fileName + ""); // + fileName
		closeFileButton.setAttribute("id", "close_" + path);
		//if(BROWSER == "MSIE") closeFileButton.innerHTML = "&times;"; // x  (IE actually support CSS content and emoji! But for browsers that don't we can use this)
		closeFileButton.addEventListener("click", closeTab, true); // Stop propagation so that we do not switch to this file.
		
		tabFileItem.appendChild(closeFileButton);
		
		var tabFileText = document.createElement("a");
		tabFileText.innerText = fileName;
		tabFileText.href = "#"; // Needed to make it clickable by screen-reader
		tabFileText.setAttribute("aria-label", "show file: " + fileName);
tabFileText.setAttribute("path", path);
		// hmm, tabindex get a weird order!
		//tabFileText.setAttribute("tabindex", ++tabindex);
		tabFileText.classList.add("notranslate");
		
		//tabFileItem.appendChild(document.createTextNode(fileName));
		tabFileItem.appendChild(tabFileText);
		tabFileItem.addEventListener("click", clickTab, true);
		
		// ### Protocol icons
		var reProtocol = /^(.*):\/\//;
		var matchProtocol = path.match(reProtocol);
		if(matchProtocol) {
			var icon = document.createElement("img");
			icon.setAttribute("src", "/gfx/cloud.svg");
			icon.setAttribute("width", "16");
			icon.setAttribute("height", "16");
			tabFileItem.appendChild(icon);
		}


		EDITOR.oncontextmenu(tabFileItem, contextmenu);

		if(folders.length > 1) {
			folderName = folders[folders.length-2];
		}
		else {
			folderName = fileName;
		}
		
		folderList = document.getElementById("tab_folder_list_" + folderName);
		
		if(!folderList) {
			createFolder(folderName);
			single = " single";
		}
		else {
			//console.log( "openTab: Not creating folder because folderList: (" + typeof folderList + ") " + JSON.stringify(folderList) );
			single = "";
		}
		
		tabFolderItem = document.getElementById("tab_folder_" + folderName);

		folderList.appendChild(tabFileItem);
		
		if(active) {
			
			// Make last active tab inactive!??
			
			folderList.setAttribute("class", "folderFileList active");
			
			tabFileItem.setAttribute("class", "tabFileItem active");
			tabFileItem.setAttribute("aria-selected", "true");
			
			tabFolderItem.setAttribute("class", "tabFolderItem active" + single);
			
			//console.log("file_tabs: tabFolderItem.class=" + tabFolderItem.getAttribute("class"));
			
		}
		else {
			tabFolderItem.setAttribute("class", "tabFolderItem" + single);
			
			tabFileItem.setAttribute("class", "tabFileItem");
			tabFileItem.setAttribute("aria-selected", "false");
			
		}
		
		/*
			If one childtab is active, the parent (tabFileItem) should also be active!
		*/
		var childNodes = folderList.childNodes;
		
		for(var i=0; i<childNodes.length; i++) {
			if(childNodes[i].getAttribute("class").indexOf("active") > -1) {
				tabFolderItem.setAttribute("class", "tabFolderItem active" + single);
			}
		}
		
		function keyPressOnFileTab(keydownEvent) {
			var keyCodeDelete = 46;
			//console.log("file_tabs: keyPressOnFileTab: key=" + keydownEvent.key + " keyCode=" + keydownEvent.keyCode);
			if(keydownEvent.key=="Delete" || keydownEvent.keyCode == keyCodeDelete) {
				//console.log("file_tabs: keyPressOnFileTab: Closing tab ...");
				closeTab(keydownEvent);
				return false;
			}
			return true;
		}
		
		function createFolder(folderName) {
			//console.log("createFolder: folderName=" + folderName);

			tabFolderItem = document.createElement("li");
			tabFolderItem.setAttribute("class", "tabFolderItem");
			tabFolderItem.setAttribute("id", "tab_folder_" + folderName);
			
			folderList = document.createElement("ul");
			folderList.setAttribute("class", "folderFileList");
			folderList.setAttribute("id", "tab_folder_list_" + folderName);
			
			
			tabFolderItem.setAttribute("title", "directory: " + folderName);
			tabFolderItem.appendChild(document.createTextNode(folderName));
			tabFolderItem.appendChild(folderList);
			
			tabList.appendChild(tabFolderItem);
			
		}
		
		function closeTab(ev) {
			//var closeFileButton = ev.target;
			
			//console.log("file_tabs: Closing tab for path=" + path);
			
			if(!EDITOR.files[path]) throw new Error("File path=" + path + " does not exist in EDITOR.files=" + JSON.stringify(Object.keys(EDITOR.files)));
			
			//console.log("file_tabs: saved?" + (EDITOR.files[path].isSaved));
			//console.log("file_tabs: e.ctrlKey?" + ev.ctrlKey);
			//console.log("file_tabs: closeFileButton=" + closeFileButton);
			//console.log("file_tabs: closeFileButton.class=" + closeFileButton.getAttribute("class"));
			
			
			if(!EDITOR.files[path].isSaved && !ev.ctrlKey) {
				
				closeFileButton.setAttribute("title", "Ctrl click to close "+ fileName + " without saving");
				
				//closeFileButton.setAttribute("class", "blink closeFileTab ");
				closeFileButton.classList.add("closeFileTab");
				closeFileButton.classList.add("blink");
				
				
				var yes = "Ignore changes";
				var no = "Don't close!"
				confirmBox("The file is not saved. Are you sure you want to close it !?\n(Ctrl click to close without saving)\n" + path, [yes, no], function confirmClose(answer) {
					
					if(answer == yes) {
						EDITOR.closeFile(path);
					}
					
					closeFileButton.classList.remove("blink");
				});
				
				//alertBox("File not saved.\nCtrl click to close without saving.");
				//console.log("file_tabs: closeFileButton.class=" + closeFileButton.getAttribute("class"));
				
				closeFileButton.blur();
				
			}
			else {
				EDITOR.closeFile(path);
			}
			
			return false;
			
		}
		
		function clickTab(clickEvent) {
			/*
				Issue: When closing a file via the close file button, the event bubbles down to a click on the file tab ...
				Solution: Don't switch to a closed file
			*/
			
			if(EDITOR.files.hasOwnProperty(path)) switchToFile(path);
			//else console.warn("File path=" + path + " does not exist in EDITOR.files=" + JSON.stringify(Object.keys(EDITOR.files)));
			
			clickEvent.preventDefault();
			
			return false; // Prevent browser navigation
		}
		
		function createTabList() {
			//console.log("file_tabs: createTabList!");
			tabList = document.createElement("ul");
			tabList.setAttribute("id", "tabList");
			tabList.setAttribute("class", "tabList");
			tabList.setAttribute("role", "tablist");
			tabList.setAttribute("aria-label", "File tabs");
			tabList.setAttribute("class", "noselect"); // Disable text selecting
			
			header.appendChild(tabList);
		}
		
		function contextmenu(ev) {
			//console.log("file_tabs: Showing context menu... ev.target=", ev.target);
			
			if(MAC && ev.target.className=="closeFileTab") {

				return closeTab(ev);
				
			}
			
			EDITOR.ctxMenu.show(ev || event);
			EDITOR.ctxMenu.addTemp("Close all files except this one", true, closeAllOtherFiles);
			EDITOR.ctxMenu.addTemp("Reopen last closed file", true, reopenFileTab);
			
			function reopenFileTab() {
				var filePath = closedTabs.pop();
				
				//console.log("file_tabs: reopenFileTab: filePath=" + filePath);
				
				EDITOR.openFile(filePath, function(err, file) {
if(err) alertBox(err.message);
					EDITOR.ctxMenu.hide();
				});
			}
			
			function closeAllOtherFiles(currentFile, combo) {
				
				//console.log("file_tabs: contextmenu: combo=" + JSON.stringify(combo) + " path=" + path);
				
				EDITOR.ctxMenu.hide();
				
				for(var filePath in EDITOR.files) {
					//console.log("file_tabs: contextmenu: Attempting to close filePath=" + filePath + " path=" + path);
					if(filePath == path) continue;
					if(!EDITOR.files[filePath].isSaved && !combo.ctrl) askBeforeClosing(filePath);
					else EDITOR.closeFile(filePath);
				}
				
			}
			
			function askBeforeClosing(path) {
				var yes = "Ignore changes";
				var no = "Don't close!"
				confirmBox("Unsaved changes in <b>" + path + "</b> will be lost!\nAre you sure you want to close it?(Ctrl click to close without saving)", [yes, no], function(answer) {
					if(answer == yes) EDITOR.closeFile(path);
				});
			}
		}
		
	}
	
	// TEST-CODE-START
	
	// ## Tests
	
	// Run this early, so it doesn't also fail if another test fails
	EDITOR.addTest(100, function changeFileTabOrder(callback) {
		// Close all open files
		for(var path in EDITOR.files) {
			EDITOR.closeFile(path);
		}
		
		var testFiles = ["dirA/File0", "dirA/File1", "dirB/File2", "dirB/File3", "dirB/File4"];
		
		// Open test files
		EDITOR.openFile(testFiles[0], 'File0', function(err, file) {
			EDITOR.openFile(testFiles[1], 'File1', function(err, file) {
				EDITOR.openFile(testFiles[2], 'File2', function(err, file) {
					EDITOR.openFile(testFiles[3], 'File3', function(err, file) {
						EDITOR.openFile(testFiles[4], 'File4', function(err, file) {
							
							var waitCounter = 0;
							wait();
							
							function wait() {
								if(waitCounter++ > 1000) throw new Error("Waiting for other files to close before running file-order test max waitCounter=" + waitCounter + " reached! ");
								
								var list = EDITOR.sortFileList();
								for(var i=0; i<list.length; i++) {
									if(list[i].path != testFiles[i]) {
										//console.log("file_tabs: Waiting for file to close: " + list[i].path);
										return setTimeout(wait, 100);
									}
								}
								//console.log("file_tabs: No unknown files found. Running test ...");
								return tryOrder();
							}
							
							function tryOrder() {
								
								EDITOR.currentFile = EDITOR.files["dirB/File4"];
								
								//console.log("file_tabs: order=" + EDITOR.currentFile.order);
								
								var list = EDITOR.sortFileList();
								
								if(list.length != 5) throw new Error("Unknow file in file list: " + JSON.stringify(  list.map(function(file){return file.path})  )); // We are insane! (JavaScript should be single threaded)
								
								EDITOR.currentFile.order-=1.5;
								var listA = EDITOR.sortFileList();
								if(listA[3].path != "dirB/File4") throw new Error("dirB/File4 should be fourh! listA=" + JSON.stringify( listA.map(function(file){return file.path}) )  );
								
								EDITOR.currentFile.order-=1.5;
								var listB = EDITOR.sortFileList();
								if(listB[2].path != "dirB/File4") throw new Error("dirB/File4 should be third! listB=" + JSON.stringify( listB.map(function(file){return file.path}) ));
								
								EDITOR.currentFile.order-=1.5;
								var listC = EDITOR.sortFileList();
								if(listC[1].path != "dirB/File4") throw new Error("dirB/File4 should be second! listC=" + JSON.stringify( listC.map(function(file){return file.path}) ));
								
								EDITOR.currentFile.order-=1.5;
								var listD = EDITOR.sortFileList();
								if(listD[0].path != "dirB/File4") throw new Error("dirB/File4 should be first! listD=" + JSON.stringify( listD.map(function(file){return file.path}) ));
								
								// Close test files
								for(var path in EDITOR.files) {
									EDITOR.closeFile(path);
								}
								
								callback(true);
							}
							
						});
					});
				});
			});
		});
	}); 
	
	// TEST-CODE-END
	
})();
