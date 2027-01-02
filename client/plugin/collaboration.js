(function() {
	"use strict";
	
	/*
		
		Work in progres ...
		
		
		Problem: How to get the current event.id for a file !?
		Solution: Have the server keep track of event id's for each file
		
		Problem: We don't just want to have collaboration when logging in to the same account
		Solution: Make it possible to share the session, by giving a temorary login token/password
		
		Dilemma: Should we make this into a separate mode, so we can have different functionality
		to for example Ctrl+Z (undo/redo) !?
		Or should we let this module handle all undo/redo !?
		Decision: Let this module handle all undo/redo
		
		Dilemma: Should we keep track of undo/redo history branches
		Answer: No, keep it simple!
		
		problem: Hmm, how will this work with the terminal !? Make the terminal only send to the client with the terminal !?
		solution: The terminal plugin marks the file with file.noCollaboration. Terminal events are already sent out to all client, so no other sync is needed!
		
		todo: Handle file renaming (keep history)
		
		
		Problem: When you join (late) the order is > 0 and you get a hole in the change event array
		Sulution: Allow hole in the beginning, but not in the middle
		Problem: What if the user leaves, then joins again ?
		Solutions: Allow holes. Just show a warning instead of throwing.
		
	*/
	
	var eventOrder = -1;
	var eventOrderSynced = false; // not used !? can we remove ?
	var userConnectionId = -1;
	var lastSeq = 0; // echoCounter of the last echo we got. The server numbers all messages in one order
	var pendingChanges = []; // Changes we have sent but not yet got back: {filePath, steps}
	var serverChanges = []; // Changes in the order of the server: {seq, cId, filePath, steps}
	var unseenChanges = {}; // cId: Changes that client had not yet seen when it made its own
	var playbackEdits = {}; // filePath: [{steps}] Changes made by the user during playback
	var mySyncs = {}; // filePath: The server's number for the last version of the file we sent
	var unanswered = {}; // filePath: true while we are asking the user which version to keep
	var justOpened = {}; // filePath: {edited} Files opened in collaboration mode, where others might have a newer version
	var collabMode = false;
	var ignoreFileChange = false;
	var meMaster = false;
	var connectionClosedDialog;
	var clientLeaveDialog = {}; 
	var undoRedoHistory = {}; // filePath: [{steps}] Our own changes. Up to history.index can be undone, after it redone
	var saveUndoRedoHistory = true;
	var carets = {}; // filePath: {cId, caret}
	var menu;
	var bindTest = false;
	var ignoreFileSave = "";
	var winMenuUndo, winMenuRedo, winMenuInvite, winMenuRecord, winMenuTutorials, winMenuSetAlias;
	var aliasPrompt; // The dialog that asks for an alias
	
	var recordTimeline, recordButton, playButton, isRecording = false, record = [], playbackFPS = 25;
	var playbackInterval, isPlaying = false, recordInfo, lastRecordItem = -1;
	var saveRecordButton, recordWidget, audioPlayer, soundVisualizer, mediaRecorder;
	var audioBlob, loadedAudioFile, lastRecordedMouseCaretRow = -1, lastRecordedMouseCaretCol = -1;
	var fakeMouseElement, playbackMouseSize = EDITOR.settings.gridWidth, mousePlaybackCountdown = 0, mousePlaybackPositionX = -100;
	var mousePlaybackPositionY = -100, mousePlaybackDeltaX = 0, mousePlaybackDeltaY = 0, keyComboDiv;
	var lastRecordedMouseTarget, mousePlaybackPositionLastSetX, mousePlaybackPositionLastSetY, fakeMouseElementHideTimer;
	var lastSelectEvent = {start: -1, end: -1};
	
	var targetsToBeIgnoredRegexp = [];
	var targetsToBeIgnored = [
		"canvas", 
		"discoveryBar", 
		"leftColumn",
		"tabList", 
		"windowMenu", 
		"windowMenuHeight", 
		"errorOverlay", 
		"body", 
		"footer", 
		"header", 
		"saveRecordButton", 
		"publishRecordButton", 
		"cancelRecordningButton", 
		"recordTimeline", 
		"recordningAudioPlayer", 
		"recordningSoundVisualizer", 
		"startOrStopRecordningButton", 
		"startOrStopPlaybackButton",
		"restartPlaybackButton",
		"wireframe"
	];
	
	var discoveryBarIcon;
	
	EDITOR.plugin({
		desc: "Let you see changes live while logged in from different devices. Also handles undo/redo",
		load: function loadCollaboration() {
			
			//EDITOR.addMode("collaboration", "default");
			
			//EDITOR.addRender(renderCollaborationCarets);
			//EDITOR.on("moveCaret", collabMoveCaret);
			
			recordWidget = EDITOR.createWidget(buildRecordWidget);
			
			// Inititate all files that are already open
			for(var filePath in EDITOR.files) collabFileOpen(EDITOR.files[filePath]);
			
			EDITOR.on("fileOpen", collabFileOpen);
			EDITOR.on("fileClose", collabFileClose);
			EDITOR.on("fileChange", collabFileChange);
			EDITOR.on("afterSave", callabFileSaved);
			EDITOR.on("select", collabSelectText);
			
			/*
				EDITOR.on("interaction", function(file, action, ev) {
				console.log("Interaction: " + action);
				});
			*/
			
			CLIENT.on("echo", collabHandleEcho);
			CLIENT.on("loginSuccess", collabLoginSuccess);
			CLIENT.on("clientJoin", collabJoin);
			CLIENT.on("clientLeave", collabLeave);
			CLIENT.on("connectionLost", collabConnectionLost);
			
			var Y = 89;
			var Z = 90;
			
			EDITOR.bindKey({desc: S("Redo"), charCode: Y, fun: collabRedo, combo: CTRL});
			if(MAC) EDITOR.bindKey({desc: S("Redo"), charCode: Y, fun: mac_collabRedo, combo: META});
			
			EDITOR.bindKey({desc: S("Undo"), charCode: Z, fun: collabUndo, combo: CTRL});
			if(MAC) EDITOR.bindKey({desc: S("Undo"), charCode: Z, fun: mac_collabUndo, combo: META});
			
			
			EDITOR.registerAltKey({char: "ABC", label: S("Undo"), alt: 1, fun: collabUndo}); 
			EDITOR.registerAltKey({char: "ABC", label: S("Redo"), alt: 2, fun: collabRedo});
			EDITOR.registerAltKey({char: "(", label: S("invite_collaborator"), alt: 3, fun: invite});
			
			//menu = EDITOR.ctxMenu.add("Invite collaborator", invite, 14);
			
			winMenuUndo = EDITOR.windowMenu.add(S("Undo"), [S("Edit"), 3], collabUndoViaMenu, collabUndo);
			winMenuRedo = EDITOR.windowMenu.add(S("Redo"), [S("Edit"), 3], collabRedoViaMenu, collabRedo);
			winMenuInvite = EDITOR.windowMenu.add(S("invite_collaborator"), [S("Editor"), 3], invite);
			winMenuRecord = EDITOR.windowMenu.add(S("screen_code_casting"), [S("Tools"), 100], recordWidget.show);
			winMenuTutorials = EDITOR.windowMenu.add(S("first_intro"), [S("Editor"), S("Tutorials"), S("Intro"), 1], tutorialPlayFirstIntro);
			winMenuSetAlias = EDITOR.windowMenu.add(S("set_alias"), [S("Editor"), S("Settings"), 4], setAlias);

			discoveryBarIcon = EDITOR.discoveryBar.addIcon("gfx/treaty.svg", 140, S("invite_collaborator"), "colab", inviteFromDiscoveryBar);
			// Icon created by: https://www.flaticon.com/authors/phatplus
			
			
			// TEST-CODE-START
			if(EDITOR.settings.devMode) {
				var C = 67;
				bindTest = true;
				EDITOR.bindKey({desc: "Run collaboration test suite", fun: testEditAtTheSameTime, charCode: C, combo: CTRL+SHIFT});
				EDITOR.bindKey({desc: "Run undo/redo test suite", fun: testUndoRedo, charCode: Z, combo: CTRL+SHIFT});
			}
			// TEST-CODE-END
		},
		unload: function unloadCollaboration() {
			
			//EDITOR.removeRender(renderCollaborationCarets);
			//EDITOR.removeEvent("moveCaret", collabMoveCaret);
			
			recordWidget.unload();
			//recordWidget = null;
			
			EDITOR.removeEvent("fileOpen", collabFileOpen);
			EDITOR.removeEvent("fileClose", collabFileClose);
			EDITOR.removeEvent("fileChange", collabFileChange);
			EDITOR.removeEvent("fileOpen", collabFileOpen);
			EDITOR.removeEvent("afterSave", callabFileSaved);
			EDITOR.removeEvent("select", collabSelectText);
			
			CLIENT.removeEvent("echo", collabHandleEcho);
			CLIENT.removeEvent("loginSuccess", collabLoginSuccess);
			CLIENT.removeEvent("clientJoin", collabJoin);
			CLIENT.removeEvent("clientLeave", collabLeave);
			CLIENT.removeEvent("connectionLost", collabConnectionLost);
			
			//EDITOR.ctxMenu.remove(menu);
			EDITOR.windowMenu.remove(winMenuUndo);
			EDITOR.windowMenu.remove(winMenuRedo);
			EDITOR.windowMenu.remove(winMenuInvite);
			EDITOR.windowMenu.remove(winMenuRecord);
			EDITOR.windowMenu.remove(winMenuTutorials);
			EDITOR.windowMenu.remove(winMenuSetAlias);

			
			// TEST-CODE-START
			if(bindTest) {
				EDITOR.unbindKey(testCollaboration);
				EDITOR.unbindKey(testUndoRedo);
				EDITOR.unbindKey(testEditAtTheSameTime);
			}
			// TEST-CODE-END
			
			EDITOR.unbindKey(collabRedo);
			EDITOR.unbindKey(collabUndo);
			
			EDITOR.unregisterAltKey(collabUndo);
			EDITOR.unregisterAltKey(collabRedo);
			EDITOR.unregisterAltKey(invite);
			
			EDITOR.discoveryBar.remove(discoveryBarIcon);
			
		},
		order: 100
	});
	
	function setAlias(msg) {

		//console.log("setAlias: msg=", msg);

		if(typeof msg == "string") {
			var question = msg + "\n\nSet an alias for this device to let collaborators know who you are";
		}
		else {
			var question = "Give this device an alias in order to identify it if you login from several devices";
		}

		if(aliasPrompt && aliasPrompt.div && aliasPrompt.isOpen()) {
			// Already asking (another client joined before the user answered). Asking again would make the user write the alias twice
			aliasPrompt.message = question.replace(/\n/g, "<br>");
			aliasPrompt.div.getElementsByClassName("message")[0].innerHTML = aliasPrompt.message;
			return;
		}

		var currentAlias = UTIL.getCookie("deviceAlias");

		var options = {
			code: "COLLABORATION_NOTICE"
		};

		if(currentAlias) {
			options.defaultValue = currentAlias;
		}
		else {
			options.placeholder = "Safari on Johans Macbook";
		}

		aliasPrompt = promptBox(question, options, function(answer) {
			if(!answer) return;

			UTIL.setCookie("deviceAlias", answer, 999);

			// Force alias update by logging out (alias is sent when logging in)
			CLIENT.cmd("logout", {});
			
		});

	}

	function tutorialPlayFirstIntro() {
		
	}
	
	function buildRecordWidget() {
		
		var wrap = document.createElement("div");
		
		playButton = document.createElement("button");
		playButton.setAttribute("id", "startOrStopPlaybackButton");
		playButton.classList.add("playButton");
		playButton.classList.add("button");
		playButton.classList.add("half");
		playButton.innerText = "▶ Start playback";
		playButton.onclick = startOrStopPlayback;
		wrap.appendChild(playButton);
		
		recordButton = document.createElement("button");
		recordButton.setAttribute("id", "startOrStopRecordningButton");
		recordButton.classList.add("recordButton");
		recordButton.classList.add("button");
		recordButton.classList.add("half");
		recordButton.innerText = "● Start recording";
		recordButton.onclick = startOrStopRecording;
		wrap.appendChild(recordButton);
		
		var restartButton = document.createElement("button");
		restartButton.setAttribute("id", "restartPlaybackButton");
		restartButton.classList.add("restartButton");
		restartButton.classList.add("button");
		restartButton.classList.add("half");
		restartButton.innerText = "Restart";
		restartButton.onclick = restartPlayback;
		wrap.appendChild(restartButton);
		
		soundVisualizer = document.createElement("canvas");
		soundVisualizer.setAttribute("id", "recordningSoundVisualizer");
		soundVisualizer.classList.add("soundVisualizer");
		soundVisualizer.setAttribute("width", "200");
		soundVisualizer.setAttribute("height", "26");
		wrap.appendChild(soundVisualizer);
		
		audioPlayer = document.createElement("audio");
		audioPlayer.setAttribute("id", "recordningAudioPlayer");
		audioPlayer.classList.add("audioPlayer");
		audioPlayer.setAttribute("controls", "true");
		wrap.appendChild(audioPlayer);
		
		if(!navigator.mediaDevices) {
			var inputSound = document.createElement("input");
			inputSound.setAttribute("type", "file");
			inputSound.setAttribute("accept", "audio/*");
			inputSound.setAttribute("capture", "trye");
			inputSound.addEventListener('change', function(e) {
				var file = e.target.files[0];
				audioPlayer.srcObject = file;
			});
			wrap.appendChild(inputSound);
		}
		
		var saveRecordButton = document.createElement("button");
		saveRecordButton.setAttribute("id", "saveRecordButton");
		saveRecordButton.classList.add("button");
		saveRecordButton.classList.add("half");
		saveRecordButton.innerText = "Save recording";
		saveRecordButton.onclick = saveRecord;
		wrap.appendChild(saveRecordButton);
		
		var publishRecordButton = document.createElement("button");
		publishRecordButton.setAttribute("id", "publishRecordButton");
		publishRecordButton.classList.add("button");
		publishRecordButton.classList.add("half");
		publishRecordButton.innerText = "Publish recording";
		publishRecordButton.onclick = publishRecord;
		wrap.appendChild(publishRecordButton);
		
		var cancelButton = document.createElement("button");
		cancelButton.setAttribute("id", "cancelRecordningButton");
		cancelButton.classList.add("button");
		cancelButton.classList.add("half");
		cancelButton.innerText = "Cancel";
		cancelButton.onclick = recordWidget.hide;
		wrap.appendChild(cancelButton);
		
		
		recordTimeline = document.createElement("input");
		recordTimeline.setAttribute("id", "recordTimeline");
		recordTimeline.classList.add("timeline");
		recordTimeline.setAttribute("type", "range");
		recordTimeline.setAttribute("min", 0);
		recordTimeline.setAttribute("max", 10*60*1000/playbackFPS); // 10 minutes in ms
		recordTimeline.setAttribute("value", 0);
		onRangeChange(recordTimeline, timelineChange);
		wrap.appendChild(recordTimeline);
		
		return wrap;
		
		function onRangeChange(inputRange, callback) {
if(inputRange == undefined) throw new Error("inputRange=" + inputRange);
if(typeof callback != "function") throw new Error("callback=" + callback + " (" + (typeof callback) + ")  ");

			var gotInputEvent = false;
			var currentValue = inputRange.value;
			var oldValue = 0;
			inputRange.addEventListener("input", function(e) {
				currentValue = inputRange.value;
				if(currentValue != oldValue) callback(currentValue, oldValue, e);
				oldValue = currentValue;
				gotInputEvent = true;
			});
			inputRange.addEventListener("change", function(e) {
				if(!gotInputEvent) {
					currentValue = inputRange.value;
					callback(currentValue, oldValue, e);
					oldValue = currentValue;
				}
			});
			inputRange.addEventListener("mousedown", function getOldValue(e) {
				if(!oldValue) oldValue = inputRange.value;
				inputRange.removeEventListener("mousedown", getOldValue);
			});
		}
	}
	
	function saveRecord() {
		
		var audioFilePath = UTIL.joinPaths(getHomeDir(), "/recordings/", recordInfo.startFile + ".ogg");
		
		if(!recordInfo || !record) return alertBox("Unable to save recordning. No recorded input?");
		
		if(typeof FileReader != "undefined") {
			if(audioBlob) {
				saveAudio(audioBlob, audioFilePath, function(err) {
					if(err) alertBox(err.message);
					else {
recordInfo.audioPath = audioFilePath;
					}
					saveData();
				});
			}
			else {
alertBox("No audio data!");
				saveData();
			}
		}
		else saveData();
		
		function saveData() {
			var data = {
				info: recordInfo,
				record: record
			}
			
			EDITOR.openFile(UTIL.joinPaths(getHomeDir(), "/recordings/", recordInfo.startFile + ".json"), JSON.stringify(data, null, 2));
		}
	}
	
	function saveAudio(audioBlob, audioFilePath, callback) {
		var folder = UTIL.getDirectoryFromPath(audioFilePath);
		var reader = new FileReader();
		reader.readAsDataURL(audioBlob);
		reader.onload = function gotData() {
			var base64AudioMessage = reader.result.split(',')[1];
			EDITOR.createPath(folder, function(err) {
				if(err) {
					if(callback) callback(err);
					return alertBox("Failed to create folder: " + folder + " Error: " + err.message);
				}
				//console.log("saveAudio: Created path: " + folder);
				EDITOR.saveToDisk(audioFilePath, base64AudioMessage, false, "base64", function(err, path, hash) {
					if(err) {
alertBox("Failed to save audio data! " + err.message);
						if(callback) callback(err);
						return;
					}
					loadedAudioFile = path;
					
					//console.log("saveAudio: Saved audio in path=" + path);
					
					if(callback) callback(null, path);
					
				});
			});
		};
	}
	
	function publishRecord(clickEvent) {
		
		var file = EDITOR.currentFile;
		var audioSaved = false;
		var dataSaved = false;
		
		if(recordInfo && record) {
			
			if(recordInfo.startFile == undefined || recordInfo.startFile == "undefined") {
throw new Error("recordInfo.startFile=" + recordInfo.startFile + " recordInfo=" + JSON.stringify(recordInfo, null, 2));
			}
			
			var data = {
				info: recordInfo,
				record: record
			}
			
		}
		else {
			loadRecord(file);
		}
		
		var wwwpub = UTIL.joinPaths(getHomeDir(), "/wwwpub/");
		var rootFolder = UTIL.joinPaths(wwwpub, "/recordings/");
		var audioFilePath = UTIL.joinPaths(rootFolder, recordInfo.startFile + ".ogg");
		var dataFilePath = UTIL.joinPaths(rootFolder, recordInfo.startFile + ".json");
		var dataFolder = UTIL.getDirectoryFromPath(dataFilePath);
		var publicAudioUrl = document.location.protocol + "//" + EDITOR.user.name + "." + document.location.hostname + audioFilePath.replace(wwwpub, "/");
		
		if(!data) return alertBox("No recording available! Either open a saved recordning (json) file, or make a new recording.");
		
		EDITOR.createPath(dataFolder, function(err) {
			if(err) return alertBox("Failed to create dataFolder=" + dataFolder + " Error: " + err.message);
			
			
			if(loadedAudioFile) {
				// Move the audio file to wwwpub
				EDITOR.move(loadedAudioFile, audioFilePath, whenAudioSaved);
			}
			else if(audioBlob) {
				// Save the audio file
				saveAudio(audioBlob, audioFilePath, whenAudioSaved);
			}
			else if(recordInfo.audioPath) {
				// Move the audio file to wwwpub
				EDITOR.move(recordInfo.audioPath, audioFilePath, whenAudioSaved);
			}
			else {
				alertBox("No audio data detected! Sharing recording without audio ...");
				saveDataFile(data);
			}
			
		});
		
		
		function whenAudioSaved(err) {
			if(err) {
				alertBox("Failed to save audio! dataFolder=" + dataFolder + " Error: " + err.message);
			}
			else {
				recordInfo.audioPath = publicAudioUrl;
			}
			
			saveDataFile(data);
		}
		
		function saveDataFile(data) {
			
			var dataStr = JSON.stringify(data, null, 2);
			EDITOR.saveToDisk(dataFilePath, dataStr, function(err) {
				if(err) return alertBox("Failed to save dataFilePath=" + dataFilePath + " Error: " + err.message);
				
				EDITOR.share(dataFilePath, clickEvent, function(err) {
					if(err) return alertBox("Failed to share dataFilePath=" + dataFilePath + " Error: " + err.message);
				});
				
				
			});
		}
		
		
	}
	
	function startOrStopRecording() {
		if(isRecording) stopRecording();
		else startRecordning();
	}
	
	function startOrStopPlayback() {
		if(isPlaying) stopPlayback();
		else startPlayback();
	}
	
	function stopRecording() {
		isRecording = false;
		recordButton.innerText = "● Start recordning";
		
		EDITOR.removeEvent("mouseMove", recordMouseMovement);
		EDITOR.removeEvent("mouseClick", recordMouseClick);
		EDITOR.removeEvent("fileShow", recordFileShow);
		EDITOR.removeEvent("keyPressed", recordKeyPress);
		EDITOR.removeEvent("keyDown", recordKeyCombo);
		
		// Stop the audio stream
		if(mediaRecorder) {
		mediaRecorder.stop();
			//console.log(mediaRecorder.state);
			//console.log("recorder stopped");
		// mediaRecorder.requestData();
		}
		
		/*
			var stream = audioPlayer.srcObject;
			var tracks = stream.getTracks();
			tracks.forEach(function(track) {
			track.stop();
			});
		*/
		
	}
	
	function startRecordning() {
		// todo: Better indicator that we are actually recording. Very annoying if it somehow stops recordning and we don't notice it.
		
		if(isRecording) {
			alertBox("Already recording! Click stop before retake.");
			return;
		}
		
		var file = EDITOR.currentFile;
		
		if(file.noCollaboration) return alertBox("Recording is not supported for the current opened file");
		
		if(!file) return alertBox("Need to start the recording inside a file! (no file is open)");
		if(!file.savedAs) return alertBox("The file need to be saved-as before starting a recording! (empty file is fine, we just need a name!)");
		if(!file.isSaved) return alertBox("The file need to be saved before starting a recording!");
		
		if(navigator.mediaDevices) navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(gotAudio).catch(function(err) {
			alertBox("Failed to get microphone access! Error: " + err.message);
		});
		
		if(record.length > 0) {
			var yes = "Overwrite";
			var no = "Cancel";
			confirmBox("Do you want to replace the current recording ?", [yes, no], function(answer) {
				if(answer == yes) sure();
				else if(answer == no) {
					
				}
				else throw new Error("Unknown answer=" + answer);
			});
		}
		else sure();
		
		function sure() {
			
			if(!recordInfo) recordInfo = {};
			
			recordInfo.startFile = file.path;
			recordInfo.alias = (EDITOR.user && EDITOR.user.name) || "Playback";
			
			if(!recordInfo.files) recordInfo.files = {};
			if(!recordInfo.files.hasOwnProperty(file.path)) {
				recordInfo.files[file.path] = {
					startText: file.text
				};
			}
		
		recordInfo.startDate = (new Date()).getTime();
		
		EDITOR.on("mouseMove", recordMouseMovement);
			EDITOR.on("mouseClick", recordMouseClick, {dir: "down"});
			EDITOR.on("fileShow", recordFileShow);
			EDITOR.on("keyPressed", recordKeyPress);
			EDITOR.on("keyDown", recordKeyCombo);
		
		record.length = 0; // Reset
		
			recordInfo.windowMenuEnabled = EDITOR.windowMenu.isEnabled;
			recordInfo.discoveryBarVisible = EDITOR.discoveryBar.isVisible;
			
		isRecording = true;
		recordButton.innerText = "■ Stop recordning";
			
			EDITOR.stat("recording");
		}
	}
	
	function recordKeyCombo(file, character, combo, keyDownEvent) {
		/*
			
			We are only interested into keyboard combinations, so that we can then show they combo and run the function during playback
			Don't bother trying to record/playback terminal in vim mode interaction.
			
		*/
		
		if(combo.sum == 0) return;
		if(!character) return;
		
		// When playing back, the othe ruser might have rebinded the key, we still want to fire the same function, so save the names of the keybinding functions triggered
		var matchedKeyBindings = [];
		
		var charCode = keyDownEvent.charCode || keyDownEvent.keyCode || null;
		var key = keyDownEvent.key || null;
		var keyBindings = EDITOR.keyBindings();
		for(var i=0, binding; i<keyBindings.length; i++) {
			binding = keyBindings[i];
			if( (binding.char === character || binding.charCode === charCode || binding.key === key) && // === so that undefined doesn't match null
			(binding.combo == combo.sum || binding.combo === undefined) &&
			(binding.dir == "down" || binding.dir === undefined) && // down is the default direction
			(binding.mode == EDITOR.mode || binding.mode == "*") ) {
				matchedKeyBindings.push(UTIL.getFunctionName(binding.fun));
			}
		}
		
		if(matchedKeyBindings.length == 0) {
			//console.log("recordKeyCombo: Did not find any key binding for character=" + character + " and combo=" + JSON.stringify(combo));
			return;
		}
		
		var keyComboEvent = {
			combo: combo,
			target: keyDownEvent.target.className,
			filePath: file.path,
			keyBindings: matchedKeyBindings
		};
		
		//console.log("recordKeyCombo: " + JSON.stringify(keyComboEvent, null, 2));

		record.push({date: (new Date()).getTime(), keyCombo: keyComboEvent});
	}
	
	function playbackSelect(selectEvent) {
		var filePath = playBackFile(selectEvent.filePath);
		if(!EDITOR.files.hasOwnProperty(filePath)) {
			stopPlayback();
			throw new Error("File not open? filePath=" + filePath);
		}
		var file = EDITOR.files[filePath];
		
		var start = otransform(file, {index: selectEvent.start, row: 0});
		var end = otransform(file, {index: selectEvent.end, row: 0});
		
		file.highLightTextRange(start.index, end.index);
		EDITOR.renderNeeded();
	}
	
	function playbackDeselect(deselectEvent) {
		var filePath = playBackFile(deselectEvent.filePath);
		if(!EDITOR.files.hasOwnProperty(filePath)) {
			stopPlayback();
			throw new Error("File not open? filePath=" + filePath);
		}
		var file = EDITOR.files[filePath];
		
		var start = otransform(file, {index: deselectEvent.start, row: 0});
		var end = otransform(file, {index: deselectEvent.end, row: 0});
		
		file.removeHighLightTextRange(start.index, end.index);
		EDITOR.renderNeeded();
	}
	
	function playbackDeselectAll(deselectAllEvent) {
		var filePath = playBackFile(deselectAllEvent.filePath);
		if(!EDITOR.files.hasOwnProperty(filePath)) {
			stopPlayback();
			throw new Error("File not open? filePath=" + filePath);
		}
		var file = EDITOR.files[filePath];
		
		file.removeHighlights();
		EDITOR.renderNeeded();
	}
	
	function playbackKeyCombo(keyComboEvent) {
		
		var keyDownEvent = null;
		
		var descriptions = [];
		
		//console.log("playbackKeyCombo: " + JSON.stringify(keyComboEvent, null, 2));
		
		var filePath = playBackFile(keyComboEvent.filePath);
		if(!EDITOR.files.hasOwnProperty(filePath)) {
			stopPlayback();
			throw new Error("File not open? filePath=" + filePath);
		}
		var file = EDITOR.files[filePath];
		
		var keyBindings = EDITOR.keyBindings();
		for(var i=0, binding, fName, funReturn; i<keyBindings.length; i++) {
			binding = keyBindings[i];
			fName = UTIL.getFunctionName(binding.fun);
			if(keyComboEvent.keyBindings.indexOf(fName) != -1) {
				descriptions.push(binding.desc);
				funReturn = binding.fun(file, keyComboEvent.combo);
			}
		}
		
		if(!keyComboDiv) {
			keyComboDiv = document.createElement("div");
			keyComboDiv.classList.add("playbackKeyCombo");

			var theKeyCombo = document.createElement("kbd");
			theKeyCombo.classList.add("combo");
			
			var textDescription = document.createElement("div");
			textDescription.classList.add("description");
			
			keyComboDiv.appendChild(theKeyCombo);
			keyComboDiv.appendChild(textDescription);

			document.documentElement.appendChild(keyComboDiv);
}

		keyComboDiv.childNodes[0].innerText = EDITOR.getKeyFor(keyComboEvent.keyBindings[0], keyComboEvent.combo.sum); // theKeyCombo
		keyComboDiv.childNodes[1].innerText = descriptions.join("\n"); // textDescription
		keyComboDiv.classList.remove("hidden");

setTimeout(function() {
			keyComboDiv.classList.add("hidden")
		}, 7000);
		
	}
	
	function recordKeyPress(file, character, combo, keyPressEvent) {
		// All file changes are already recorded. Only record key-presses outside the editor. eg. in html input's
		if(EDITOR.input) return ALLOW_DEFAULT;
		
		var el = keyPressEvent.target;
		
		var keyPressEvent = {
			char: character,
			target: {
				tag: el.tagName
			}
		}
		
		var target = keyPressEvent.target;
		if(el.id) target.id = el.id;
		else if(el.name) target.name = el.name;
		else throw new Error("No id or name attribute in " + target.tag + ". Can not record key press!")
		
		
		record.push({date: (new Date()).getTime(), keyPress: keyPressEvent});
		
		return ALLOW_DEFAULT;
	}
	
	function keyPressPlayback(keyPressEvent, backwards) {
		
		if(keyPressEvent.target.id) {
			var target = document.getElementById(keyPressEvent.target.id);
		}
		else if(keyPressEvent.target.name) {
			var nodes = document.getElementsByName(keyPressEvent.target.name);
			if(nodes.length > 1) {
				//console.warn("More then one item with with name=" + keyPressEvent.target.name, nodes);
				alertBox("More then one item with with name=" + keyPressEvent.target.name);
				return;
			}
			var target = nodes[0];
			
		}
		else if(keyPressEvent.target.tag) {
			var nodes = document.getElementsByTagName(keyPressEvent.target.tag);
			if(nodes.length > 1) {
				//console.warn("More then one item with with name=" + keyPressEvent.target.name, nodes);
				alertBox("More then one item with with name=" + keyPressEvent.target.name);
				return;
			}
			var target = nodes[0];
		}
		
		if(!target) {
			alertBox("Unable to find target for keyPressEvent=" + JSON.stringify(keyPressEvent));
			return;
		}
		
		if(backwards) {
			EDITOR.typeIntoElement(target, "\b");
		}
		else {
			EDITOR.typeIntoElement(target, keyPressEvent.char);
		}
	}
	
	function recordFileShow(file, lastFile) {
		
		if(!lastFile) lastFile = EDITOR.currentFile;
		
		if(lastFile) {
			record.push({date: (new Date()).getTime(), changeFile: {to: file.path, from: lastFile.path}});
		}
	}
	
	function gotAudio(stream) {
		
		document.activeElement.blur(); // Don't want keystrokes to accidentally push stop
		EDITOR.input = true;
		
		// It will take some time for the user to allow the audio capture, so reset the start date to when we start recording!
		recordInfo.startDate = (new Date()).getTime();
		
		var chunks = [];
		
		mediaRecorder = new MediaRecorder(stream);
		
		visualize(stream);
		
		mediaRecorder.start();
		//console.log(mediaRecorder.state);
		//console.log("recorder started");
		
		mediaRecorder.onstop = function(e) {
			//console.log("data available after MediaRecorder.stop() called.");
			
			audioPlayer.controls = true;
			audioBlob = new Blob(chunks, { 'type' : 'audio/ogg; codecs=opus' });
			chunks = [];
			var audioURL = window.URL.createObjectURL(audioBlob);
			audioPlayer.src = audioURL;
			//console.log("recorder stopped");
			
		}
		
		mediaRecorder.ondataavailable = function(e) {
			chunks.push(e.data);
		}
		
	}
	
	function visualize(stream) {
		var audioCtx = new (window.AudioContext || webkitAudioContext)();
		var canvasCtx = soundVisualizer.getContext("2d");
		
		var source = audioCtx.createMediaStreamSource(stream);
		
		var analyser = audioCtx.createAnalyser();
		analyser.fftSize = 2048;
		var bufferLength = analyser.frequencyBinCount;
		var dataArray = new Uint8Array(bufferLength);
		
		source.connect(analyser);
		//analyser.connect(audioCtx.destination);
		
		draw();
		
		var fillColor = "#555";
		var strokeColor = "#fff";
		
		function draw() {
			var WIDTH = soundVisualizer.width;
			var HEIGHT = soundVisualizer.height;
			
			requestAnimationFrame(draw);
			
			analyser.getByteTimeDomainData(dataArray);
			
			canvasCtx.fillStyle = fillColor;
			canvasCtx.fillRect(0, 0, WIDTH, HEIGHT);
			
			canvasCtx.lineWidth = 1;
			canvasCtx.strokeStyle = strokeColor;
			
			canvasCtx.beginPath();
			
			var sliceWidth = WIDTH * 1.0 / bufferLength;
			var x = 0;
			
			
			for(var i = 0; i < bufferLength; i++) {
				
				var v = dataArray[i] / 128.0;
				var y = v * HEIGHT/2;
				
				if(i === 0) {
					canvasCtx.moveTo(x, y);
				} else {
					canvasCtx.lineTo(x, y);
				}
				
				x += sliceWidth;
			}
			
			canvasCtx.lineTo(soundVisualizer.width, soundVisualizer.height/2);
			canvasCtx.stroke();
			
		}
	}
	
	function recordMouseMovement(mouseX, mouseY, target, mouseMoveEvent) {
		
		if(target.className == "fileCanvas") {
			var file = EDITOR.currentFile;
			
			var grid = file.rowColFromMouse(mouseX, mouseY);
			
			// Index is needed for the transform
			//console.log("recordMouseMovement: row=" + grid.row + " col=" + grid.col);
			if(grid.row >= 0 && file.rows.length-1 >= grid.row) {
				if(grid.col >= 0 && file.rowLength(grid.row)-1 >= grid.col) {
					var index = file.getIndexFromRowCol(grid.row, grid.col);
				}
				else {
					if(file.rows.length-1 == grid.row) {
						if(file.rowLength(grid.row) > 0) var index = file.rowEnd(grid.row) - 1;
						else var index = file.rowStart(grid.row);
					}
					else var index = file.rows[grid.row+1].startIndex;
				}
			}
			else var index = -1;
			
			if(grid.row != lastRecordedMouseCaretRow || grid.col != lastRecordedMouseCaretCol) {
				var mouseEvent = {
					index: index, 
					row: grid.row,
					col: grid.col
				};
			}
			
			lastRecordedMouseCaretRow = grid.row;
			lastRecordedMouseCaretCol = grid.col;
		}
		else {
			
			var mouseTarget = findMouseTarget(target, "move");
			
			if(mouseTarget) {
				
				var mouseEvent = {
					target: mouseTarget
				};
				
				lastRecordedMouseTarget = target;
			}
		}
		
		if(mouseEvent) {
			mouseEvent.type = "move";
			record.push({date: (new Date()).getTime(), mouse: mouseEvent});
		}
		
	}
	
	
	
	function recordMouseClick(mouseX, mouseY, caret, mouseDirection, button, target, keyboardCombo, mouseDownEvent) {
		
		//console.log("recordMouseClick: button=" + button + " mouseDirection=" + mouseDirection + "");
		
		if(target.className == "fileCanvas") {
			var file = EDITOR.currentFile;
			var grid = file.rowColFromMouse(mouseX, mouseY);
			var mouseClick = {
				row: grid.row,
				col: grid.col,
				mouseButton: button,
				keyboardCombo: keyboardCombo,
				type: "click"
			};
			
			//console.log("recordMouseClick: row=" +  grid.row + " col=" +  grid.col);
			
			recordDeselect(file, file.selected);
			
		}
		else {
			var mouseTarget = findMouseTarget(target, "click");
			
			if(mouseTarget) {
				
				var mouseClick = {
					target: mouseTarget,
					mouseButton: button,
					keyboardCombo: keyboardCombo,
					type: "click"
				};
				
				//console.log("recordMouseClick: mouseTarget=" + JSON.stringify(mouseTarget));
			}
			else if(target.id != "startOrStopRecordningButton") {
				//console.warn("Failed to find a suitable target for mouse click: target:", target)
				alertBox("Failed to find a suitable target for mouse click: id=" + target.id + " tagName=" + target.tagName + " type=" + target.type + " value=" + target.value + " innerText=" + target.innerText);
			}
		}
		
		if(mouseClick) record.push({date: (new Date()).getTime(), mouse: mouseClick});
		
		return true;
	}
	
	function findMouseTarget(target, type, recursion, last) {
		// Find the click target, it can be an ID or a tagName and innerText
		
		if(recursion == undefined) recursion = 0;
		else recursion++;
		
		if(!target) {
			//console.log("findMouseTarget: target=" + target + " recursion=" + recursion + " last=" + JSON.stringify(last) + " (no more parent nodes to check)");
			
			if(last) return last;
			else return null;
		}
		
		if(type == "move") {
			// No need to record same target over and over
			if(target == lastRecordedMouseTarget) {
				//console.log("findMouseTarget: target=", target, " is same as lastRecordedMouseTarget");
				return null;
			}
			
			// Ignore if target is a parent of last target to prevent mouse from jumping in playback
			var allChildren = target.getElementsByTagName("*");
			for(var i=0; i<allChildren.length; i++) {
				if(allChildren[i] == lastRecordedMouseTarget) {
					//console.log("findMouseTarget: target=", target, " is a parent/grandparent for lastRecordedMouseTarget=", lastRecordedMouseTarget);
					return null;
				}
			}
		}
		
		if(recursion > 100) throw new Error( "Max recursion reached! target=" + UTIL.objInfo(target, true) );
		
		var id = target.id;
		var mouseTarget = {};
		var tag = target.tagName;
		
		if(tag == "HTML" || tag == "BODY") {
			//console.log("findMouseTarget: Giving up because tag=" + tag);
return null;
		}
		
		if(id) {
			if(targetsToBeIgnored.indexOf(id) != -1) {
				//console.log("findMouseTarget: Ignoring id=" + id);
				return findMouseTarget(target.parentNode, type, recursion, last);
			}
			
			for(var i=0; i<targetsToBeIgnoredRegexp.length; i++) {
				if(id.match( targetsToBeIgnoredRegexp[i] )) {
					//console.log("findMouseTarget: Regexp ignoring id=" + id);
					return findMouseTarget(target.parentNode, type, recursion, last);
				}
			}
			
			mouseTarget.id = id;
			mouseTarget.tag = tag; // Save tag for debugging
			//console.log("findMouseTarget: Found id=" + id + " with tag=" + tag);
return mouseTarget;
		}
		
		
		var innerText = typeof target.innerText == "string" && target.innerText.trim();
		
		if(tag && typeof innerText == "string" && innerText.length > 0) {
			// Is it unique ?
			var elements = document.getElementsByTagName(tag);
			var elementsWithText = 0;
			for(var i=0; i<elements.length; i++) {
				if(elements[i].innerText.trim() == innerText) elementsWithText++;
			}
			if(elementsWithText == 1) {
				mouseTarget.tag = tag;
				mouseTarget.text = innerText;
				//console.log("findMouseTarget: Found tag=" + tag + " innerText=" + innerText + " type=" + target.type);
				// We prefer id over tag and innerText, so keep looking until we find and id, or use last
				if(type == "move") return mouseTarget; // Prefer upper most element when recordning mouse movements
				else if(type == "click") {
					// Prefer elements that has click handlers if we are recordning clicks
					if(typeof target.onclick == "function") return mouseTarget;
					
					// Buttons is always good for click events
					if(tag == "BUTTON") return mouseTarget;
					
				}
				
				return findMouseTarget(target.parentNode, type, recursion, last ? last : mouseTarget);
			}
		}
		else if(tag == "INPUT" && (target.type=="button" || target.type=="submit") && target.value) {
			mouseTarget.tag = tag;
			mouseTarget.text = target.value;
			return mouseTarget;
		}
		else if(tag == "BUTTON" && innerText) {
			mouseTarget.tag = tag;
			mouseTarget.text = innerText;
			return mouseTarget;
		}
		
		//console.log("findMouseTarget: Not suitable id=" + id + " tag=" + tag + " innerText=" + innerText + " value=" + target.value);
		
		// Does it have any click/mouseover/mousedown handlers ?
		
		
		return findMouseTarget(target.parentNode, type, recursion, last);
		
	}
	
	
	function recordFileChange(file, fileChangeEvent) {
		
		if(!recordInfo.files.hasOwnProperty(file.path)) {
recordInfo.files[file.path] = {
				startText: file.text
			};
		}
		
		record.push({date: (new Date()).getTime(), change: fileChangeEvent});
	}
	
	function stopPlayback() {
		isPlaying = false;
		audioPlayer.pause();
		clearInterval(playbackInterval);
		playButton.innerText = "▶ Start playback";
		if(fakeMouseElement) fakeMouseElement.classList.add("hidden");
	}
	
	function isRecordJson(file) {
		if(!file) return null;
		
		var ext = UTIL.getFileExtension(file.path);
		if(ext != "json") return null;
		
		var reRecord = /"record": \[/;
		if(!file.text.match(reRecord)) return null;
		
		try {
			var data = JSON.parse(file.text);
		}
		catch(err) {
			//console.warn("Parse failed: " + err.message);
			return null;
		}
		
		if(!data) return null;
		if(!data.info) return null;
		if(!data.record) return null;
		
		return data;
	}
	
	function loadRecord(fileOrData) {
		
		if(fileOrData instanceof File) {
var file = fileOrData;
		}
		else if(typeof fileOrData == "object" && fileOrData != null) {
			var data = fileOrData;
		}
		else if(fileOrData == undefined) {
			var file = EDITOR.currentFile;
		}
		else {
			throw new Error("Unable to load record: " + fileOrData); 
		}
		
		if(file && !data) {
			var data = isRecordJson(file);
		}
		
		if(data) {
			record = data.record;
			recordInfo = data.info;
			
			recordTimeline.value = 0;
			
			setTimelineMax();
		}
		
	}
	
	function initPlayback(file, callback) {
		
		var error = null;
		
		// typeof File == "object"
		if(typeof file == "function" && callback == undefined) {
			callback = file;
			file = EDITOR.currentFile;
		}
		
		//console.log("initPlayback!");
		
		// Load playback record if it's not yet loaded
		if(!recordInfo) loadRecord(file);
		
		if(!recordInfo) return callback(new Error(UTIL.getFilenameFromPath(file.path) + " doesn't seem to be a editor recording (JSON log)" ));
		
		if(record.length == 0) {
			var error = new Error("Current opened file doesn't seem to be a editor recording (json log). And there are no editor recording already loaded.");
			error.code = "NO_RECORD";
			return callback(error);
		}
		
		// Rest if user has put the recordTimeline range to start position, or if it's at the end position
		if(recordTimeline.value == 0 || lastRecordItem >= record.length-1) {
			lastRecordItem = -1; // first "frame" is 0, so -1 means it has not yet started playing
		}
		
		if(lastRecordItem == -1) {
			resetPlayback(function(err) {
				if(err) return callback(err);
				else callback(null);
			});
		}
		else return callback(null);
		
	}
	
	function restartPlayback() {
		stopPlayback();
		lastRecordItem = -1; // first "frame" is 0, so -1 means it has not yet started playing
		recordTimeline.value = 0;
		seekAudio();
	}
	
	function resetPlayback(callback) {
		
		// Because the playback might have opened these
		EDITOR.ctxMenu.hide(); 
		EDITOR.windowMenu.hide();
		
		if(recordInfo.windowMenuEnabled) EDITOR.windowMenu.enable();
		if(recordInfo.discoveryBarVisible) EDITOR.discoveryBar.show();
		
		// ### Open files for playback
		var filesToReset = 0;
		var filesReset = 0;
		var filePath, file;
		var startText;
		for(var origFilePath in recordInfo.files) {
			filePath = playBackFile(origFilePath);
			filesToReset++;
			startText = recordInfo.files[origFilePath].startText;
			
			// Save file changes made by the user during the playback in order to transform the playback events
			playbackEdits[filePath] = [];
			
			if(EDITOR.files.hasOwnProperty(filePath)) {
				file = EDITOR.files[filePath];
				file.reload(startText);
				filesReset++;
			}
			else {
				EDITOR.openFile(filePath, startText, function(err, file) {
					filesReset++;
					if(err) return callback(new Error("Unable to reset filePath=" + filePath + " Error: " + err.message));
					else allFilesResetMaybe();
				});
			}
		}
		
		allFilesResetMaybe();
		
		function allFilesResetMaybe() {
			
			if(filesReset == filesToReset) callback(null);
			//else console.log("Done resetting " + filesReset + " of " + filesToReset + " files");

		}
	}
	
	function loadAudio(audioPlayer, audioFilePath, callback) {
		console.trace("Loading audio file " + audioFilePath + " ...");
		
		if(audioFilePath.match(/^https?:/i)) {
			audioPlayer.src = audioFilePath;
			
			// The file loads, but audioPlayer.onloadeddata doesn't fire ...
			
			//console.log("Loading audio from web url:" + audioFilePath + " audioPlayer.readyState=" + audioPlayer.readyState);
			
			var wait = function wait() {
				var waitInterval = setInterval(function() {
					//console.log("audioPlayer.readyState=" + audioPlayer.readyState);
					
					var HAVE_ENOUGH_DATA = 4;
					
					if(audioPlayer.readyState == HAVE_ENOUGH_DATA) {
						clearInterval(waitInterval);
						done(null);
					}
					
				}, 100);
			}
			
			wait();
			
		}
		else {
			
			//console.log("Loading audio from disk:" + audioFilePath + " audioPlayer.readyState=" + audioPlayer.readyState);
			
			audioPlayer.onloadeddata = function audioLoadedEvent() {
				done(null);
			};
			
			// couln't find a way to decode a binary string to something the audio player can understand, but it can however understand base64!'
			EDITOR.readFromDisk(audioFilePath, false, "base64", function(err, path, data, hash) {
				if(err) {
					var error = new Error("Unable to read " + audioFilePath + " Error: " + err.message);
					return done(error);
				}
				
				var audioData = data;
				
				//console.log("Audio file loaded! path=" + path + " audioData=" + (typeof audioData) + " isAraray?" + Array.isArray(audioData) + " data.length=" + audioData.length);
				
				if(BROWSER == "Chrome") {
					var audioBlob = base64toBlob(audioData, 'audio/ogg; codecs=opus')
					var audioURL = window.URL.createObjectURL(audioBlob);
					audioPlayer.src = audioURL;
				}
				else {
					audioPlayer.src = getEncodedString(audioData);
				} 
				
				/*
					var context = new AudioContext();
					var source = context.createBufferSource();
					context.decodeAudioData(audio.data, function(buffer) {
					source.buffer = buffer;
					}, null);
				*/
				
				//var buffer = str2ab(audioData);
				
				//var audioBlob = new Blob(audioData, { 'type' : 'audio/ogg; codecs=opus' });
				//var audioURL = window.URL.createObjectURL(audioData);
				//audioPlayer.src = audioURL;
				
				
				
				loadedAudioFile = path;
				
				
				function getEncodedString(str) {
					return 'data:audio/audio/ogg;base64,' + str;
				}
				
				function base64toBlob(base64Data, contentType) {
					contentType = contentType || '';
					var sliceSize = 1024;
					var byteCharacters = atob(base64Data);
					var bytesLength = byteCharacters.length;
					var slicesCount = Math.ceil(bytesLength / sliceSize);
					var byteArrays = new Array(slicesCount);
					
					for (var sliceIndex = 0; sliceIndex < slicesCount; ++sliceIndex) {
						var begin = sliceIndex * sliceSize;
						var end = Math.min(begin + sliceSize, bytesLength);
						
						var bytes = new Array(end - begin);
						for (var offset = begin, i = 0; offset < end; ++i, ++offset) {
							bytes[i] = byteCharacters[offset].charCodeAt(0);
						}
						byteArrays[sliceIndex] = new Uint8Array(bytes);
					}
					return new Blob(byteArrays, { type: contentType });
				}
				
				function str2ab(str) {
					var buf = new ArrayBuffer(str.length*2); // 2 bytes for each char
					var bufView = new Uint16Array(buf);
					for (var i=0, strLen=str.length; i < strLen; i++) {
						bufView[i] = str.charCodeAt(i);
					}
					return buf;
				}
				
				
			});
		}
		
		function done(err) {
			audioPlayer.onloadeddata = null; // Prevent the event from firing when stopping a recording
			callback(err);
			callback = null;
		}
	}
	
	function startPlayback() {
		
		
		var alreadyStarted = false;
		
		//console.log("startPlayback!");
		
		var audioLoadedSuccessfully = false;
		
		if(!recordInfo) loadRecord();
		
// todo: If there is no record loaded, ask the user if he/she want's an intro about screen-casting
		if(!recordInfo) return alertBox("Unable to start playback. Try opening a record .json file, or Start recordning your own.");
		
isPlaying = true;

		//console.log("audioPlayer.readyState=" + audioPlayer.readyState);
		if(recordInfo.audioPath && loadedAudioFile != recordInfo.audioPath) {
			loadAudio(audioPlayer, recordInfo.audioPath, function(err) {
				if(err) alertBox(err);
				else audioLoadedSuccessfully = true;
				
				init();
			});
		}
		else {
			//console.warn("No audio record found recordInfo.audioPath=" + recordInfo.audioPath + " or audio already loaded loadedAudioFile=" + loadedAudioFile);
			init();
		}
		function init() {
			initPlayback(EDITOR.currentFile, start);
		}
		
		function start(err) {
			if(err) {
				if(err.code == "NO_RECORD") playAudio();
				
				return alertBox(err.message);
			}
			
			if(alreadyStarted) throw new Error("Playback already started!");
			
			alreadyStarted = true;
			
			setTimelineMax();
			
			showPlaybackFile(recordInfo.startFile);
			
			playbackInterval = setInterval(playProgress, 1000/playbackFPS);
			playButton.innerText = "■ Stop playback";
			
			playAudio();
			
			EDITOR.stat("playback");
			
		}
		
		function playAudio() {
			seekAudio();
			audioPlayer.play();
		}
	}
	
	function setTimelineMax() {
		
		// Note: Audio might still be loading (audioPlayer.duration=undefined)
		
		// Max value should be total ticks = "total record time" / "time per tick"
		// Time per tick is 1000/playbackFPS
		
		var totalRecordTimeAudio = (audioPlayer && isFinite(audioPlayer.duration)) ? audioPlayer.duration * 1000 : 0; // ms
		var lastItem = record[record.length-1];
		var totalRecordTimeRecord = lastItem.date-recordInfo.startDate; // ms
		var totalRecordTime = Math.max(totalRecordTimeAudio, totalRecordTimeRecord);
		
		recordTimeline.max = Math.ceil(totalRecordTime / (1000/playbackFPS)) + 1;
		
		//console.log("setTimelineMax: recordInfo.startDate=" + recordInfo.startDate + " totalRecordTime=" + totalRecordTime + " totalRecordTimeAudio=" + totalRecordTimeAudio + " totalRecordTimeRecord=" + totalRecordTimeRecord + " record.length=" + record.length + " recordTimeline.max=" + recordTimeline.max + " playbackFPS=" + playbackFPS + "");
		
		if(isNaN(recordTimeline.max) || !UTIL.isNumeric(recordTimeline.max) || !isFinite(parseInt(recordTimeline.max))) {
			throw new Error("recordTimeline.max=" + recordTimeline.max + " playbackFPS=" + playbackFPS + " totalRecordTimeAudio=" + totalRecordTimeAudio + " totalRecordTimeRecord=" + totalRecordTimeRecord + " lastItem.date=" + lastItem.date + " recordInfo.startDate=" + recordInfo.startDate);
		}
		
	}
	
	function seekAudio() {
		
		// Note: audioPlayer.currentTime is in seconds, not milli-seconds!
		try { // IE11 will throw "InvalidStateError"
			audioPlayer.currentTime = parseInt(recordTimeline.value) * 1000/playbackFPS / 1000;
		}
		catch(err) {
			console.error(err);
		}
		
		//console.log("seekAudio: recordTimeline.value=" + recordTimeline.value + " playbackFPS=" + playbackFPS + " audioPlayer.currentTime=" + audioPlayer.currentTime + "s");
		
	}
	
	function playProgress() {
		
		if(isNaN(parseInt(recordTimeline.value))) {
			stopPlayback();
			throw new Error("Not a number: recordTimeline.value=" + recordTimeline.value + " lastRecordItem=" + lastRecordItem + " record.length=" + record.length + "");
		}
		
		recordTimeline.value = parseInt(recordTimeline.value) + 1;
		
		
		mousePlaybackAnimation();
		
		if(lastRecordItem+1 >= record.length) {
			stopPlayback();
			return;
		}
		
		var file, filePath;
		
		//console.log("recordInfo.startDate=" + recordInfo.startDate + " record.length=" + record.length + " record[" + lastRecordItem + "+1].date=" + record[lastRecordItem+1].date + " diff=" + (record[lastRecordItem+1].date-recordInfo.startDate) + " time-line=" + (recordTimeline.value*1000/playbackFPS) + " recordTimeline.max=" + recordTimeline.max);
		
		// Interval time is 1000/playbackFPS
		// recordTimeline.value is incremented every 1000/playbackFPS ms
		// One tick in recordTimeline.value is roughly 1000/playbackFPS ms
		// X time-line ticks is around X*1000/playbackFPS ms
		
		var fileChangeEvent;
		
		while(lastRecordItem+1 < record.length && record[lastRecordItem+1].date <= (recordInfo.startDate+parseInt(recordTimeline.value)*1000/playbackFPS) ) {
			lastRecordItem++;
			
			if(parseInt(recordTimeline.value) > parseInt(recordTimeline.max)) {
				stopPlayback();
				throw new Error("recordTimeline.value=" + recordTimeline.value + " recordTimeline.max=" + recordTimeline.max + " lastRecordItem=" + lastRecordItem + " record.length=" + record.length + " ");
			}
			
			fileChangeEvent = record[lastRecordItem].change;
			
			if(fileChangeEvent) {
				
				filePath = playBackFile(fileChangeEvent.filePath);
				if(!EDITOR.files.hasOwnProperty(filePath)) {
					alertBox("File closed ? " + filePath);
					stopPlayback();
					return;
				}
				file = EDITOR.files[filePath];
				
				playbackChange(file, fileChangeEvent, false, false);
				
				// Show the playback caret !?
				
			}
			if(record[lastRecordItem].mouse) mousePlayback(record[lastRecordItem].mouse);
			if(record[lastRecordItem].changeFile) showPlaybackFile(record[lastRecordItem].changeFile.to);
			if(record[lastRecordItem].keyPress) keyPressPlayback( record[lastRecordItem].keyPress );
			if(record[lastRecordItem].keyCombo) playbackKeyCombo( record[lastRecordItem].keyCombo );
			if(record[lastRecordItem].select) playbackSelect( record[lastRecordItem].select );
			if(record[lastRecordItem].deselect) playbackDeselect( record[lastRecordItem].deselect );
			
		}
		
	}
	
	function showPlaybackFile(originalFilePath) {
		var filePath = playBackFile(originalFilePath);
		if(!EDITOR.files.hasOwnProperty(filePath)) {
			//alertBox("File closed ? " + filePath);
			
			//console.warn("showPlaybackFile: Unable to show playback originalFilePath=" + originalFilePath + " because it can not be found in opened files!");
			
			stopPlayback();
			return;
		}
		var file = EDITOR.files[filePath];
		//console.log("showPlaybackFile: Showing file.path=" + file.path);
		EDITOR.showFile(file);
	}
	
	function playBackFile(filePath) {
		// Prevent playback from overwriting existing files
		
		var playbackDir = UTIL.joinPaths(getHomeDir(), "/playback/");
		
		if(UTIL.isInFilePath(filePath, playbackDir)) {
			// Note: The recorder might move the mouse over /foo/bar, but when playing back
			//console.warn("Path already in playback folder: filePath=" + filePath);
			return filePath;
		}
		
		return UTIL.prependDir(filePath, playbackDir);
	}
	
	function mousePlayback(mouseEvent, instant) {
		
		var row = mouseEvent.row;
		var col = mouseEvent.col;
		var target = mouseEvent.target;
		
		//console.log("mousePlayback: row=" + row + " col=" + col + " target=" + JSON.stringify(target));
		
		// Create a fake-mouse element if one does not already exist, and show it if it's hidden
		// Don't bother checking if there actually are any mouse playback events
		if(!fakeMouseElement) {
			fakeMouseElement = document.createElement("div");
			fakeMouseElement.classList.add("fakeMouseElement");
			fakeMouseElement.style.width = playbackMouseSize + "px";
			fakeMouseElement.style.height = playbackMouseSize + "px";
			
			document.documentElement.appendChild(fakeMouseElement);
		}
		fakeMouseElement.classList.remove("hidden");
		
		if(row != undefined && col != undefined) {
			
			// We actually have to transform mouse positions too! 
			// Even if they are just screen coordinates, the "tutorial" might point to a special word that might have moved elsewhere!
			
			var file = EDITOR.currentFile;
			if(playbackEdits[file.path] && mouseEvent.index != undefined) {
				var caret = file.createCaret(Math.min(playbackIndex(file.path, mouseEvent.index), file.text.length));
				row = caret.row;
				col = caret.col;
			}
			
			
			var indentation = file.rows[row] && file.rows[row].indentation || 0;
			var indentationWidth = indentation * EDITOR.settings.tabSpace;
			var top = EDITOR.settings.topMargin + row * EDITOR.settings.gridHeight;
			var middle = top + Math.floor(EDITOR.settings.gridHeight/2);
			var left = EDITOR.settings.leftMargin + Math.max(0, indentationWidth - file.startColumn + col) * EDITOR.settings.gridWidth;
			var rect = EDITOR.canvas.getBoundingClientRect();
			
			//console.log("mousePlayback: indentation=" + indentation + " indentationWidth=" + indentationWidth + " top=" + top + " middle=" + middle + " left=" + left + " rect=" + JSON.stringify(rect) + "  ");
			
			var mouseX = Math.round(rect.left + left + EDITOR.settings.gridWidth/2);
			var mouseY = rect.top + middle;
			
		}
		else if(target) {
			var targetElement = getMouseTargetElement(target);

			if(!targetElement) {
				//console.warn("When playing back mouse event.type=" + mouseEvent.type + " was unable to locate target=" + JSON.stringify(target));
				return;
			}

			var rect = targetElement.getBoundingClientRect();
			
			var mouseX = Math.round(rect.left + targetElement.offsetWidth/2);
			var mouseY = Math.round(rect.top + targetElement.offsetHeight/2);
			
		}
		else {
			stopPlayback();
			throw new Error("mouseEvent=" + JSON.stringify(mouseEvent));
		}
		
		if(!UTIL.isNumeric(mouseX) || !UTIL.isNumeric(mouseY)) throw new Error("mouseX=" + mouseX + " mouseY=" + mouseY + " rect=" + JSON.stringify(rect));
		
		fakeMouseElement.classList.remove("hidden");
		
		if(mouseEvent.type == "move") {
			
			if(targetElement) {
				fireEvent( targetElement, "mouseover" );
			}
			
			if(mousePlaybackPositionX == -100 && mousePlaybackPositionY == -100) instant = true;
			
			mousePlaybackPositionLastSetX = mouseX;
			mousePlaybackPositionLastSetY = mouseY;
			
			mousePlaybackAnimation(mouseX, mouseY, instant);
			
			
		}
		else if(mouseEvent.type == "click") {
			
			if(mouseEvent.row != undefined && mouseEvent.col != undefined) {
				// Click on canvas
				var LEFT_CLICK = 0;
				var RIGHT_CLICK = 2;
				if(mouseEvent.mouseButton != LEFT_CLICK) {
					// Editor is hard coded to show the context meny when you click with anything but the main mouse button
					EDITOR.ctxMenu.show(targetElement);
				}
				else {
					EDITOR.ctxMenu.hide();
					EDITOR.windowMenu.hide();
				}
			}
			else if(targetElement) {
				targetElement.focus();
				fireEvent( targetElement, "click" );
			}
			
			// Animate
			if(fakeMouseElement) {
				fakeMouseElement.classList.add("click");
				playbackMouseSize = playbackMouseSize * 2;
				fakeMouseElement.style.width = playbackMouseSize + "px";
				fakeMouseElement.style.height = playbackMouseSize + "px";
				setTimeout(function() {
					fakeMouseElement.classList.remove("click");
					playbackMouseSize = Math.floor(playbackMouseSize / 2);
					fakeMouseElement.style.width = playbackMouseSize + "px";
					fakeMouseElement.style.height = playbackMouseSize + "px";
				}, 200);
			}
			
			mousePlaybackPositionLastSetX = mouseX;
			mousePlaybackPositionLastSetY = mouseY;
			mousePlaybackAnimation(mouseX, mouseY, true);
			
		}
		else throw new Error("Unknown mouse event type=" + mouseEvent.type + " in mouseEvent=" + JSON.stringify(mouseEvent));
		
		
		
		
	}
	
	function getMouseTargetElement(target) {
		
		if(target.id != undefined) {
			if(targetsToBeIgnored.indexOf(target.id) != -1) return null;
			
			return document.getElementById(target.id);
		}
		
		var elements = document.getElementsByTagName(target.tag);
		var elementsWithText = 0;
		var targetElement;
		for(var i=0; i<elements.length; i++) {
			if(elements[i].innerText.trim() == target.text || elements[i].value == target.text) {
				elementsWithText++;
				targetElement = elements[i];
			}
		}
		
		if(elementsWithText == 1) return targetElement;
		else if(elementsWithText > 1) {
			//console.warn("There exist more then one element with tag=" + target.tag + " and text=" + target.text);
			return targetElement;
		}
		
		return null;
		
	}
	
	function fireEvent( el, eventName ) {
		if(el == undefined) throw new Error("fireEvent: el=" + el + ". A target element need to be specified in first argument!");
		
		var onname = 'on' + eventName;
		
		if(typeof el.dispatchEvent == "function") {
			if(typeof Event == "function") {
				var evObj = new Event(eventName);
			}
			else if(typeof document.createEvent == "function") {
				var evObj = document.createEvent( 'Events' );
				evObj.initEvent( eventName, true, false );
			}
			else throw new Error("Unable to create a new event! Event and document.createEvent are not supported by " + BROWSER);
			
			//console.log("Dispatching to el=", el, " eventName=" + eventName + " evObj=", evObj);
			el.dispatchEvent( evObj );
		}
		else if(typeof el.fireEvent == "function") {
			//console.log("Firing onname=" + onname + " on el=", el);
			el.fireEvent( onname );
		}
		else if(el.hasOwnProperty(onname)) {
			//console.log("Calling onname=" + onname + " on el=", el);
			el[onname]();
		}
		else throw new Error("No means to trigger eventName=" + eventName + " on el=" + UTIL.objInfo(el, true) + " in BROWSER=" + BROWSER);
	}
	
	function mousePlaybackAnimation(newDestX, newDestY, instant) {
		
		//console.log("mousePlaybackAnimation: newDestX=" + newDestX + " newDestY=" + newDestY + " instant=" + instant)
		
		if(instant) {
			if(!UTIL.isNumeric(newDestX) || !UTIL.isNumeric(newDestY)) throw new Error("mousePlaybackAnimation: newDestX=" + newDestX + " newDestY=" + newDestY + " instant=" + instant);
			
			mousePlaybackPositionX = newDestX;
			mousePlaybackPositionY = newDestY;
			mousePlaybackDeltaX = 0;
			mousePlaybackDeltaY = 0;
			mousePlaybackCountdown = 1;
		}
		else if(newDestX != undefined && newDestY != undefined) {
			var countdown = 10; // Mouse smoothness
			
			mousePlaybackDeltaX = (newDestX - mousePlaybackPositionX) / countdown;
			mousePlaybackDeltaY = (newDestY - mousePlaybackPositionY) / countdown;
			
			mousePlaybackCountdown = countdown;
		}
		
		if(mousePlaybackCountdown > 0) {
			mousePlaybackPositionX = Math.round(mousePlaybackPositionX + mousePlaybackDeltaX);
			mousePlaybackPositionY = Math.round(mousePlaybackPositionY + mousePlaybackDeltaY);
			
			//console.log("mousePlaybackAnimation: mousePlaybackPositionX=" + mousePlaybackPositionX + " mousePlaybackPositionY=" + mousePlaybackPositionY + " mousePlaybackDeltaX=" + mousePlaybackDeltaX + " mousePlaybackDeltaY=" + mousePlaybackDeltaY);
			
			mousePlaybackCountdown--;
			
			if(mousePlaybackCountdown == 0) {
				// Because we are rounding the position it will be off, so we need to set it often
				mousePlaybackPositionX = mousePlaybackPositionLastSetX;
				mousePlaybackPositionY = mousePlaybackPositionLastSetY;
			}
			
			fakeMouseElement.style.left = Math.round(mousePlaybackPositionX - playbackMouseSize/2) + "px";
			fakeMouseElement.style.top = Math.round(mousePlaybackPositionY - playbackMouseSize/2) + "px";
			
		}
		
		if(isNaN(mousePlaybackPositionX) || isNaN(mousePlaybackPositionY)) {
			stopPlayback();
			throw new Error("mousePlaybackPositionX=" + mousePlaybackPositionX + " mousePlaybackPositionY=" + mousePlaybackPositionY + " mousePlaybackDeltaX=" + mousePlaybackDeltaX + " mousePlaybackDeltaY=" + mousePlaybackDeltaY + " newDestX=" + newDestX + " newDestY=" + newDestY + " instant=" + instant + " ");
		}
		
	}
	
	/*
		var playForward = playback(redo);
		var playBackward = playback(undo);
		function playback(undoRedoFunction) {
		}
	*/
	
	function timelineChange(currentValue, oldValue, e) {
		//console.log("timelineChange: currentValue=" + currentValue + " oldValue=" + oldValue + " lastRecordItem=" + lastRecordItem);
		
		if(!recordInfo) return alertBox("A playback record has not been loaded. Try opening a .json record file, or Start recording.");
		
		var filePath, file;
		var moveCaret = true;
		var playbackStart = recordInfo.startDate;
		
		EDITOR.ctxMenu.hide(); // Because the playback might have opened it
		
		if(lastRecordItem == -1) {
			resetPlayback(function(err) {
				if(err) return alertBox(err.message);
				else seek();
			});
		}
		else return seek();
		
		function seek() {
			seekAudio();
			
			if(!recordInfo.files.hasOwnProperty(EDITOR.currentFile.path)) {
				// Figure out which file we are in and switch to it
				var foundFile = false;
				if(currentValue > oldValue) {
					for(var i=Math.min(currentValue, record.length-1); i>oldValue; i--) {
						if(!record[i]) throw new Error("i=" + i + " record.length=" + record.length + " currentValue=" + currentValue + " oldValue=" + oldValue);
						if(record[i].changeFile) {
							foundFile = record[i].changeFile.to;
							break;
						}
					}
				}
				else {
					// currentValue <= oldValue
					for(var i=Math.min(currentValue, record.length-1); i<Math.min(oldValue, record.length); i++) {
						if(!record[i]) throw new Error("i=" + i + " record.length=" + record.length + " currentValue=" + currentValue + " oldValue=" + oldValue);
						if(record[i].changeFile) {
							foundFile = record[i].changeFile.to;
							break;
						}
					}
				}
				if(!foundFile) foundFile = recordInfo.startFile;
				showPlaybackFile(foundFile);
			}
			
			clearTimeout(fakeMouseElementHideTimer);
			fakeMouseElementHideTimer = setTimeout(function() {
				fakeMouseElement.classList.add("hidden");
			}, 5000);
			
			var fileChangeEvent;
			
			if(currentValue > oldValue) {
				// Play forward
				for(var i=oldValue; i<currentValue; i++) {
					if(lastRecordItem+1 >= record.length) return stopPlayback();
					if(record[lastRecordItem+1].date <= (playbackStart+i*1000/playbackFPS)) {
						lastRecordItem++;
					
					fileChangeEvent = record[lastRecordItem].change;
					if(fileChangeEvent) {
						filePath = playBackFile(fileChangeEvent.filePath);
						
						if(!EDITOR.files.hasOwnProperty(filePath)) {
							alertBox("File closed ? " + filePath);
							stopPlayback();
							return;
						}
						
						file = EDITOR.files[filePath];
						if(EDITOR.currentFile != file) EDITOR.showFile(file);
						playbackChange(file, fileChangeEvent, false, true);
					}
					if(record[lastRecordItem].mouse) mousePlayback(record[lastRecordItem].mouse, true);
					if(record[lastRecordItem].changeFile) showPlaybackFile(record[lastRecordItem].changeFile.to);
					if(record[lastRecordItem].keyPress) keyPressPlayback( record[lastRecordItem].keyPress );
						if(record[lastRecordItem].keyCombo) playbackKeyCombo( record[lastRecordItem].keyCombo );
						if(record[lastRecordItem].select) playbackSelect( record[lastRecordItem].select );
						if(record[lastRecordItem].deselect) playbackDeselect( record[lastRecordItem].deselect );
						if(record[lastRecordItem].deselectAll) playbackDeselectAll( record[lastRecordItem].deselectAll );
				}
			}
		}
		else {
			// Play backwards
			
			if(lastRecordItem >= record.length) lastRecordItem--;
			if(lastRecordItem <= -1) return;
			
			if(!record[lastRecordItem]) throw new Error("lastRecordItem=" + lastRecordItem + " record.length=" + record.length)
			
			for(var i=oldValue; i>currentValue; i--) {
				
				if(record[lastRecordItem].date >= (playbackStart+i*1000/playbackFPS)) {
					
					if(record[lastRecordItem].change) {
						filePath = playBackFile(record[lastRecordItem].change.filePath);
						if(!EDITOR.files.hasOwnProperty(filePath)) {
							alertBox("File closed ? " + filePath);
							stopPlayback();
							return;
						}
						
						file = EDITOR.files[filePath];
						if(EDITOR.currentFile != file) EDITOR.showFile(file);
						playbackChange(file, record[lastRecordItem].change, true, true);
					}
					if(record[lastRecordItem].mouse) mousePlayback(record[lastRecordItem].mouse, true);
					if(record[lastRecordItem].changeFile) showPlaybackFile(record[lastRecordItem].changeFile.from);
					if(record[lastRecordItem].keyPress) keyPressPlayback(record[lastRecordItem].keyPress, true);
						if(record[lastRecordItem].keyCombo) playbackKeyCombo( record[lastRecordItem].keyCombo );
						
						// Reversed
						if(record[lastRecordItem].select) playbackDeselect( record[lastRecordItem].select );
						if(record[lastRecordItem].deselect) playbackSelect( record[lastRecordItem].deselect );
						
					lastRecordItem--;
				}
				
				if(lastRecordItem==-1) break;
				
			}
			
		}
		
		}
	}
	
	function callabFileSaved(file) {
		//console.log("callabFileSaved: file.path=" + file.path + " ignoreFileSave=" + ignoreFileSave);
		
		if(!collabMode) return true;

		if(ignoreFileSave == file.path) return true;
		
		if(isRecording) {
			// Save a record about the file being saved!?
			return true;
		}

		var fileSaveEvent = {
			path: file.path,
			hash: file.hash
		};
		CLIENT.cmd("echo", {eventOrder: ++eventOrder, fileSaved: fileSaveEvent});
		
		return true;
	}
	
	function inviteFromDiscoveryBar() {
		invite(EDITOR.currentFile);
	}
	
	function invite(file) {
		EDITOR.ctxMenu.hide();
		if(winMenuInvite) winMenuInvite.hide();
		
		var host = window.location.hostname;
		if(host == "127.0.0.1" || host == "localhost") {
			return alertBox("Specify a public/LAN IP in server arguments to be able to share your session. example:\nnode server/server.js -ip 192.168.0.101 -user name -pw pass (use ip a, ifconfig or ipconfig to see your IP)");
		}
		
		CLIENT.cmd("invite", {}, function(err, login) {
			
			if(err) return alertBox(err.message);
			
			var txt = "Let someone else login to your account using:\n" + 
			"Username: " + login.username + "\n" + 
			"Password: " + login.password + "\n" + 
			"\n";
			
			var url = window.location.protocol + "//" + window.location.host + "/?user=" + login.username + "&pw=" + login.password;
			
			if(file) {
				txt += "And tell them to open (Ctrl+O) the file:\n" + file.path + "\n\n";
				
				url += "&open=" + file.path;
			}
			
			txt += "Or use the following url:\n" + url + "\n\n";
			
			EDITOR.openFile("/tmp/collaboration_instructions.txt", txt);
			
			EDITOR.stat("collaboration_invite");
			
		});
		
	}
	
	function collabLoginSuccess(json) {
		// Login success comes before collabConnect!
		// json: {user: userConnectionName, cId: userConnectionId, installDirectory: installDirectory}
		
		resetServerChanges();
		userConnectionId = json.cId;
		
		// Get the eventOrder, (currently echoCounter)
		CLIENT.cmd("echo", {eventOrder: -1, ping: new Date().getTime()});
		
		if(connectionClosedDialog) connectionClosedDialog.close();
		
	}
	
	function collabJoin(json) {
		// A new client has connected
		
		//console.log("collabJoin: " + JSON.stringify(json));
		
		var connectedClientIds = json.connectedClientIds;
		
		connectedClientIds.sort(function sortNumber(a,b) {
			return a - b;
		});
		
		if(connectedClientIds.length > 1) {
			// More then one user logged in to the same account
			
			var wasInCollabMode = collabMode;
			
			collabMode = true;
			/*
				Need to sync unsaved savedAs files
				Problem: Who is going to send the state to the new client !?
				Answer: The one with the lowest client id
				Problem2: The "master" might have the file unsaved, while the new client might have the file modified
				Answer: 
			*/
			
			var master = connectedClientIds[0]; // The one with the lowest connection-id
			
			//console.log("master=" + master + " userConnectionId=" + userConnectionId + " connectedClientIds=" + JSON.stringify(connectedClientIds));
			
			var file;
			for(var path in EDITOR.files) {
				file = EDITOR.files[path];
				if(!file.isSaved && file.savedAs) syncFile(file);
			}
			
			var showCollaborationNotice = !(QUERY_STRING["disable"] && QUERY_STRING["disable"].indexOf("collaboration_notice") != -1);
			
			if(showCollaborationNotice) {

				if(json.cId == userConnectionId) {
					var msg = "You are in collaboration mode with ";
					var others = connectedClientIds.filter(notMe);
					if(others.length > 2) {
						for (var i=0; i < others.length-1; i++) {
							msg += json.connectionCLientAliases[ others[i] ] + ", ";
						}
						msg += "and " + json.connectionCLientAliases[others[others.length-1]];
					}
					else if(others.length == 2) {
						msg += json.connectionCLientAliases[ others[0] ] + " and " + json.connectionCLientAliases[ others[1] ]
					}
					else if(others.length == 1) {
						msg += json.connectionCLientAliases[ others[0] ]
					}
					else throw new Error("others.length=" + others.length);
					
				}
				else {
					if(clientLeaveDialog.hasOwnProperty(json.alias)) {
						clientLeaveDialog[json.alias].close();
						delete clientLeaveDialog[json.alias];
					}
					else {
						var msg = json.alias + " joined your session.";
						
						if(!wasInCollabMode) msg += "\nYou are now in collaboration mode!";
						
						
					}
				}
			}
			
			var currentAlias = UTIL.getCookie("deviceAlias");

			if(msg) {
				if(!currentAlias) setAlias(msg);
				else alertBox(msg, "COLLABORATION_NOTICE");
			}

			EDITOR.stat("collaboration_mode");
		}
		
		function notMe(id) {
			return id != userConnectionId;
		}
	}
	
	function syncFile(file) {
		
		var fileSyncEv = {
			path: file.path,
			text: file.text,
			hash: file.hash,
			caret: file.caret,
			base: lastSeq, // What we had seen when we sent it
		};
		
		CLIENT.cmd("echo", {eventOrder: ++eventOrder, sync: fileSyncEv});
	}
	
	function collabLeave(json) {
		// A client has disconnected
		
		//console.log("collabLeave: " + JSON.stringify(json));
		
		var connectedClientIds = json.connectedClientIds;
		
		var msg = json.alias + " client disconnected.";
		
		if(connectedClientIds.length == 1) {
			// We are the only connected client
			if(connectedClientIds[0] != userConnectionId) throw new Error("Unexpected: userConnectionId=" + userConnectionId + " connectedClientIds=" + JSON.stringify(connectedClientIds))
			collabMode = false;
			msg += "\nWe are no longer in collaboration mode !";
		}
		
		var showCollaborationNotice = !(QUERY_STRING["disable"] && QUERY_STRING["disable"].indexOf("collaboration_notice") != -1);
		
		if(!clientLeaveDialog.hasOwnProperty(json.alias) && showCollaborationNotice) clientLeaveDialog[json.alias] = alertBox(msg, "COLLABORATION_NOTICE");
		
		return true;
	}
	
	function collabConnectionLost() {
		// We have lost the connection from the server
		
		resetServerChanges();
		
		userConnectionId = -1;
		
		if(!connectionClosedDialog && collabMode) connectionClosedDialog = alertBox("We have lost the connection to the server. Exiting collaboraction mode!");
		
		collabMode = false;
		
	}
	
	
	function collabMoveCaret(file, caret) {
		
		if(file.noCollaboration) {
			//console.warn("Not moving caret because collaboration disabled in " + file.path);
			return;
		}
		
		var caretEvent = {
			filePath: file.path,
			caret: caret,
		}
		
		CLIENT.cmd("echo", {eventOrder: ++eventOrder, moveCaret: caretEvent});
		
		return true;
	}
	
	function collabFileOpen(file) {
		var data = isRecordJson(file);
		if(data) {
			recordWidget.show();
			loadRecord(data);
		}
		
		if(isPlaying) {
			// New file opened during playback, save edits
			playbackEdits[file.path] = [];
		}
		
		if(!collabMode) return true;
		
		if(file.noCollaboration) {
			//console.warn("Collaboration disabled in " + file.path);
			return;
		}
		
		if(!file.isSaved) syncFile(file);
		else {
			// Ask other clients if they have a newer version of the file
			
			justOpened[file.path] = {edited: false};
			
			var fileOpenEv = {
				path: file.path,
				hash: file.hash,
			};
			
			CLIENT.cmd("echo", {eventOrder: ++eventOrder, fileOpen: fileOpenEv});
		}
		
		return true;
	}
	
	function collabFileClose(file) {
		delete justOpened[file.path];
		
		return true;
	}
	
	function collabSelectText(file, selection) {
		if(!collabMode && !isRecording) return true;
		if(file.noCollaboration) {
			//console.warn("Record selection: Collaboration disabled in " + file.path);
			return true;
		}
		
		//console.log(selection);
		
		if(!Array.isArray(selection)) {
			throw new Error("Not an array: " + JSON.stringify(selection));
		}
		
		if(selection.length == 0) {
			//console.warn("Record selection: selection.length=" + selection.length);
			return true;
		}
		
		
		var selectEvent = {
			filePath: file.path,
			start: selection[0].start,
			end: selection[selection.length-1].end,
		};
		
		if(lastSelectEvent.filePath == selectEvent.filePath && lastSelectEvent.start == selectEvent.start && lastSelectEvent.end == selectEvent.end) {
			//console.log("Record selection same as lastSelectEvent=" + JSON.stringify(lastSelectEvent));
			return true;
		}
		
		lastSelectEvent = selectEvent;
		
		if(collabMode) CLIENT.cmd("echo", {eventOrder: ++eventOrder, select: selectEvent});
		
		if(isRecording) {
			//console.log("Record selection select: start=" + selectEvent.start + " end=" + selectEvent.end);
			record.push({date: (new Date()).getTime(), select: selectEvent});
		}
		return true;
	}
	
	function recordDeselect(file, selection) {
		if(!isRecording) return true;
		if(file.noCollaboration) {
			//console.warn("Collaboration disabled in " + file.path);
			return;
		}
		
		//console.log(selection);
		
		if(!Array.isArray(selection)) {
			throw new Error("Not an array: " + JSON.stringify(selection));
		}
		
		if(selection.length == 0) return true;
		
		
		var deselectEvent = {
			filePath: file.path,
			start: selection[0].start,
			end: selection[selection.length-1].end,
		};
		
		//if(collabMode) CLIENT.cmd("echo", {eventOrder: ++eventOrder, select: selectEvent});
		
		if(isRecording) record.push({date: (new Date()).getTime(), deselect: deselectEvent});
		
		return true;
	}
	
	function getHomeDir() {
		// User might now be logged in!
		if(typeof EDITOR == "undefined") return "/";
		if(!EDITOR.user) return "/";
		
		if(typeof EDITOR.user.homeDir != "string") throw new Error("Not a string: " + EDITOR.user.homeDir);
		
		return EDITOR.user.homeDir;
	}
	
	function collabFileChange(file, change, text, index, row, col) {
		if(ignoreFileChange) return true;
		
		if(file == undefined) throw new Error("file=" + file);
		if(change == undefined) throw new Error("change=" + file);
		if(text == undefined) throw new Error("text=" + file);
		if(index == undefined) throw new Error("index=" + index);
		if(row == undefined) throw new Error("row=" + row);
		if(col == undefined) throw new Error("col=" + col);
		
		if(file.noCollaboration) {
			//console.warn("Collaboration disabled in " + file.path);
			return;
		}
		
		var fileChangeEvent = {
			filePath: file.path, 
			type: change, 
			text: text, 
			index: index, 
			row: row,
			col: col,
			cId: userConnectionId // The server adds cId, but we also want it in the file change object
		};
		fileChangeEvent.steps = changeSteps(fileChangeEvent, change == "insert" ? file.overwritten : "");
		
		if(justOpened[file.path]) justOpened[file.path].edited = true;
		
		if(saveUndoRedoHistory) saveUndoRedoStep(file.path, fileChangeEvent.steps);
		
		if(collabMode) {
			pendingChanges.push({filePath: file.path, steps: fileChangeEvent.steps});
			
			var message = UTIL.cloneObject(fileChangeEvent);
			message.base = lastSeq; // What we had seen when we made the change
			CLIENT.cmd("echo", {eventOrder: ++eventOrder, fileChange: message});
		}
		
		if(isRecording) {
			recordFileChange(file, fileChangeEvent);
		}
		else if(!collabMode && isPlaybackFile(file.path)) {
			// We always want to save changes if the file belongs to a playback file in order to transform the playback
			if(!playbackEdits.hasOwnProperty(file.path)) playbackEdits[file.path] = [];
			playbackEdits[file.path].push({steps: fileChangeEvent.steps});
		}
		
		return true;
	}
	
	/*
		Operational transformation
		A change is a list of steps. A step is {insert: text, index}, {remove: text, index} or {reload: true}
	*/
	
	function changeSteps(ev, overwritten) {
		if(ev.type == "reload") return [{reload: true}];
		
		if(ev.type == "text" || ev.type == "insert" || ev.type == "linebreak") {
			var steps = [];
			if(overwritten) steps.push({remove: overwritten, index: ev.index});
			steps.push({insert: ev.text, index: ev.index});
			return steps;
		}
		
		if(ev.type == "delete" || ev.type == "deleteTextRange" || ev.type == "removeRow") return [{remove: ev.text, index: ev.index}];
		
		throw new Error("Unknown ev.type=" + ev.type);
	}
	
	function invertSteps(steps) {
		var inverted = [];
		for(var i=steps.length-1; i>-1; i--) {
			if(steps[i].reload) continue;
			if(steps[i].insert !== undefined) inverted.push({remove: steps[i].insert, index: steps[i].index});
			else inverted.push({insert: steps[i].remove, index: steps[i].index});
		}
		return inverted;
	}
	
	function transform(steps, first) {
		// Two changes made to the same text: "first" happened before "steps" according to the server.
		// Returns [steps as they should be applied after first, first as it should be applied after steps]
		if(steps.length == 0 || first.length == 0) return [steps, first];
		
		// A reload replaces everything
		if(steps.some(isReload)) return [steps, []];
		if(first.some(isReload)) return [[], first];
		
		if(steps.length > 1) {
			var head = transform(steps.slice(0, 1), first);
			var tail = transform(steps.slice(1), head[1]);
			return [head[0].concat(tail[0]), tail[1]];
		}
		if(first.length > 1) {
			var head = transform(steps, first.slice(0, 1));
			var tail = transform(head[0], first.slice(1));
			return [tail[0], head[1].concat(tail[1])];
		}
		
		var a = steps[0];
		var b = first[0];
		
		if(a.insert !== undefined && b.insert !== undefined) {
			// The first one ends up to the left when both inserted at the same place
			if(a.index < b.index) return [[a], [{insert: b.insert, index: b.index + a.insert.length}]];
			return [[{insert: a.insert, index: a.index + b.insert.length}], [b]];
		}
		if(a.insert !== undefined) return transformInsertRemove(a, b);
		if(b.insert !== undefined) {
			var swapped = transformInsertRemove(b, a);
			return [swapped[1], swapped[0]];
		}
		return [removeMinus(a, b), removeMinus(b, a)];
	}
	
	function isReload(step) {
		return !!step.reload;
	}
	
	function transformInsertRemove(ins, rem) {
		// Returns [insert after remove, remove after insert]
		var end = rem.index + rem.remove.length;
		if(ins.index <= rem.index) return [[ins], [{remove: rem.remove, index: rem.index + ins.insert.length}]];
		if(ins.index >= end) return [[{insert: ins.insert, index: ins.index - rem.remove.length}], [rem]];
		// Inserted in the middle of what was removed: keep the inserted text
		var split = ins.index - rem.index;
		return [[{insert: ins.insert, index: rem.index}], [
			{remove: rem.remove.slice(0, split), index: rem.index},
			{remove: rem.remove.slice(split), index: rem.index + ins.insert.length}
		]];
	}
	
	function removeMinus(a, b) {
		// What is left of the removal a when b has already been removed
		var aEnd = a.index + a.remove.length;
		var bEnd = b.index + b.remove.length;
		var from = Math.max(a.index, b.index);
		var to = Math.min(aEnd, bEnd);
		var text = a.remove;
		if(to > from) text = a.remove.slice(0, from - a.index) + a.remove.slice(to - a.index);
		if(text.length == 0) return [];
		var index = a.index;
		if(a.index >= bEnd) index = a.index - b.remove.length;
		else if(a.index > b.index) index = b.index;
		return [{remove: text, index: index}];
	}
	
	function applySteps(file, steps, moveCaret) {
		// Changes the file. The selection follows the text. The caret follows it too, or goes to the change (moveCaret)
		for(var i=0; i<steps.length; i++) {
			var step = steps[i];
			var index = file.caret.index;
			var caret = file.createCaret(Math.min(step.index, file.text.length));
			caret.index = step.index; // createCaret doesn't place a caret inside indentation
			
			if(step.insert !== undefined) {
				if(step.insert == file.lineBreak) file.insertLineBreak(caret);
				else file.insertText(step.insert, caret);
				if(index >= step.index) index += step.insert.length;
				if(moveCaret) index = step.index + step.insert.length;
			}
			else {
				file.deleteTextRange(step.index, step.index + step.remove.length - 1);
				if(index > step.index) index = Math.max(step.index, index - step.remove.length);
				if(moveCaret) index = step.index;
			}
			
			file.mutateCaret(file.caret, file.createCaret(Math.min(index, file.text.length)));
		}
		if(moveCaret) file.scrollToCaret();
		EDITOR.renderNeeded();
	}
	
	/*
		Undo/redo history. Only our own changes, which are moved when others change the file
	*/
	
	function saveUndoRedoStep(path, steps) {
		if(steps.some(isReload)) {
			delete undoRedoHistory[path]; // The positions no longer mean anything
			return;
		}
		
		if(!undoRedoHistory.hasOwnProperty(path)) {
			undoRedoHistory[path] = [];
			undoRedoHistory[path].index = -1;
		}
		
		var history = undoRedoHistory[path];
		history.length = history.index+1; // We don't keep history branches
		history.push({steps: steps});
		history.index = history.length-1;
	}
	
	function transformHistory(path, steps) {
		// Move our own changes to make room for a change made by someone else
		var history = undoRedoHistory[path];
		if(!history) return;
		
		var other = steps;
		for(var i=history.index; i>-1; i--) {
			var result = transform(invertSteps(history[i].steps), other);
			history[i].steps = invertSteps(result[0]);
			other = result[1];
		}
		
		other = steps;
		for(var i=history.index+1; i<history.length; i++) {
			var result = transform(history[i].steps, other);
			history[i].steps = result[0];
			other = result[1];
		}
		
		// Nothing is left of changes where all the text has been removed by others
		for(var i=history.length-1; i>-1; i--) {
			if(history[i].steps.length == 0) {
				history.splice(i, 1);
				if(i <= history.index) history.index--;
			}
		}
	}
	
	function applyOtherChange(file, steps) {
		// A change that someone else made
		var startRow = file.startRow;
		var startColumn = file.startColumn;
		var endingColumn = EDITOR.view.endingColumn;
		var caretRowInView = file.caret.row - startRow;
		var caretWasInView = caretRowInView >= 0 && caretRowInView < EDITOR.view.visibleRows;

		ignoreFileChange = true;
		applySteps(file, steps, false);
		ignoreFileChange = false;
		transformHistory(file.path, steps);

		// Others' changes must not scroll our view, except to keep our caret where we see it
		if(caretWasInView) {
			startRow = file.caret.row - caretRowInView;
			if(file.caret.col < startColumn) startColumn = 0;
		}
		file.scrollTo(startColumn, Math.max(0, Math.min(startRow, file.rows.length-1)));
		// A line break in a file we are not looking at must not change the view of the one we are
		if(file != EDITOR.currentFile) EDITOR.view.endingColumn = endingColumn;
	}

	function serverChange(json) {
		// Every client does this for every change, so that they all agree on the order and the positions
		var ev = json.fileChange;
		var mine = json.cId == userConnectionId;
		var steps;
		
		if(mine) {
			// Our pending change is already transformed
			if(pendingChanges.length == 0) return;
			steps = pendingChanges.shift().steps;
		}
		else {
			steps = ev.steps || changeSteps(ev);
			var base = ev.base === undefined ? lastSeq : ev.base;
			var unseen = unseenChanges[json.cId];
			if(!unseen) unseen = serverChanges.filter(function notTheirs(change) { return change.cId != json.cId; }).map(copyChange);
			unseen = unseen.filter(function isUnseen(change) { return change.seq > base; });
			unseenChanges[json.cId] = unseen;
			for(var i=0; i<unseen.length; i++) {
				if(unseen[i].filePath != ev.filePath) continue;
				var result = transform(steps, unseen[i].steps);
				steps = result[0];
				unseen[i].steps = result[1];
			}
		}
		
		var change = {seq: json.echoCounter, cId: json.cId, filePath: ev.filePath, steps: steps};
		serverChanges.push(change);
		if(serverChanges.length > 1000) serverChanges.shift();
		for(var cId in unseenChanges) {
			if(cId != json.cId) unseenChanges[cId].push(copyChange(change));
			if(unseenChanges[cId].length > 1000) unseenChanges[cId].shift();
		}
		
		if(mine) return;
		
		// Our pending changes come after this one on the server
		for(var i=0; i<pendingChanges.length; i++) {
			if(pendingChanges[i].filePath != ev.filePath) continue;
			var result = transform(pendingChanges[i].steps, steps);
			pendingChanges[i].steps = result[0];
			steps = result[1];
		}
		
		var file = EDITOR.files[ev.filePath];
		if(!file || file.noCollaboration) return;
		// Their positions don't fit our version of the file. We get these changes if we take their version
		if(unanswered[ev.filePath]) return;
		// A file we just opened might not have their earlier changes. Then their version of it is on the way
		if(justOpened[ev.filePath] && !stepsFit(file.text, steps)) return;
		
		if(ev.type == "reload") {
			ignoreFileChange = true;
			file.reload(ev.text);
			ignoreFileChange = false;
			delete undoRedoHistory[file.path];
		}
		else applyOtherChange(file, steps);
		
		if(file == EDITOR.currentFile) EDITOR.renderNeeded();
	}
	
	function stepsFit(text, steps) {
		return steps.every(function fits(step) {
			if(step.insert !== undefined) {
				if(step.index > text.length) return false;
				text = text.slice(0, step.index) + step.insert + text.slice(step.index);
			}
			else if(step.remove !== undefined) {
				if(text.substr(step.index, step.remove.length) != step.remove) return false;
				text = text.slice(0, step.index) + text.slice(step.index + step.remove.length);
			}
			return true;
		});
	}
	
	function copyChange(change) {
		return {seq: change.seq, cId: change.cId, filePath: change.filePath, steps: change.steps};
	}
	
	function textWithChangesSince(sync, senderId, syncSeq) {
		// Adds the changes that are missing from a version of a file that someone sent us
		var missing = [];
		serverChanges.forEach(function each(change) {
			if(change.filePath != sync.path) return;
			
			if(change.cId == senderId && change.seq <= syncSeq) {
				// It's in their version already. Move what is missing to make room for it
				var steps = change.steps;
				for(var i=0; i<missing.length; i++) {
					var result = transform(steps, missing[i]);
					steps = result[0];
					missing[i] = result[1];
				}
			}
			else if(change.seq > sync.base) missing.push(change.steps);
		});
		
		var text = sync.text;
		missing.forEach(function apply(steps) {
			steps.forEach(function applyStep(step) {
				if(step.insert !== undefined) text = text.slice(0, step.index) + step.insert + text.slice(step.index);
				else if(step.remove !== undefined) text = text.slice(0, step.index) + text.slice(step.index + step.remove.length);
			});
		});
		return text;
	}
	
	function resetServerChanges() {
		mySyncs = {};
		unanswered = {};
		justOpened = {};
		pendingChanges = [];
		serverChanges = [];
		unseenChanges = {};
	}
	
	function isPlaybackFile(filePath) {
		if(!recordInfo || !recordInfo.files) return false;
		return Object.keys(recordInfo.files).some(function isCopyOf(recordedPath) {
			return playBackFile(recordedPath) == filePath;
		});
	}
	
	function playbackSteps(filePath, ev, backwards) {
		// Where a recorded change goes now that the user has made changes of their own
		var steps = ev.steps || changeSteps(ev);
		if(backwards) steps = invertSteps(steps);
		var edits = playbackEdits[filePath] || [];
		for(var i=0; i<edits.length; i++) {
			// The recorded change is ordered before the user's
			var result = transform(edits[i].steps, steps);
			edits[i].steps = result[0];
			steps = result[1];
		}
		return steps;
	}
	
	function playbackIndex(filePath, index) {
		var edits = playbackEdits[filePath] || [];
		for(var i=0; i<edits.length; i++) {
			edits[i].steps.forEach(function move(step) {
				if(step.insert !== undefined && step.index <= index) index += step.insert.length;
				else if(step.remove !== undefined && step.index < index) index = Math.max(step.index, index - step.remove.length);
			});
		}
		return index;
	}
	
	function playbackChange(file, ev, backwards, moveCaret) {
		if(ev.type == "reload") {
			ignoreFileChange = true;
			file.reload(ev.text);
			ignoreFileChange = false;
			return;
		}
		var steps = playbackSteps(file.path, ev, backwards);
		ignoreFileChange = true;
		applySteps(file, steps, moveCaret);
		ignoreFileChange = false;
		transformHistory(file.path, steps);
	}
	
	function collabHandleEcho(json) {
		
		//console.log("collabHandleEcho: json=" + JSON.stringify(json, null, 2));
		
		if(!json.eventOrder == undefined) throw new Error("Echo without eventOrder: " + JSON.stringify(json));
		if(!json.echoCounter == undefined) throw new Error("Echo without echoCounter: " + JSON.stringify(json));
		if(!json.alias) throw new Error("Echo without alias: " + JSON.stringify(json));
		if(!json.cId == undefined) throw new Error("Echo without cId: " + JSON.stringify(json));
		
		//if(json.cId == userConnectionId) throw new Error("It should not be possible to get echo's from myself! json.cId=" + json.cId + " userConnectionId=" + userConnectionId);
		
		if(eventOrderSynced) eventOrder++;
		
		if(json.ping) {
			//console.log("Server latency: " + ( (new Date()).getTime() - json.ping ) + "ms");
			eventOrder = json.echoCounter;
			//console.log("Set eventOrder=" + eventOrder);
		}
		else if(eventOrderSynced && json.eventOrder > eventOrder) {
			throw new Error("Events are out of order, we have missed " + (json.eventOrder-eventOrder) + " events! json.eventOrder=" + json.eventOrder + " eventOrder=" + eventOrder);
		}
		else if(json.fileOpen && json.cId != userConnectionId) {
			var file = EDITOR.files[json.fileOpen.path];

			if(file) {
				if(file.hash != json.fileOpen.hash) {
					//console.log("Syncing file because hash missmatch: " + file.path);
					syncFile(file);
				}
				else if(file.changed) {
					//console.log("Syncing file because it has changed: " + file.path);
					syncFile(file);
				}
				//else {console.log("No need to sync file because it's has the same hash and has not changed. (file.hash=" + file.hash + ", json.fileOpen.hash=" + json.fileOpen.hash + ", file.isSaved=" + file.isSaved + ")");}

			}
			//else console.log("File not opened: " + json.fileOpen.path);
			
		}
		else if(json.sync && json.cId == userConnectionId) {
			mySyncs[json.sync.path] = json.echoCounter;
		}
		else if(json.sync) {
			
			// ### Sync file
			var sync = json.sync;
			var file = EDITOR.files[sync.path];
			if(file) {
				if(file.noCollaboration) {
					//console.warn("Not syncing because collaboration is disabled in " + file.path);
					return;
				}
				
				var opened = justOpened[sync.path];
				delete justOpened[sync.path];
				
				if((opened && !opened.edited) || (file.isSaved && file.hash == sync.hash)) {
					updateFileContent(file, sync.text);
				}
				else if(mySyncs[sync.path] > sync.base) {
					// We both sent our version without having seen the other's. Ours came first, so they get to choose
					// (If we were both asked and both accepted, the two versions would just swap places)
				}
				else if(file.text != sync.text) {
					var update = "Just update";
					var useMine = "Use my version instead";
					var backup = "Save a backup";
					var syncSeq = json.echoCounter;
					unanswered[sync.path] = true;
					confirmBox( json.alias  + " has made changes to:\n" + sync.path + "\n\nSave a backup before updating ?", [update, useMine, backup], function(answer) {
						delete unanswered[sync.path];
						if(answer == update) updateFileContent(file, textWithChangesSince(sync, json.cId, syncSeq), sync.hash);
						else if(answer == useMine) syncFile(file);
						else if(answer == backup) {
							var backupPath = file.path + ".bak";
							EDITOR.saveFile(file, backupPath, function(err) {
								if(err) throw err;
								
								EDITOR.openFile(sync.path, textWithChangesSince(sync, json.cId, syncSeq), {savedAs: true, isSaved: false, changed: true}, function (err, file) {
									file.hash = sync.hash;
									
								});
								
							});
						}
						else throw new Error("Unknown answer=" + answer);
					});
				}
				//else console.log("No update needed, sync and file is the same!");
				
			}
			//else console.log("File not opened, no need to sync: path=" + sync.path);
			
		}
		else if(json.fileChange) {
			// ### File change event
			if(json.fileChange.filePath == undefined) throw new Error("No filePath: " + JSON.stringify(json.fileChange));
			serverChange(json);
		}
		else if(json.select && json.cId != userConnectionId) {
			// ### Selected text
			
			var selectEvent = json.select;
			
			//console.log("selectEvent: " + JSON.stringify(selectEvent));
			
			var file = EDITOR.files[selectEvent.filePath];
			
			if(file == undefined) {
				//console.warn("Text was selected in a file that is not open: " + selectEvent.filePath);
				return;
			}
			
			file.highLightTextRange(selectEvent.start, selectEvent.end);
			EDITOR.renderNeeded();
		}
		else if(json.moveCaret && json.cId != userConnectionId) {
			// ### Someone moved their caret
			if( !carets.hasOwnProperty(json.moveCaret.filePath) ) carets[json.moveCaret.filePath] = {};
			
			carets[json.moveCaret.filePath][json.cId] = json.moveCaret.caret;
			
			EDITOR.renderNeeded();
		}
		else if(json.fileSaved && json.cId != userConnectionId) {
			// ### File saved
			var file = EDITOR.files[json.fileSaved.path];
			if(file) {
				// Update the hash so we do not get an error when saving
				file.hash = json.fileSaved.hash;
				
				// Mark the file as saved
				ignoreFileSave = file.path; // Ignore the save event we will get when the file is marked as saved - to prevent endless loop
				//console.log("Marking file as saved: file.path=" + file.path + " ignoreFileSave=" + ignoreFileSave);
				file.saved(function(err) {
					if(ignoreFileSave==file.path) ignoreFileSave = "";
					//console.log("File now marked as saved! file.path=" + file.path + " ignoreFileSave=" + ignoreFileSave);
				});
			}
		}
		
		if(json.echoCounter !== undefined) lastSeq = json.echoCounter;
		
		return true;
		
		
		
		function updateFileContent(file, text, hash) {
			transformHistory(file.path, textDifference(file.text, text));
			ignoreFileChange = true;
			file.reload(text);
			ignoreFileChange = false;
			if(hash != undefined) file.hash = hash; // So that we do not get an error when saving
		}
	}
	
	function textDifference(from, to) {
		// Steps that turn one text into another, assuming the difference is in one place
		var start = 0;
		while(start < from.length && start < to.length && from.charAt(start) == to.charAt(start)) start++;
		var end = 0;
		while(end < from.length-start && end < to.length-start && from.charAt(from.length-1-end) == to.charAt(to.length-1-end)) end++;
		var steps = [];
		if(from.length-end > start) steps.push({remove: from.substring(start, from.length-end), index: start});
		if(to.length-end > start) steps.push({insert: to.substring(start, to.length-end), index: start});
		return steps;
	}
	
	function collabRedoViaMenu() {
		EDITOR.input = true;
		collabRedo(EDITOR.currentFile);
		EDITOR.input = false;
	}
	
	function mac_collabRedo(file) {
		return collabRedo(file);
	}
	
	function collabRedo(file) {
		if(!file) return true;
		if(!EDITOR.input) return true; // why? Because we might be in a DOM input element!
		
		var history = undoRedoHistory[file.path];
		if(!history || history.index >= history.length-1) return PREVENT_DEFAULT;
		
		history.index++;
		
		saveUndoRedoHistory = false;
		applySteps(file, history[history.index].steps, true);
		saveUndoRedoHistory = true;
		
		if(!isPlaying) EDITOR.stat("redo");
		
		return PREVENT_DEFAULT;
	}
	
	
	function collabUndoViaMenu() {
		EDITOR.input = true;
		collabUndo(EDITOR.currentFile);
		EDITOR.input = false;
	}
	
	function mac_collabUndo(file) {
		return collabUndo(file);
	}
	
	function collabUndo(file) {
		//console.log("collabUndo: file.path=" + (file && file.path) + " EDITOR.input=" + EDITOR.input);
		
		if(!file) return true;
		// Why explicitly check for EDITOR.input !? Does not work if undo via window menu
		// Answer: To prevent undo when undoing something inside a <input> element!!
		if(!EDITOR.input) return true; 
		
		var history = undoRedoHistory[file.path];
		if(!history || history.index < 0) return PREVENT_DEFAULT;
		
		var steps = invertSteps(history[history.index].steps);
		history.index--;
		
		// Send the change to other clients, but don't add it to our own undo/redo history
		saveUndoRedoHistory = false;
		applySteps(file, steps, true);
		saveUndoRedoHistory = true;
		
		if(!isPlaying) EDITOR.stat("undo");
		
		return PREVENT_DEFAULT;
	}
	
	function renderCollaborationCarets(ctx, buffer, file, startRow, containZeroWidthCharacters) {
		// Math.floor to prevent sub pixels
		
		var fileCarets = carets[file.path];
		
		if(!fileCarets) return;
		
		var top, left, row, col, color, mod;
		
		for (var cId in fileCarets) {
			row = fileCarets[cId].row;
			col = fileCarets[cId].col;
			top = Math.floor(EDITOR.settings.topMargin + (row - file.startRow) * EDITOR.settings.gridHeight);
			left = Math.floor(EDITOR.settings.leftMargin + (col + (file.rows[row].indentation * EDITOR.settings.tabSpace) - file.startColumn) * EDITOR.settings.gridWidth);
			mod = cId % (EDITOR.settings.style.altColors.length-1);
			color = EDITOR.settings.style.altColors[ mod ];
			
			ctx.fillStyle = color;
			
			ctx.fillRect(left-cId%3, top, EDITOR.settings.caret.width, EDITOR.settings.gridHeight/2);
		}
		
	}
	
	
	// TEST-CODE-START

	function acknowledgeChanges() {
		// Pretend the server has sent our changes back to us
		while(pendingChanges.length > 0) {
			collabHandleEcho({cId: userConnectionId, alias: "Me", echoCounter: lastSeq + 1, fileChange: {filePath: pendingChanges[0].filePath}});
		}
	}
	
	function testCollaboration(callback) {
		// This function is sync, but need to be run async because the cleanup is async
		
		var ENTER = 13;
		
		collabMode = true;
		
		var testUserConnectionId = userConnectionId + 1;
		var testUserAlias = "Test";
		var testEventOrder = 1;
		var testFile;
		
		function f(o) {
			
			if(o.index == undefined) throw new Error("Must specify index!");
			if(o.change == undefined) throw new Error("Must specify change!");
			
			var caret = testFile.createCaret(o.index);
			
			var json = {
				cId: testUserConnectionId,
				alias: testUserAlias,
				eventOrder: ++testEventOrder,
				echoCounter: lastSeq + 1,
				fileChange: {
					filePath: testFile.path,
					type: o.change,
					text: o.text || "",
					index: o.index || caret.index,
					row: o.row || caret.row,
					col: o.col || caret.col,
					base: o.base,
				}
			}
			
			collabHandleEcho(json);
		}
		
		EDITOR.openFile("collabtest.txt", "\n", function colaborationTestFileOpened(err, file) {
			if(err) throw err;
			
			testFile = file;
			
			if(!EDITOR.currentFile) throw new Error( "EDITOR.currentFile=" + EDITOR.currentFile + " EDITOR.files=" + JSON.stringify(Object.keys(EDITOR.files)) );
			
			if(EDITOR.currentFile != file) throw new Error("EDITOR.currentFile=" + EDITOR.currentFile.path + " expected file=" + file.path);
			
			eventOrder = 1;
			
			EDITOR.mock("typing", "abc");
			if(file.text != "abc\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			// The server has received abc before the other client makes changes
			acknowledgeChanges();
			
			f({change: "linebreak", index: 3, text: "\n"});
			if(file.text != "abc\n\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			f({change: "insert", index: 4, text: "d"});
			if(file.text != "abc\nd\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			f({change: "insert", index: 5, text: "e"});
			if(file.text != "abc\nde\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			f({change: "insert", index: 0, text: "0"});
			if(file.text != "0abc\nde\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			f({change: "delete", index: 0, text: "0"});
			if(file.text != "abc\nde\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			// note: Testing for edit's at the same time need to be async, we'll test edit's at the same time in another test!
			file.moveCaret(6);
			EDITOR.mock("typing", "f");
			acknowledgeChanges();
			f({change: "insert", index: 7, text: "z"});
			if(file.text != "abc\ndefz\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			// note: Can't test undo/redo in colaboration mode as it has to be async, we'll do that in another test!
			
			
			
			
			
			collabMode = false;
			
			setTimeout(function cleanup() {
				
				// Clean for next run
				resetServerChanges();
				
				if(typeof callback == "function") {
					EDITOR.closeFile(file);
					callback(true);
				}
				else {
					file.write("\n\nTests passed!"); // Write at EOF
					EDITOR.renderNeeded();
				}
				
			}, 100);
			
		});
		
		if(typeof callback != "function") return false;
	}
	

	EDITOR.setTestPriority(2400);

	EDITOR.addTest(7, false, testCollaboration);
	
	
	function testUndoRedoWhileInCollabMode(callback) {
		var ENTER = 13;
		
		collabMode = true;
		
		var testUserConnectionId = userConnectionId + 1;
		var testUserAlias = "Test";
		var testEventOrder = 1;
		var testFile;
		
		EDITOR.dashboard.hide();
		
		function f(o) {
			
			if(o.index == undefined) throw new Error("Must specify index!");
			if(o.change == undefined) throw new Error("Must specify change!");
			
			var caret = testFile.createCaret(o.index);
			
			var json = {
				cId: testUserConnectionId,
				alias: testUserAlias,
				eventOrder: ++testEventOrder,
				echoCounter: lastSeq + 1,
				fileChange: {
					filePath: testFile.path,
					type: o.change,
					text: o.text || "",
					index: o.index || caret.index,
					row: o.row || caret.row,
					col: o.col || caret.col,
					base: o.base,
				}
			}
			
			collabHandleEcho(json);
		}
		
		EDITOR.openFile("testUndoRedoWhileInCollabMode.txt", "\n", function colaborationTestFileOpened(err, file) {
			if(err) throw err;
			
			testFile = file;
			
			if(!EDITOR.currentFile) throw new Error( "EDITOR.currentFile=" + EDITOR.currentFile + " EDITOR.files=" + JSON.stringify(Object.keys(EDITOR.files)) );
			
			if(EDITOR.currentFile != file) throw new Error("EDITOR.currentFile=" + EDITOR.currentFile.path + " expected file=" + file.path);
			
			eventOrder = 1;
			
			timeSerial([
				function() {
					
					EDITOR.mock("typing", "abc");
					if(file.text != "abc\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
					
				}, function() { // Wait until we get our own echo
					
					// Close any alert boxes that would prevent insert
					EDITOR.closeAllDialogs("COLLABORATION_NOTICE", true);
					EDITOR.input = true; // Allow input
					
					if(!collabMode) throw new Error("collabMode=" + collabMode);
					
					// Undo/redo in colaboration mode
					EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Undo insert c
					if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text) + " expected abLF (because we undid the insertion of c)");
					
				}, function() {
					
					EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Undo insert b
					if(file.text != "a\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
				}, function() {
					
					f({change: "insert", index: 0, text: "å"});
					if(file.text != "åa\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
				}, function() {
					
					EDITOR.mock("keydown", {char: "Y", ctrlKey: true}); // Redo insert b
					if(file.text != "åab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
				}, function() {
					
					f({change: "insert", index: 1, text: "ä"});
					if(file.text != "åäab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
				}, function() {
					
					EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Undo insert b
					if(file.text != "åäa\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text) + " (expected the letter b insertion to be undone with Ctrl+Z)");
					
					collabMode = false;
					
					// Clean for next run
					resetServerChanges();
					
					if(callback) {
						EDITOR.closeFile(file);
						callback(true);
					}
					
			}]);
			
		});
	}
	
	// 5
	EDITOR.addTest(5, false, testUndoRedoWhileInCollabMode);
	
	function testUndoRedo(callback) {
		var Z = 90;
		
		EDITOR.openFile("undoredo.txt", "\n", function colaborationTestFileOpened(err, file) {
			if(err) throw err;
			
			EDITOR.mock("typing", "ab");
			if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "a\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("typing", "12");
			if(file.text != "12\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			if(undoRedoHistory[file.path].length != 2) throw new Error("undoRedoHistory did not reset! index=" + undoRedoHistory[file.path].index + "  undoRedoHistory=" + JSON.stringify(undoRedoHistory, null, 2));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "1\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Should do nothing
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Should do nothing
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Should do nothing
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			
			
			EDITOR.mock("typing", "abc");
			if(file.text != "abc\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "a\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Should do nothing
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true});
			if(file.text != "a\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true});
			if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true});
			if(file.text != "abc\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true}); // Should do nothing
			if(file.text != "abc\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			
			// Typing in the middle of the history should reset it
			EDITOR.mock("typing", "åä");
			if(file.text != "abåä\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			//console.log("Did history reset ? " + JSON.stringify(undoRedoHistory[file.path], null, 2));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "abå\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true});
			if(file.text != "abå\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true});
			if(file.text != "abåä\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "abå\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "ab\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "a\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			
			// Inserting and removing many characters
			file.insertText("xyz");
			if(file.text != "xyz\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true});
			if(file.text != "xyz\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			file.deleteTextRange(0, 2);
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true});
			if(file.text != "xyz\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			EDITOR.mock("keydown", {char: "Y", ctrlKey: true}); // Redo delete
			if(file.text != "\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			
			// Removing many lines
			file.insertText("123\nabc\ndef\n456");
			if(file.text != "123\nabc\ndef\n456\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			// abc#def
			file.select(4, 10);
			file.deleteSelection();
			if(file.text != "123\n\n456\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			EDITOR.mock("keydown", {char: "Z", ctrlKey: true}); // Undo delete selection
			if(file.text != "123\nabc\ndef\n456\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			
			
			if(typeof callback == "function") {
				EDITOR.closeFile(file);
				callback(true);
			}
			else {
				file.write("\n\nundo/redo test suite passed!"); // Write at EOF
				EDITOR.renderNeeded();
			}
		});
		
		if(typeof callback != "function") return false;
	}
	EDITOR.addTest(testUndoRedo);
	
	function testEditAtTheSameTime(callback) {
		collabMode = true;
		
		var testUserConnectionId = userConnectionId + 1;
		var testUserAlias = "Other";
		var testEventOrder = 1;  // Clients send this with each echo
		var testFile;
		/*
			The server will only send echo's to other client!
			So we will not get the echo's we generate! ?????????????
		*/
		
		function f(o) {
			
			if(o.index == undefined) throw new Error("Must specify index!");
			if(o.change == undefined) throw new Error("Must specify change!");
			
			var caret = testFile.createCaret(o.index);
			
			var json = {
				cId: testUserConnectionId,
				alias: testUserAlias,
				eventOrder: ++testEventOrder,
				echoCounter: lastSeq + 1,
				fileChange: {
					filePath: testFile.path,
					type: o.change,
					text: o.text || "",
					index: o.index || caret.index,
					row: o.row || caret.row,
					col: o.col || caret.col,
					base: o.base,
				}
			}
			
			collabHandleEcho(json);
		}
		
		EDITOR.openFile("testEditAtTheSameTime.txt", "\n", function (err, file) {
			if(err) throw err;
			
			testFile = file;
			
			if(!EDITOR.currentFile) throw new Error( "EDITOR.currentFile=" + EDITOR.currentFile + " EDITOR.files=" + JSON.stringify(Object.keys(EDITOR.files)) );
			
			if(EDITOR.currentFile != file) throw new Error("EDITOR.currentFile=" + EDITOR.currentFile.path + " expected file=" + file.path);
			
			eventOrder = 1;
			
			timeSerial([
				function() {
					//console.log("timeSerial step 1");
					// Close any alert boxes that would prevent insert
					EDITOR.closeAllDialogs("COLLABORATION_NOTICE", true);
					
					EDITOR.mock("typing", "abc");
					if(file.text != "abc\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
				}, function() {
					
					EDITOR.mock("typing", "m");
					
				}, function() {
					
					// We should now have recived our own echo
					var lastChange = serverChanges[serverChanges.length-1];
					
					if(!lastChange || lastChange.steps[0].insert != "m") throw new Error("Unexpected lastChange=" + JSON.stringify(lastChange) + " serverChanges=" + JSON.stringify(serverChanges));
					
					f({change: "insert", index: 3, text: "g", base: lastChange.seq-1}); // Made without having seen m
					
					// Our own change was first
					if(file.text != "abcmg\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
					EDITOR.mock("typing", "x"); 
					// By the time we receive our own echo, we will already have received the following
					f({change: "insert", index: 5, text: "y"}); 
					
					if(file.text != "abcmgyx\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
					
				}, function() {
					
					// We have now recieved our own echo. The result should still be the same
					if(file.text != "abcmgyx\n") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
					
					collabMode = false;
					
					// Clean for next run
					resetServerChanges();
					
					if(callback) {
						EDITOR.closeFile(file);
						callback(true);
					}
				}
			]);
		});
		
		// When called by key combo, it needs to return either true or false! (prevent default)
		if(typeof callback != "function") return false;
	}
	
	EDITOR.addTest(6, false, testEditAtTheSameTime);
	
	function timeSerial(func) {
		//if(func.length >= 20) console.warn("Dialog might disable EDITOR.input!");
		
		var timers = [];
		// Wait between each step
		var timeMult = 300;
		
		var timer;
		for(var i=0; i<func.length; i++) {
			timer = setTimeout(function(f) {
				try {
					f();
				}
				catch(err) {
					for(var j=0; j<timers.length; j++) clearTimeout(timers[j]); // Stop future events
					throw err;
				}
				
			}, i*timeMult, func[i]);
			timers.push(timer);
		}
	}
	
	EDITOR.addTest(false, function testOnlyOneAliasPromptWhenSeveralClientsJoin(callback) {
		
		function openPrompts() {
			return EDITOR.openDialogs.filter(function isPrompt(dialog) {
				return dialog.input;
			});
		}
		
		var promptsBefore = openPrompts().length;
		
		// We only ask when this device does not have an alias yet
		var savedAlias = UTIL.getCookie("deviceAlias");
		UTIL.setCookie("deviceAlias", "", -1);
		
		setAlias("testFirefox joined your session.");
		var aliasPrompt = openPrompts()[promptsBefore];
		aliasPrompt.input.value = "Half written na";
		
		setAlias("testChromium joined your session.");
		
		var prompts = openPrompts();
		var messageText = aliasPrompt.message;
		var answer = aliasPrompt.input.value;
		
		EDITOR.closeAllDialogs("COLLABORATION_NOTICE", true);
		
		// Should be able to ask again once the prompt has been closed
		setAlias("testFirefox joined your session.");
		var promptsAfterClose = openPrompts().length;
		EDITOR.closeAllDialogs("COLLABORATION_NOTICE", true);
		
		if(savedAlias) UTIL.setCookie("deviceAlias", savedAlias, 999);
		
		if(prompts.length != promptsBefore + 1) throw new Error("Asked for an alias " + (prompts.length - promptsBefore) + " times!");
		if(answer != "Half written na") throw new Error("Lost what the user had written: " + answer);
		if(messageText.indexOf("testChromium") == -1) throw new Error("Not told about the last client that joined: " + messageText);
		if(promptsAfterClose != promptsBefore + 1) throw new Error("Did not ask for an alias after the first prompt was closed!");
		
		callback(true);
	});
	
	EDITOR.addTest(false, function testChangeByOtherUserKeepsSelection(callback) {
		EDITOR.openFile("testChangeByOtherUserKeepsSelection.txt", "hello world\nsecond", function (err, file) {
			if(err) throw err;

			file.select(6, 10); // world

			applyOtherChange(file, [{insert: "!", index: 18}]); // Changes that came from the server
			applyOtherChange(file, [{insert: ">", index: 0}]);

			if(file.text != ">hello world\nsecond!") throw new Error("Unexpected: file.text=" + UTIL.lbChars(file.text));
			if(file.getSelectedText() != "world") throw new Error("Unexpected: file.getSelectedText()=" + file.getSelectedText());

			EDITOR.closeFile(file);
			callback(true);
		});
	});

	EDITOR.addTest(false, function testChangeByOtherUserKeepsCaretInView(callback) {
		var visibleRows = EDITOR.view.visibleRows;
		var text = "";
		for(var i=0; i<visibleRows*3; i++) text += "line " + i + "\n";

		EDITOR.openFile("testChangeByOtherUserKeepsCaretInView.txt", text, function (err, file) {
			if(err) throw err;

			var caretRow = visibleRows*2;
			var startRow = caretRow - visibleRows + 2;
			file.mutateCaret(file.caret, file.createCaret(undefined, caretRow, 2));
			file.scrollTo(0, startRow);

			// Others adding rows above must not push our caret out of view
			for(var i=0; i<5; i++) applyOtherChange(file, [{insert: file.lineBreak, index: 0}]);
			UTIL.assert(file.caret.row, caretRow + 5);
			UTIL.assert(file.startRow, startRow + 5);

			// Nor must removing them again
			var fiveBreaks = new Array(6).join(file.lineBreak);
			applyOtherChange(file, [{remove: fiveBreaks, index: 0}]);
			UTIL.assert(file.caret.row, caretRow);
			UTIL.assert(file.startRow, startRow);

			// We have scrolled away from our caret: stay where we are
			file.scrollTo(0, 0);
			applyOtherChange(file, [{insert: file.lineBreak, index: file.text.length}]);
			applyOtherChange(file, [{insert: file.lineBreak, index: file.text.length}]);
			UTIL.assert(file.startRow, 0);
			applyOtherChange(file, [{remove: "line", index: 0}]);
			UTIL.assert(file.startRow, 0);

			EDITOR.closeFile(file);
			callback(true);
		});
	});

	EDITOR.addTest(false, function testInsertManyTextRowsThenUndo(callback) {
		/*
			
			inserText should be able to be reversed with deleteTextRange!
			and we want each change to only generate one change event.
			
		*/
		EDITOR.openFile("testInsertManyTextRowsThenUndo.txt", "abc\njkl\nmno\n", function (err, file) {
			if(err) throw err;
			var caret = file.createCaret(4);
			file.insertText("def\nghi\n", caret);
			
			UTIL.assert(file.text, "abc\ndef\nghi\njkl\nmno\n");
			
			collabUndo(file);
			
			UTIL.assert(file.text, "abc\njkl\nmno\n");
			
			collabRedo(file);
			
			UTIL.assert(file.text, "abc\ndef\nghi\njkl\nmno\n");
			
			EDITOR.closeFile(file);
			
			callback(true);
			
			
		});
	});
	
	EDITOR.setTestPriority();

	// TEST-CODE-END
	
	
	
})();
