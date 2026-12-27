#!/usr/bin/env node
"use strict";

/*
	Test suite for shared/getArg.js

	Run with:
		node shared/getArg.test.js
*/

var assert = require("assert");
var getArg = require("./getArg.js");

var passed = 0;
var failed = 0;
var failures = [];
var originalArgv = process.argv.slice();

function withArgv(argv, fn) {
	process.argv = ["node", "server.js"].concat(argv);
	try {
		return fn();
	}
	finally {
		process.argv = originalArgv.slice();
	}
}

function test(name, fn) {
	try {
		fn();
		passed++;
		console.log("  ok    " + name);
	}
	catch(err) {
		failed++;
		failures.push({name: name, err: err});
		console.error("  FAIL  " + name);
		console.error("        " + err.message.split("\n").join("\n        "));
	}
}

function check(argv, names, expected) {
	withArgv(argv, function() {
		var actual = getArg(names);
		assert.deepStrictEqual(actual, expected,
			"argv=" + JSON.stringify(argv) +
			" names=" + JSON.stringify(names) +
			" expected=" + JSON.stringify(expected) +
			" actual=" + JSON.stringify(actual));
	});
}

console.log("shared/getArg.js test suite");
console.log("");

/* ------------------------------------------------------------------ */
/* Basic value parsing                                                */
/* ------------------------------------------------------------------ */

test("finds short flag with space: -p 124", function() {
	check(["-p", "124"], ["p", "p"], "124");
});

test("finds double-dashed flag with equals: --p=123", function() {
	check(["--p=123"], ["p", "p"], "123");
});

test("finds double-dashed flag with space: --p 123", function() {
	check(["--p", "123"], ["p", "p"], "123");
});

test("finds short flag with equals: -p=123", function() {
	check(["-p=123"], ["p", "p"], "123");
});

test("finds -p 124 and --p=123 when p is repeated in alias list", function() {
	withArgv(["-p", "124"], function() {
		assert.strictEqual(getArg(["p", "p"]), "124");
	});
	withArgv(["--p=123"], function() {
		assert.strictEqual(getArg(["p", "p"]), "123");
	});
});

test("find the correct variable", function() {
	withArgv(["-ap", "789", "-p", "123", "-pap", "456"], function() {
		assert.strictEqual(getArg(["p", "p"]), "123");
	});
	withArgv(["--p=123", "-ap", "789", "-pap", "456"], function() {
		assert.strictEqual(getArg(["p", "p"]), "123");
	});
});

test("the last variable with same name should have precedence", function() {
	withArgv(["-p", "789", "-p", "123"], function() {
		assert.strictEqual(getArg(["p", "p"]), "123");
	});
	withArgv(["--p=123", "--p=", "789"], function() {
		assert.strictEqual(getArg(["p", "p"]), "789");
	});
});

test("supports multiple aliases with short and long dashes", function() {
	check(["-p", "123"], ["p", "papa", "pap"], "123");
	check(["--p", "123"], ["p", "papa", "pap"], "123");
	check(["--papa", "123"], ["p", "papa", "pap"], "123");
	check(["--papa=123"], ["p", "papa", "pap"], "123");
	check(["--pap", "123"], ["p", "papa", "pap"], "123");
	check(["--pap=123"], ["p", "papa", "pap"], "123");
	check(["-papa", "123"], ["p", "papa", "pap"], "123");
	check(["-papa=123"], ["p", "papa", "pap"], "123");
	check(["-pap", "123"], ["p", "papa", "pap"], "123");
	check(["-pap=123"], ["p", "papa", "pap"], "123");
});

test("supports port aliases: -p, --p, -port, --port", function() {
	check(["-p", "8443"], ["p", "port"], "8443");
	check(["-p=8443"], ["p", "port"], "8443");
	check(["--p", "8443"], ["p", "port"], "8443");
	check(["--p=8443"], ["p", "port"], "8443");
	check(["-port", "8443"], ["p", "port"], "8443");
	check(["-port=8443"], ["p", "port"], "8443");
	check(["--port", "8443"], ["p", "port"], "8443");
	check(["--port=8443"], ["p", "port"], "8443");
});

test("supports string argument instead of array", function() {
	withArgv(["--ssl-config=/tmp/x.json"], function() {
		assert.strictEqual(getArg("ssl-config"), "/tmp/x.json");
	});
	withArgv(["-p", "123"], function() {
		assert.strictEqual(getArg("p"), "123");
	});
});

test("finds a flag in the middle of argv", function() {
	check(["foo", "bar", "--p", "123", "--ssl", "baz"], ["p", "p"], "123");
});

