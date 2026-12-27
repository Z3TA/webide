function getArg(word) {

	/*
		Searches the process arguments for a flag and its optional value.
		ex: word = ["p", "papa", "pap"];

		-p 123
		-p=123
		--papa 123
		--pap 123
		--papa=123
		--pap=123
		--papa= 123       (empty= takes the next token)
		--papa            (no value -> true)

		Boolean values:
		false / no  -> false
		true / yes  -> true

		Underscores and hyphens in option names are treated as equivalent.
		If the same flag is given multiple times, the last one wins.
	*/

	var argv = process.argv.slice(2);

	if(typeof word == "string") {
		word = [word];
	}

	if(word.length == 0) throw new Error("Need at least one word to find an argument!");

	function normalize(name) {
		return String(name).replace(/^-+/, "").replace(/_/g, "-").toLowerCase();
	}

	function isValueToken(token) {
		if(token === undefined) return false;
		// Negative numbers (e.g. -1) are still treated as values.
		return token.charAt(0) != "-" || /^-\d/.test(token);
	}

	var wanted = {};
	for(var w=0; w<word.length; w++) {
		wanted[normalize(word[w])] = true;
	}

	var found = false;
	var result = undefined;

	for(var i=0; i<argv.length; i++) {
		var arg = argv[i];
		if(typeof arg != "string" || arg.length < 2 || arg.charAt(0) != "-") continue;

		var body = arg.replace(/^-+/, "");
		if(!body) continue;

		var eqIndex = body.indexOf("=");
		var key = eqIndex == -1 ? body : body.slice(0, eqIndex);
		if(!wanted[normalize(key)]) continue;

		var value;
		if(eqIndex != -1) {
			value = body.slice(eqIndex + 1);
			// --flag= followed by a value token behaves like --flag val
			if(value === "" && isValueToken(argv[i + 1])) {
				value = argv[i + 1];
				i++;
			}
		}
		else {
			var next = argv[i + 1];
			// Only consume the next token as a value if it does not look like another option.
			if(isValueToken(next)) {
				value = next;
				i++;
			}
		}

		if(value === undefined) result = true;
		else if(value === "false" || value === "no") result = false;
		else if(value === "true" || value === "yes") result = true;
		else result = value;
		found = true;
	}

	return found ? result : undefined;
}

module.exports = getArg;
