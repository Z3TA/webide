(function() {
	/*
		
		Applies general coloring (quotes, comments and xml).
		Checks file.parsed.quotes, file.parsed.comments and file.parsed.xmlTags
	
		Optimization log: colorize: 22.256ms
		Try moving the colorization to a prerenderer: applyJScolors: 0.168ms
		After not needing to reset:	applyJScolors: 0.013ms
	*/
	
	"use strict";
	
	
	EDITOR.on("start", colors_main);

	function colors_main() {
		//EDITOR.on("fileParse", colorize);

		EDITOR.preRenderFunctions.push(applyJScolors);
		
	}
	
	
	
	function applyJScolors(buffer, file) {
		// This is a preRender function! It must return the buffer!
		
		if(!file.parsed) return buffer;
		
		if(buffer.length === 0) return buffer;
		
		//var applyColor = applyColor1; // applyColor1 or applyColor2, applyColor1 might be sligly faster!?
		
		//console.time("applyJScolors");
		
		// Asume the buffer doesn't have any colors applied? Nope! 
		//resetColors(buffer); // Makes this function 6 times slower
		
		var lastRow = buffer[buffer.length-1];
		var lastIndex = lastRow.startIndex + Math.max(0, lastRow.length-1);
		
		// Color comments
		var comments = file.parsed.comments;
		var commentColor = EDITOR.settings.style.commentColor;
		
		if(comments) {
			for(var i=0; i<comments.length; i++) {
				if(comments[i].start > lastIndex) break;
				applyColor(buffer, comments[i].start, comments[i].end, commentColor, false, true);
			}
		}


		// Color quotes
		var quotes = file.parsed.quotes;
		var quoteColor = EDITOR.settings.style.quoteColor;
		
		if(quotes) {
			for(var i=0; i<quotes.length; i++) {
				if(quotes[i].start > lastIndex) break;
				applyColor(buffer, quotes[i].start, quotes[i].end, quoteColor, true, false);
			}
		}
		
		
		// Color xml tags
		var xmlTags = file.parsed.xmlTags;
		var xmlTagColor = EDITOR.settings.style.xmlTagColor;
		
		if(xmlTags) {
			for(var i=0; i<xmlTags.length; i++) {
				if(xmlTags[i].start > lastIndex) break;
				applyColor(buffer, xmlTags[i].start, xmlTags[i].start + xmlTags[i].wordLength, xmlTagColor, false, false);
				if(xmlTags[i].selfEnding) {
					applyColor(buffer, xmlTags[i].end-1, xmlTags[i].end, xmlTagColor, false, false);
				}
				else {
					applyColor(buffer, xmlTags[i].end, xmlTags[i].end, xmlTagColor, false, false);
				}
				
			}
		}

		
		//console.timeEnd("applyJScolors");

		return buffer;
	}
	
	function applyColor(buffer, startIndex, endIndex, color, quote, comment) {
		
		if(endIndex < buffer[0].startIndex) return; // Above the view. There can be thousands of these!
		
		for(var row=buffer.length-1; row>=0; row--) { // Start from bottom
			var renderRow = buffer[row];
			var from = Math.max(0, startIndex - renderRow.startIndex);
			var to = Math.min(renderRow.length-1, endIndex - renderRow.startIndex);
			
			for(var col=from; col<=to; col++) {
				renderRow.color[col] = color;
				
				// This needs to be refactored as it creates dependencies between plugins!
				if(quote) renderRow.quote[col] = true;
				else if(comment) renderRow.comment[col] = true;
			}
			
			if(renderRow.startIndex <= startIndex) break;
		}
	}
	
})();