test("finds a flag at the end of argv", function() {
	check(["--foo", "bar", "--port=8443"], ["port"], "8443");
});

test("finds a flag at the beginning of argv", function() {
	check(["--port=8443", "--foo", "bar"], ["port"], "8443");
});

test("ignores positional arguments", function() {
	check(["server.js", "start", "--port", "8443"], ["port"], "8443");
});

/* ------------------------------------------------------------------ */
/* Missing flags / non-matches                                        */
/* ------------------------------------------------------------------ */

test("returns undefined when flag is missing", function() {
	check([], ["p", "port"], undefined);
	check(["--foo", "bar"], ["p", "port"], undefined);
	check(["--port=123"], ["ssl", "https"], undefined);
});

test("does not match prefixes or suffixes of option names", function() {
	check(["--portx=123"], ["p", "port"], undefined);
	check(["--xport=123"], ["p", "port"], undefined);
	check(["--pop=123"], ["p", "port"], undefined);
	check(["--port=123"], ["p", "por"], undefined);
	check(["--pport=123"], ["p", "port"], undefined);
});

test("does not match options embedded inside values", function() {
	check(["--password=--port=123"], ["port"], undefined);
});

test("ignores lone dash and empty arguments", function() {
	check(["-", "", "--ssl"], ["ssl"], true);
	check(["-", ""], ["p"], undefined);
});

/* ------------------------------------------------------------------ */
/* Bare flags and boolean values                                      */
/* ------------------------------------------------------------------ */

test("bare flags return true with either dash style", function() {
	check(["--ssl"], ["ssl", "https"], true);
	check(["-ssl"], ["ssl", "https"], true);
	check(["--https"], ["ssl", "https"], true);
	check(["-https"], ["ssl", "https"], true);
	check(["--crazy"], ["crazy", "crazy"], true);
	check(["--nouid"], ["nouid"], true);
	check(["--no-ssl"], ["no-ssl", "nossl"], true);
});

test("bare flag at end of argv returns true", function() {
	check(["--username", "admin", "--ssl"], ["ssl"], true);
});

test("explicit true/yes convert to boolean true", function() {
	check(["--ssl=true"], ["ssl"], true);
	check(["--ssl", "true"], ["ssl"], true);
	check(["--ssl=yes"], ["ssl"], true);
	check(["--ssl", "yes"], ["ssl"], true);
	check(["-ssl=true"], ["ssl"], true);
	check(["-ssl", "true"], ["ssl"], true);
});

test("explicit false/no convert to boolean false", function() {
	check(["--ssl=false"], ["ssl"], false);
	check(["--ssl", "false"], ["ssl"], false);
	check(["--ssl=no"], ["ssl"], false);
	check(["--ssl", "no"], ["ssl"], false);
	check(["-ssl=false"], ["ssl"], false);
	check(["-ssl", "false"], ["ssl"], false);
});

test("other values are returned verbatim", function() {
	check(["--ssl=maybe"], ["ssl"], "maybe");
	check(["--ssl", "maybe"], ["ssl"], "maybe");
	check(["--ssl=1"], ["ssl"], "1");
	check(["--ssl=0"], ["ssl"], "0");
	check(["--ssl="], ["ssl"], "");
});

/* ------------------------------------------------------------------ */
/* Separating flags from values                                       */
/* ------------------------------------------------------------------ */

test("does not swallow the next flag as a value", function() {
	withArgv(["--ssl", "--port=8443"], function() {
		assert.strictEqual(getArg(["ssl", "https"]), true);
		assert.strictEqual(getArg(["p", "port"]), "8443");
	});
	withArgv(["--ssl", "-p", "8443"], function() {
		assert.strictEqual(getArg(["ssl"]), true);
		assert.strictEqual(getArg(["p"]), "8443");
	});
	withArgv(["--port", "--ssl"], function() {
		assert.strictEqual(getArg(["port"]), true);
		assert.strictEqual(getArg(["ssl"]), true);
	});
});

test("negative numbers are consumed as values", function() {
	check(["--port", "-1"], ["port"], "-1");
	check(["-p", "-5"], ["p"], "-5");
	check(["--offset=-10"], ["offset"], "-10");
	check(["--timeout", "-30"], ["timeout"], "-30");
});

test("non-numeric dash tokens are treated as flags, not values", function() {
	withArgv(["--ssl", "-x"], function() {
		assert.strictEqual(getArg(["ssl"]), true);
		assert.strictEqual(getArg(["x"]), true);
	});
});

/* ------------------------------------------------------------------ */
/* Values with special characters                                     */
/* ------------------------------------------------------------------ */

test("values may contain equals signs", function() {
	check(["--password=a=b=c"], ["password"], "a=b=c");
	check(["--ssl-config=/tmp/a=b.json"], ["ssl-config"], "/tmp/a=b.json");
	check(["-p=1=2"], ["p"], "1=2");
});

test("values may contain spaces when passed as a single argv token", function() {
	check(["--password", "a b c"], ["password"], "a b c");
	check(["--password=a b c"], ["password"], "a b c");
});

test("values with leading dashes work with equals form", function() {
	check(["--password=-secret"], ["password"], "-secret");
	check(["--pattern=--foo"], ["pattern"], "--foo");
});

/* ------------------------------------------------------------------ */
/* Name normalization                                                 */
/* ------------------------------------------------------------------ */

test("option names are case-insensitive", function() {
	check(["--PORT=8443"], ["port"], "8443");
	check(["--Ssl"], ["ssl"], true);
	check(["-LL", "6"], ["ll"], "6");
	check(["--UserName=admin"], ["username"], "admin");
});

test("underscores and hyphens in option names are equivalent", function() {
	check(["--ssl_config=/tmp/x.json"], ["ssl-config"], "/tmp/x.json");
	check(["--ssl-config=/tmp/x.json"], ["ssl_config"], "/tmp/x.json");
	check(["--no_ssl"], ["no-ssl", "nossl"], true);
	check(["--no-ssl"], ["no_ssl", "nossl"], true);
	check(["--tls_cert", "/tmp/c.pem"], ["tls-cert"], "/tmp/c.pem");
});

/* ------------------------------------------------------------------ */
/* Ordering / repeated flags / misc                                   */
/* ------------------------------------------------------------------ */

test("last matching flag wins when the same flag is repeated", function() {
	check(["--p", "1", "--p", "2"], ["p"], "2");
});

test("does not mutate process.argv", function() {
	withArgv(["--ssl", "--port", "8443"], function() {
		var before = process.argv.slice();
		getArg(["ssl"]);
		getArg(["port"]);
		assert.deepStrictEqual(process.argv, before);
	});
});

test("throws on empty names array", function() {
	withArgv([], function() {
		assert.throws(function() {
			getArg([]);
		}, /Need at least one word/);
	});
});

/* ------------------------------------------------------------------ */
/* Real-world server.js flag combinations                             */
/* ------------------------------------------------------------------ */

test("parses realistic server.js argument line", function() {
	var argv = [
		"--username=admin",
		"--password=secret",
		"--ip", "0.0.0.0",
		"--port", "8443",
		"--ssl",
		"--ssl-config", "/tmp/ssl-config.json",
		"--loglevel=6"
	];
	withArgv(argv, function() {
		assert.strictEqual(getArg(["user", "user", "username"]), "admin");
		assert.strictEqual(getArg(["pw", "pw", "password"]), "secret");
		assert.strictEqual(getArg(["ip", "ip"]), "0.0.0.0");
		assert.strictEqual(getArg(["p", "port"]), "8443");
		assert.strictEqual(getArg(["ssl", "https"]), true);
		assert.strictEqual(getArg(["no-ssl", "nossl", "no-https", "nohttps", "http"]), undefined);
		assert.strictEqual(getArg(["ssl-config", "ssl-config-path"]), "/tmp/ssl-config.json");
		assert.strictEqual(getArg(["ll", "loglevel"]), "6");
	});
});

test("parses boolean negation flags correctly", function() {
	withArgv(["--username", "admin", "--password", "pw", "--no-ssl"], function() {
		assert.strictEqual(!!getArg(["no-ssl", "nossl", "no-https", "nohttps", "http"]), true);
		assert.strictEqual(!!getArg(["ssl", "https"]), false);
	});
	withArgv(["--username", "admin", "--password", "pw", "--ssl=false"], function() {
		assert.strictEqual(!!getArg(["ssl", "https"]), false);
	});
	withArgv(["--username", "admin", "--password", "pw", "--no-ssl=false"], function() {
		assert.strictEqual(!!getArg(["no-ssl", "nossl"]), false);
	});
});

console.log("");
console.log(passed + " passed, " + failed + " failed");

if(failed > 0) {
	for(var i=0; i<failures.length; i++) {
		console.error("");
		console.error("Failure: " + failures[i].name);
		console.error(failures[i].err && failures[i].err.stack ? failures[i].err.stack : failures[i].err);
	}
	process.exit(1);
}
