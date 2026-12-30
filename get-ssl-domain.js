#!/usr/bin/env node
"use strict";

/*
	get-ssl-domain.js

	Registers (or reuses) a free, randomly named, easy-to-remember domain and
	obtains a trusted Let's Encrypt certificate for it via the DNS-01 challenge.
	The domain, certificate and private key are saved to a JSON config file
	(default: <repo>/secrets/ssl-config.json). When you then start the WebIDE server with
	--username and --password, it automatically detects that config and listens
	over HTTPS (honoring --port if given).

	Supported DNS providers (all support DNS-01 without exposing your LAN server):

	1. dynv6 (default, https://dynv6.com)
	   Domains look like: brave-otter.dynv6.net
	   Credentials: an HTTP token (--token or DYNV6_TOKEN), or your dynv6 account
	   email/password (--email/--password or DYNV6_EMAIL/DYNV6_PASSWORD).
	   If no dynv6 account exists for that email, a free account is registered
	   automatically (password min 8 chars); confirm the email from dynv6 and the
	   script waits for activation, creates an HTTP token and registers a random
	   *.dynv6.net zone pointing at your LAN IP.

	2. deSEC (https://desec.io)  --provider=desec
	   Domains look like: brave-otter.dedyn.io
	   NOTE: deSEC has suspended new dedyn.io registrations, so this provider only
	   works with an existing deSEC domain/account. Credentials: --token/DESEC_TOKEN
	   or --email/--password (DESEC_EMAIL/DESEC_PASSWORD).

	3. DuckDNS (https://www.duckdns.org)  --provider=duckdns
	   Domains look like: brave-otter.duckdns.org
	   Credentials: your DuckDNS token (--token or DUCKDNS_TOKEN). The domain must
	   be added in your DuckDNS account first (DuckDNS has no domain-create API).

	4. Your own bind9 DNS server running letsencrypt/letsEncryptDns.js  --provider=letsencryptdns
	   Domains look like: user.webide.se (the TLD must be in letsEncryptDns.conf.json)
	   Credentials: the secret in letsEncryptDns.conf.json (--token or LETSENCRYPTDNS_SECRET),
	   and the server's URL (--dns-url or LETSENCRYPTDNS_URL, default https://zetafiles.org/DNS/txt).
	   It only adds TXT records: the A record (and the * wildcard) are in the zone file.
	   No secret or --domain is needed on a 10.0.0.x LAN: 10.0.0.53 gets 53.webide-test.webtigerteam.com
	   (and *.53.webide-test.webtigerteam.com), a public zone where every 10.0.0.x has a name.

	Usage:
	   node get-ssl-domain.js --email=you@example.com --password=secret   (dynv6)
	   node get-ssl-domain.js --provider=dynv6 --token=<dynv6-http-token>
	   node get-ssl-domain.js --provider=desec --token=<deSEC-API-token>
	   node get-ssl-domain.js --provider=duckdns --token=<duckdns-token>
	   node get-ssl-domain.js --provider=letsencryptdns --token=<secret> --domain=user.webide.se
	   node get-ssl-domain.js --provider=letsencryptdns   (on 10.0.0.x, eg. 53.webide-test.webtigerteam.com)
	   node get-ssl-domain.js --ip=192.168.1.50
	   node get-ssl-domain.js --force          # re-issue certificate
	   node get-ssl-domain.js --new-domain     # register a new random domain
	   node get-ssl-domain.js --staging        # use Let's Encrypt staging (untrusted)
	   node get-ssl-domain.js --no-save-token  # do not store API token in config JSON
	   node get-ssl-domain.js --config=secrets/ssl-config.desec.json   # eg. one config per provider

	Then start the server on your LAN, for example:
	   node server/server.js --username=admin --password=admin --ip=0.0.0.0 --port=8443
	   # and open https://<domain>:8443/ from another computer on the LAN
*/

var module_fs = require("fs");
var module_path = require("path");
var module_os = require("os");
var module_dns = require("dns");
var module_crypto = require("crypto");
var module_https = require("https");
var module_http = require("http");

var module_sslConfig = require("./shared/sslConfig.js");

var LETSENCRYPT_PRODUCTION = "https://acme-v02.api.letsencrypt.org/directory";
var LETSENCRYPT_STAGING = "https://acme-staging-v02.api.letsencrypt.org/directory";
var DESEC_API_BASE = (process.env.DESEC_API_BASE || "https://desec.io/api/v1").replace(/\/+$/, "");
var DUCKDNS_API_BASE = process.env.DUCKDNS_API_BASE || "https://www.duckdns.org/update";
var DYNV6_API_BASE = (process.env.DYNV6_API_BASE || "https://dynv6.com/api/v2").replace(/\/+$/, "");
var DYNV6_WEB_BASE = (process.env.DYNV6_WEB_BASE || "https://dynv6.com").replace(/\/+$/, "");

// Sent with every request. Automated scripts are often blocked, so tell who we are instead of sending none (or the Node.js default)
var USER_AGENT = process.env.SSL_USER_AGENT || "WebIDE <editor@webtigerteam.com>";

var DYNV6_TIMEOUT_MS = 10 * 60 * 1000;

var VERBOSE = false;

function log() {
	var args = Array.prototype.slice.call(arguments);
	args.unshift("[get-ssl-domain]");
	console.log.apply(console, args);
}

function debug() {
	if(!VERBOSE) return;
	var args = Array.prototype.slice.call(arguments);
	args.unshift("[get-ssl-domain]");
	console.log.apply(console, args);
}

function sleep(ms) {
	return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

/*
	Simple CLI argument parser:
	--name=value, --name value, -name value, --flag, -flag
*/
function parseArgs(argv) {
	var args = {};
	for(var i=0; i<argv.length; i++) {
		var arg = argv[i];
		if(arg == "-h" || arg == "--help") {
			args.help = true;
			continue;
		}
		if(!arg || arg.charAt(0) != "-") continue;
		var eqIndex = arg.indexOf("=");
		var key;
		var value;
		if(eqIndex != -1) {
			key = arg.slice(0, eqIndex);
			value = arg.slice(eqIndex + 1);
		}
		else {
			key = arg;
			var next = argv[i + 1];
			if(next !== undefined && next.charAt(0) != "-") {
				value = next;
				i++;
			}
			else value = true;
		}
		key = key.replace(/^-+/, "").replace(/_/g, "-").toLowerCase();
		args[key] = value;
	}
	return args;
}

function printHelp() {
	// Print the header comment (up to the closing */)
	var source = module_fs.readFileSync(__filename, "utf8");
	var match = source.match(/\/\*([\s\S]*?)\*\//);
	if(match) console.log(match[1].replace(/^\s*\n/gm, "").replace(/^\t/gm, ""));
}

/* ------------------------------------------------------------------ */
/* Random memorable domain names                                       */
/* ------------------------------------------------------------------ */

var ADJECTIVES = [
	"amber", "bold", "brave", "bright", "brisk", "calm", "clever", "cozy",
	"crisp", "dapper", "eager", "fancy", "fluffy", "gentle", "glad", "golden",
	"happy", "humble", "jolly", "keen", "kind", "lively", "lucky", "mellow",
	"merry", "misty", "nimble", "noble", "plucky", "pretty", "proud", "quick",
	"quiet", "rapid", "rosy", "rustic", "shiny", "silent", "sleepy", "snappy",
	"snug", "solar", "sunny", "super", "swift", "tidy", "tiny", "vivid",
	"warm", "wise", "witty", "zesty"
];

var NOUNS = [
	"badger", "beaver", "bison", "camel", "comet", "coral", "crane", "dolphin",
	"falcon", "ferret", "finch", "fox", "gecko", "harbor", "hedgehog", "heron",
	"koala", "lemur", "lynx", "maple", "meadow", "moose", "narwhal", "oasis",
	"otter", "owl", "panda", "panther", "penguin", "pine", "planet", "puffin",
	"rabbit", "raven", "river", "robin", "seal", "sparrow", "squirrel", "star",
	"summit", "tiger", "toucan", "turtle", "walrus", "whale", "willow", "wolf",
	"wren", "zebra"
];

function randomIndex(length) {
	if(typeof module_crypto.randomInt == "function") {
		return module_crypto.randomInt(length);
	}
	return Math.floor(Math.random() * length);
}

function generateRandomLabel(usedLabels) {
	if(!usedLabels) usedLabels = {};
	for(var attempts=0; attempts<1000; attempts++) {
		var adjective = ADJECTIVES[randomIndex(ADJECTIVES.length)];
		var noun = NOUNS[randomIndex(NOUNS.length)];
		var label = adjective + "-" + noun;
		if(!usedLabels[label]) {
			usedLabels[label] = true;
			return label;
		}
	}
	throw new Error("Unable to generate a unique random domain label");
}

function generateRandomDomain(suffix, usedLabels) {
	return generateRandomLabel(usedLabels) + "." + suffix;
}

/* ------------------------------------------------------------------ */
/* LAN IP detection                                                    */
/* ------------------------------------------------------------------ */

function isPrivateIPv4(ip) {
	var parts = ip.split(".").map(function(p) { return parseInt(p, 10); });
	if(parts.length != 4 || parts.some(isNaN)) return false;
	if(parts[0] == 10) return true;
	if(parts[0] == 172 && parts[1] >= 16 && parts[1] <= 31) return true;
	if(parts[0] == 192 && parts[1] == 168) return true;
	return false;
}

function isIPv4(ip) {
	var parts = String(ip).split(".");
	if(parts.length != 4) return false;
	return parts.every(function(part) {
		if(!/^\d{1,3}$/.test(part)) return false;
		var n = parseInt(part, 10);
		return n >= 0 && n <= 255;
	});
}

function detectLanIp() {
	var interfaces = module_os.networkInterfaces();
	var candidates = [];
	Object.keys(interfaces).forEach(function(name) {
		interfaces[name].forEach(function(iface) {
			if(iface.family != "IPv4" && iface.family != 4) return;
			if(iface.internal) return;
			if(!isIPv4(iface.address)) return;
			candidates.push({name: name, address: iface.address, private: isPrivateIPv4(iface.address)});
		});
	});
	// Prefer private LAN addresses, then any other non-internal IPv4
	candidates.sort(function(a, b) {
		if(a.private != b.private) return a.private ? -1 : 1;
		return 0;
	});
	if(candidates.length == 0) return null;
	debug("Detected network interfaces:", JSON.stringify(candidates));
	return candidates[0].address;
}

/* ------------------------------------------------------------------ */
/* Small HTTP(S) helper                                                */
/* ------------------------------------------------------------------ */

/*
	Shows how long we have waited for a slow request, as a bar that fills up until it times out:
	[##########..............................] 2m30s of 10m0s  dynv6 GET /zones/123/records
	Only shows up if the request takes more then a few seconds. Updates the line in a terminal, otherwise prints a line every minute.
*/
function startWaitProgress(label, timeoutMs) {
	var startTime = Date.now();
	var isTTY = !!process.stderr.isTTY;
	var barWidth = 40;
	var lastPrintedMinute = -1;
	var shown = false;
	var interval = setInterval(updateWaitProgress, 1000);

	function formatTime(ms) {
		var seconds = Math.floor(ms / 1000);
		return Math.floor(seconds / 60) + "m" + (seconds % 60) + "s";
	}

	function updateWaitProgress() {
		var waited = Date.now() - startTime;
		if(waited < 3000) return; // Don't bother for fast requests

		if(isTTY) {
			var filled = Math.min(barWidth, Math.round(barWidth * waited / timeoutMs));
			var bar = "[" + new Array(filled + 1).join("#") + new Array(barWidth - filled + 1).join(".") + "]";
			process.stderr.write("\r" + bar + " " + formatTime(waited) + " of " + formatTime(timeoutMs) + "  " + label + "\x1b[K");
			shown = true;
		}
		else {
			var minute = Math.floor(waited / 60000);
			if(minute != lastPrintedMinute) {
				lastPrintedMinute = minute;
				log("Still waiting for " + label + " (" + formatTime(waited) + " of " + formatTime(timeoutMs) + ") ...");
			}
		}
	}

	return function stopWaitProgress() {
		clearInterval(interval);
		if(shown) process.stderr.write("\r\x1b[K"); // Clear the line
	};
}

function httpRequestOnce(urlStr, options) {
	options = options || {};
	var method = options.method || "GET";
	var headers = Object.assign({}, options.headers || {});
	if(!headers["User-Agent"]) headers["User-Agent"] = USER_AGENT;
	var body = options.body;
	var timeoutMs = options.timeout || 30000;

	return new Promise(function(resolve, reject) {
		var url;
		try {
			url = new URL(urlStr);
		}
		catch(err) {
			return reject(new Error("Invalid URL: " + urlStr));
		}
		var isHttps = url.protocol == "https:";
		var transport = isHttps ? module_https : module_http;
		if(body !== undefined && body !== null && !Buffer.isBuffer(body) && typeof body != "string") {
			body = JSON.stringify(body);
			if(!headers["Content-Type"]) headers["Content-Type"] = "application/json";
		}
		if(body !== undefined && body !== null) {
			headers["Content-Length"] = Buffer.byteLength(body);
		}
		var reqOptions = {
			protocol: url.protocol,
			hostname: url.hostname,
			port: url.port || (isHttps ? 443 : 80),
			path: url.pathname + url.search,
			method: method,
			headers: headers,
			// Without it the "timeout" event below comes from Node's default agent, which gives up after 5s (Node.js 19+), and dynv6 is often slower than that
			timeout: timeoutMs
		};
		var stopWaitProgress = options.progressLabel ? startWaitProgress(options.progressLabel, timeoutMs) : function noWaitProgress() {};
		var req = transport.request(reqOptions, function(res) {
			var chunks = [];
			res.on("data", function(chunk) { chunks.push(chunk); });
			res.on("end", function() {
				stopWaitProgress();
				resolve({
					statusCode: res.statusCode || 0,
					headers: res.headers,
					body: Buffer.concat(chunks).toString("utf8")
				});
			});
		});
		req.on("timeout", function() {
			req.destroy(new Error("Request timed out: " + method + " " + urlStr));
		});
		req.on("error", function(err) {
			stopWaitProgress();
			reject(err);
		});
		if(body !== undefined && body !== null) req.write(body);
		req.end();
	});
}

function httpRequest(urlStr, options) {
	options = options || {};
	var method = options.method || "GET";
	var headers = Object.assign({}, options.headers || {});
	var body = options.body;
	var redirectsLeft = options.followRedirects === undefined ? 5 : options.followRedirects;
	var timeoutMs = options.timeout || 30000;

	return httpRequestOnce(urlStr, options).then(function(resp) {
		var statusCode = resp.statusCode;
		if([301, 302, 303, 307, 308].indexOf(statusCode) != -1 && resp.headers.location && redirectsLeft > 0) {
			var nextUrl = new URL(resp.headers.location, urlStr).toString();
			var nextMethod = method;
			var nextBody = body;
			if(statusCode == 303 || ((statusCode == 301 || statusCode == 302) && method == "POST")) {
				nextMethod = "GET";
				nextBody = undefined;
			}
			var nextHeaders = Object.assign({}, headers);
			delete nextHeaders["Content-Length"];
			if(nextMethod == "GET") delete nextHeaders["Content-Type"];
			return httpRequest(nextUrl, {
				method: nextMethod,
				headers: nextHeaders,
				body: nextBody,
				followRedirects: redirectsLeft - 1,
				timeout: timeoutMs
			});
		}
		return resp;
	});
}

function tryParseJson(str) {
	if(!str) return null;
	try { return JSON.parse(str); } catch(err) { return null; }
}

function httpRequestJson(urlStr, options) {
	return httpRequest(urlStr, options).then(function(resp) {
		resp.json = tryParseJson(resp.body);
		return resp;
	});
}

function describeHttpError(resp, context) {
	var json = resp.json || tryParseJson(resp.body);
	var detail = "";
	if(json) {
		if(typeof json.detail == "string") detail = json.detail;
		else if(json.error) detail = typeof json.error == "string" ? json.error : JSON.stringify(json.error);
		else detail = JSON.stringify(json);
	}
	else if(resp.body) {
		detail = resp.body.slice(0, 500);
	}
	return (context ? context + ": " : "") + "HTTP " + resp.statusCode + (detail ? " - " + detail : "");
}

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* Cookie-aware web session + HTML form helpers (for dynv6 web login)   */
/* ------------------------------------------------------------------ */

function parseSetCookieHeaders(headers) {
	var raw = headers && headers["set-cookie"];
	if(!raw) return [];
	var arr = Array.isArray(raw) ? raw : [raw];
	var out = [];
	arr.forEach(function(line) {
		var first = String(line).split(";")[0];
		var eq = first.indexOf("=");
		if(eq > 0) {
			out.push({
				name: first.slice(0, eq).trim(),
				value: first.slice(eq + 1).trim()
			});
		}
	});
	return out;
}

function encodeFormFields(fields) {
	return fields.map(function(field) {
		var value = field.value === undefined || field.value === null ? "" : String(field.value);
		return encodeURIComponent(field.name) + "=" + encodeURIComponent(value);
	}).join("&");
}

function WebSession() {
	this.cookies = {};
}

WebSession.prototype._cookieHeader = function() {
	var self = this;
	return Object.keys(this.cookies).map(function(name) {
		return name + "=" + self.cookies[name];
	}).join("; ");
};

WebSession.prototype._storeCookies = function(headers) {
	var self = this;
	parseSetCookieHeaders(headers).forEach(function(cookie) {
		self.cookies[cookie.name] = cookie.value;
	});
};

WebSession.prototype.request = function(urlStr, options) {
	options = options || {};
	var self = this;
	var redirectsLeft = options.followRedirects === undefined ? 10 : options.followRedirects;
	var timeoutMs = options.timeout || 30000;

	function perform(url, method, headers, body) {
		var hdrs = Object.assign({}, headers);
		var cookieHeader = self._cookieHeader();
		if(cookieHeader) hdrs["Cookie"] = cookieHeader;
		else delete hdrs["Cookie"];
		return httpRequestOnce(url, {method: method, headers: hdrs, body: body, timeout: timeoutMs}).then(function(resp) {
			self._storeCookies(resp.headers);
			if([301, 302, 303, 307, 308].indexOf(resp.statusCode) != -1 && resp.headers.location && redirectsLeft > 0) {
				redirectsLeft--;
				var nextUrl = new URL(resp.headers.location, url).toString();
				var nextMethod = method;
				var nextBody = body;
				if(resp.statusCode == 303 || ((resp.statusCode == 301 || resp.statusCode == 302) && method == "POST")) {
					nextMethod = "GET";
					nextBody = undefined;
				}
				var nextHeaders = Object.assign({}, headers);
				delete nextHeaders["Content-Length"];
				delete nextHeaders["Cookie"];
				if(nextMethod == "GET") delete nextHeaders["Content-Type"];
				return perform(nextUrl, nextMethod, nextHeaders, nextBody);
			}
			return {
				statusCode: resp.statusCode,
				headers: resp.headers,
				body: resp.body,
				url: url
			};
		});
	}

	return perform(urlStr, options.method || "GET", Object.assign({"User-Agent": USER_AGENT}, options.headers || {}), options.body);
};

WebSession.prototype.get = function(urlStr, options) {
	return this.request(urlStr, Object.assign({}, options || {}, {method: "GET"}));
};

WebSession.prototype.postForm = function(urlStr, fields, options) {
	options = options || {};
	var body = Array.isArray(fields) ? encodeFormFields(fields) : encodeFormFields(Object.keys(fields).map(function(name) {
		return {name: name, value: fields[name]};
	}));
	var headers = Object.assign({"Content-Type": "application/x-www-form-urlencoded"}, options.headers || {});
	return this.request(urlStr, Object.assign({}, options, {method: "POST", headers: headers, body: body}));
};

function decodeHtmlEntities(str) {
	return String(str)
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
		.replace(/&nbsp;/g, " ");
}

function htmlToText(html) {
	return decodeHtmlEntities(String(html || "")
		.replace(/<script\b[\s\S]*?<\/script>/gi, " ")
		.replace(/<style\b[\s\S]*?<\/style>/gi, " ")
		.replace(/<[^>]*>/g, " "))
		.replace(/\s+/g, " ")
		.trim();
}

function parseTagAttributes(attrStr) {
	var attrs = {};
	var re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
	var m;
	while((m = re.exec(attrStr || ""))) {
		var name = m[1].toLowerCase();
		var value = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ""));
		attrs[name] = decodeHtmlEntities(value);
	}
	return attrs;
}

function parseHtmlForms(html) {
	var forms = [];
	html = String(html || "");
	var formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
	var m;
	while((m = formRe.exec(html))) {
		var attrs = parseTagAttributes(m[1]);
		var inner = m[2];
		var fields = [];
		var inputRe = /<input\b([^>]*?)\/?>/gi;
		var im;
		while((im = inputRe.exec(inner))) {
			var a = parseTagAttributes(im[1]);
			if(!a.name) continue;
			fields.push({
				tag: "input",
				name: a.name,
				type: (a.type || "text").toLowerCase(),
				value: a.value !== undefined ? a.value : "",
				checked: a.checked !== undefined,
				required: a.required !== undefined,
				id: a.id || ""
			});
		}
		var selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
		var sm;
		while((sm = selectRe.exec(inner))) {
			var sa = parseTagAttributes(sm[1]);
			if(!sa.name) continue;
			var options = [];
			var optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
			var om;
			while((om = optRe.exec(sm[2]))) {
				var oa = parseTagAttributes(om[1]);
				options.push({
					value: oa.value !== undefined ? oa.value : decodeHtmlEntities(om[2].replace(/<[^>]*>/g, "").trim()),
					selected: oa.selected !== undefined
				});
			}
			fields.push({
				tag: "select",
				name: sa.name,
				type: "select",
				value: "",
				checked: false,
				required: sa.required !== undefined,
				multiple: sa.multiple !== undefined,
				options: options
			});
		}
		var textareaRe = /<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi;
		var tm;
		while((tm = textareaRe.exec(inner))) {
			var ta = parseTagAttributes(tm[1]);
			if(!ta.name) continue;
			fields.push({
				tag: "textarea",
				name: ta.name,
				type: "textarea",
				value: decodeHtmlEntities(tm[2]),
				checked: false,
				required: ta.required !== undefined,
				id: ta.id || ""
			});
		}
		forms.push({
			attrs: attrs,
			action: attrs.action || "",
			method: (attrs.method || "get").toLowerCase(),
			id: attrs.id || "",
			fields: fields,
			inner: inner
		});
	}
	return forms;
}

function findCsrfToken(html) {
	var forms = parseHtmlForms(html);
	for(var i=0; i<forms.length; i++) {
		for(var j=0; j<forms[i].fields.length; j++) {
			var f = forms[i].fields[j];
			if(f.name == "authenticity_token" && f.value) return f.value;
		}
	}
	var inputRe = /<input\b([^>]*)>/gi;
	var m;
	var best = null;
	while((m = inputRe.exec(html || ""))) {
		var a = parseTagAttributes(m[1]);
		if(a.name == "csrf-token" && a.content) return a.content;
		if(a.name == "authenticity_token" && a.value && !best) best = a.value;
		if(a.value && !best) {
			// Some inputs put value before name; keep searching
		}
	}
	if(best) return best;
	var metaRe = /<meta\b([^>]*)>/gi;
	while((m = metaRe.exec(html || ""))) {
		var ma = parseTagAttributes(m[1]);
		if((ma.name == "csrf-token" || ma.name == "csrf-param") && ma.content) {
			if(ma.name == "csrf-token") return ma.content;
		}
	}
	return null;
}

function findPostForm(forms, preferRegex) {
	var candidates = forms.filter(function(form) {
		if(form.method != "post") return false;
		if(/sign_out|logout|search/i.test(form.action + " " + form.id)) return false;
		return true;
	});
	if(preferRegex) {
		var preferred = candidates.filter(function(form) {
			return preferRegex.test(form.action + " " + form.id + " " + form.inner);
		});
		if(preferred.length > 0) return preferred[0];
	}
	return candidates[0] || null;
}

function buildFormPayload(form, options) {
	options = options || {};
	var fillValue = options.fillValue || "webide-ssl";
	var payload = [];
	var textFields = form.fields.filter(function(f) {
		return f.tag == "input" && ["text", "search", "url", "tel", "number"].indexOf(f.type) != -1;
	});
	var submitIncluded = false;
	form.fields.forEach(function(f) {
		if(f.tag == "select") {
			if(f.multiple) {
				var selected = f.options.filter(function(o) { return o.selected; });
				if(selected.length == 0 && options.fillAll) selected = f.options.filter(function(o) { return o.value !== ""; });
				selected.forEach(function(o) { payload.push({name: f.name, value: o.value}); });
			}
			else {
				var sel = f.options.filter(function(o) { return o.selected; })[0] || f.options[0];
				if(sel && sel.value !== "") payload.push({name: f.name, value: sel.value});
			}
			return;
		}
		if(f.tag == "textarea") {
			payload.push({name: f.name, value: f.value || fillValue});
			return;
		}
		var type = f.type;
		if(["submit", "button", "reset", "image", "file"].indexOf(type) != -1) {
			if(type == "submit" && !submitIncluded && f.name && options.includeSubmit !== false) {
				payload.push({name: f.name, value: f.value || "Create"});
				submitIncluded = true;
			}
			return;
		}
		if(type == "checkbox" || type == "radio") {
			if(f.checked || (options.checkAll && type == "checkbox")) {
				payload.push({name: f.name, value: f.value || "1"});
			}
			return;
		}
		if(type == "hidden" || type == "password" || type == "email") {
			if(f.value !== "") payload.push({name: f.name, value: f.value});
			return;
		}
		var val = f.value;
		if(!val) {
			var lowerName = (f.name + " " + (f.id || "")).toLowerCase();
			if(options.fillAll || f.required || /name|label|comment|description|title|note/.test(lowerName) || textFields.length == 1) {
				val = fillValue;
			}
		}
		if(val !== "" || f.required) payload.push({name: f.name, value: val});
	});
	return payload;
}

function extractErrorFromHtml(html) {
	var text = htmlToText(html);
	var patterns = [
		/Please review the problems below:\s*(.{0,400})/i,
		/error[^:]{0,30}:\s*(.{0,300})/i,
		/(Invalid email or password\.)/i,
		/(Email has already been taken[^.]*)/i,
		/(Password is too short[^.]*)/i,
		/(You have to confirm your email address[^.]*)/i
	];
	for(var i=0; i<patterns.length; i++) {
		var m = text.match(patterns[i]);
		if(m) return (m[1] || m[0]).trim().slice(0, 400);
	}
	return null;
}

function collectKeyObjects(node, out, seen) {
	if(!node || typeof node != "object") return;
	if(seen.indexOf(node) != -1) return;
	seen.push(node);
	if(Array.isArray(node)) {
		node.forEach(function(item) { collectKeyObjects(item, out, seen); });
		return;
	}
	var dataVal = null;
	if(typeof node.data == "string") dataVal = node.data;
	else if(typeof node.token == "string") dataVal = node.token;
	else if(typeof node.value == "string" && (node.id !== undefined || node.type !== undefined || node.kind !== undefined)) dataVal = node.value;
	if(dataVal && dataVal.length >= 12 && dataVal.length <= 512 &&
		(node.id !== undefined || node.type !== undefined || node.kind !== undefined || node.name !== undefined || node.regen !== undefined)) {
		out.push({
			id: node.id !== undefined ? String(node.id) : null,
			data: dataVal,
			type: String(node.type || node.kind || "").toLowerCase(),
			name: typeof node.name == "string" ? node.name : "",
			raw: node
		});
	}
	Object.keys(node).forEach(function(key) {
		var value = node[key];
		if(value && typeof value == "object") collectKeyObjects(value, out, seen);
	});
}

function extractKeyObjectsFromJson(json) {
	var out = [];
	collectKeyObjects(json, out, []);
	return out;
}

function extractTokensFromHtml(html) {
	var found = [];
	function add(value) {
		if(!value) return;
		value = String(value).trim();
		if(value.length < 12 || value.length > 512) return;
		if(/\s/.test(value)) return;
		if(found.indexOf(value) == -1) found.push(value);
	}
	var re1 = /<textarea\b[^>]*class=["'][^"']*key-data[^"']*["'][^>]*>([^<]+)<\/textarea>/gi;
	var m;
	while((m = re1.exec(html || ""))) add(decodeHtmlEntities(m[1]));
	var re2 = /"data"\s*:\s*"([^"]+)"/gi;
	while((m = re2.exec(html || ""))) add(m[1]);
	var re3 = /"token"\s*:\s*"([^"]+)"/gi;
	while((m = re3.exec(html || ""))) add(m[1]);
	var re4 = /data-(?:token|key|data)=["']([^"']+)["']/gi;
	while((m = re4.exec(html || ""))) add(m[1]);
	return found;
}

function extractKeyObjectsFromHtml(html, options) {
	html = String(html || "");
	options = options || {};
	if(options.sectionId) {
		var secRe = new RegExp('<section[^>]*id=["\']' + options.sectionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\'][^>]*>([\\s\\S]*?)<\\/section>', 'i');
		var sec = html.match(secRe);
		if(sec) html = sec[1];
	}
	var out = [];
	var seen = {};
	function addObject(obj) {
		if(!obj || !obj.data) return;
		var key = (obj.id || "") + "|" + obj.data;
		if(seen[key]) return;
		seen[key] = true;
		out.push(obj);
	}
	function parseAttrJson(raw) {
		if(!raw) return null;
		var candidates = [raw, decodeHtmlEntities(raw)];
		for(var i=0; i<candidates.length; i++) {
			var parsed = tryParseJson(candidates[i]);
			if(parsed) return parsed;
		}
		return null;
	}
	var tagRe = /<[a-zA-Z][a-zA-Z0-9-]*\b([^>]*)>/g;
	var m;
	while((m = tagRe.exec(html))) {
		var attrStr = m[1];
		if(!/(?:^|\s)(?::k|v-bind:k|data-k|k)\s*=/i.test(attrStr) && !/key-data/i.test(attrStr)) continue;
		var attrs = parseTagAttributes(attrStr);
		var raw = attrs[":k"] || attrs["v-bind:k"] || attrs["k"] || attrs["data-k"] || attrs["data"];
		if(!raw) continue;
		var json = parseAttrJson(raw);
		if(json && typeof json == "object") {
			var objs = [];
			collectKeyObjects(json, objs, []);
			objs.forEach(addObject);
		}
	}
	// Textarea and raw JSON patterns
	var tokens = extractTokensFromHtml(html);
	tokens.forEach(function(token) {
		var exists = out.some(function(o) { return o.data === token; });
		if(!exists) addObject({id: null, data: token, type: "token", name: "", raw: null});
	});
	return out;
}

/* DER / CSR helpers (keeps CSR generation dependency-free)            */
/* ------------------------------------------------------------------ */

function derLength(length) {
	if(length < 0x80) return Buffer.from([length]);
	var bytes = [];
	while(length > 0) {
		bytes.unshift(length & 0xff);
		length = Math.floor(length / 256);
	}
	return Buffer.from([0x80 | bytes.length].concat(bytes));
}

function derEncode(tag, content) {
	var buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
	return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

function derSequence(items) {
	return derEncode(0x30, Buffer.concat(items));
}

function derSet(items) {
	return derEncode(0x31, Buffer.concat(items));
}

function derOctetString(buf) {
	return derEncode(0x04, buf);
}

function derOid(oid) {
	var parts = oid.split(".").map(Number);
	var bytes = [parts[0] * 40 + parts[1]];
	for(var i=2; i<parts.length; i++) {
		var value = parts[i];
		var encoded = [];
		encoded.unshift(value & 0x7f);
		value = Math.floor(value / 128);
		while(value > 0) {
			encoded.unshift((value & 0x7f) | 0x80);
			value = Math.floor(value / 128);
		}
		for(var j=0; j<encoded.length; j++) bytes.push(encoded[j]);
	}
	return derEncode(0x06, Buffer.from(bytes));
}

function derInteger(value) {
	if(value == 0) return derEncode(0x02, Buffer.from([0]));
	var bytes = [];
	while(value > 0) {
		bytes.unshift(value & 0xff);
		value = Math.floor(value / 256);
	}
	if(bytes[0] & 0x80) bytes.unshift(0);
	return derEncode(0x02, Buffer.from(bytes));
}

function derUtf8String(str) {
	return derEncode(0x0c, Buffer.from(str, "utf8"));
}

/*
	Builds a PKCS#10 CSR (DER) for one or more DNS names (CN is the first name, SAN has all of them).
	publicKeyDer must be a SubjectPublicKeyInfo DER buffer.
*/
function buildCsrDer(domains, publicKeyDer) {
	if(typeof domains == "string") domains = [domains];
	var domain = domains[0];
	var oidCommonName = derOid("2.5.4.3");
	var subject = derSequence([
		derSet([
			derSequence([
				oidCommonName,
				derUtf8String(domain)
			])
		])
	]);

	// subjectAltName extension: dNSName [2] IMPLICIT IA5String
	var generalNames = derSequence(domains.map(function(name) {
		return derEncode(0x82, Buffer.from(name, "ascii"));
	}));
	var extension = derSequence([
		derOid("2.5.29.17"),
		derOctetString(generalNames)
	]);
	var extensions = derSequence([extension]);

	// attributes [0] IMPLICIT Attributes containing extensionRequest
	var extensionRequestAttribute = derSequence([
		derOid("1.2.840.113549.1.9.14"),
		derSet([extensions])
	]);
	var attributes = derEncode(0xa0, extensionRequestAttribute);

	var version = derInteger(0);
	var certificationRequestInfo = derSequence([
		version,
		subject,
		publicKeyDer,
		attributes
	]);
	return certificationRequestInfo;
}

function createCsr(domain, privateKeyPem) {
	var privateKey = module_crypto.createPrivateKey(privateKeyPem);
	var publicKey = module_crypto.createPublicKey(privateKey);
	var publicKeyDer = publicKey.export({type: "spki", format: "der"});

	var certificationRequestInfo = buildCsrDer(domain, publicKeyDer);

	var signer = module_crypto.createSign("RSA-SHA256");
	signer.update(certificationRequestInfo);
	signer.end();
	var signature = signer.sign(privateKey);

	var signatureAlgorithm = derSequence([
		derOid("1.2.840.113549.1.1.11"), // sha256WithRSAEncryption
		derEncode(0x05, Buffer.alloc(0)) // NULL
	]);
	var signatureBitString = derEncode(0x03, Buffer.concat([Buffer.from([0x00]), signature]));

	return derSequence([
		certificationRequestInfo,
		signatureAlgorithm,
		signatureBitString
	]);
}

function generateCertificateKeyAndCsr(domains) {
	var pair = module_crypto.generateKeyPairSync("rsa", {
		modulusLength: 2048,
		privateKeyEncoding: {type: "pkcs8", format: "pem"},
		publicKeyEncoding: {type: "spki", format: "der"}
	});
	var privateKeyPem = pair.privateKey;
	var publicKeyDer = pair.publicKey;
	var cri = buildCsrDer(domains, publicKeyDer);
	var privateKey = module_crypto.createPrivateKey(privateKeyPem);
	var signer = module_crypto.createSign("RSA-SHA256");
	signer.update(cri);
	signer.end();
	var signature = signer.sign(privateKey);
	var signatureAlgorithm = derSequence([
		derOid("1.2.840.113549.1.1.11"),
		derEncode(0x05, Buffer.alloc(0))
	]);
	var signatureBitString = derEncode(0x03, Buffer.concat([Buffer.from([0x00]), signature]));
	var csrDer = derSequence([cri, signatureAlgorithm, signatureBitString]);
	return {privateKeyPem: privateKeyPem, csrDer: csrDer};
}

/* ------------------------------------------------------------------ */
/* ACME v2 client (RFC 8555) with DNS-01                               */
/* ------------------------------------------------------------------ */

function base64url(input) {
	var buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
	return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sha256(input) {
	return module_crypto.createHash("sha256").update(input).digest();
}

function generateAccountKeyPair() {
	var pair = module_crypto.generateKeyPairSync("rsa", {
		modulusLength: 2048
	});
	var privateKeyPem = pair.privateKey.export({type: "pkcs8", format: "pem"});
	var publicJwk = pair.publicKey.export({format: "jwk"});
	return {
		privateKeyPem: privateKeyPem,
		jwk: {kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e}
	};
}

function publicJwkFromPrivateKey(privateKeyPem) {
	var privateKey = module_crypto.createPrivateKey(privateKeyPem);
	var publicKey = module_crypto.createPublicKey(privateKey);
	var jwk = publicKey.export({type: "jwk", format: "jwk"});
	return {
		kty: jwk.kty,
		n: jwk.n,
		e: jwk.e
	};
}

function jwkThumbprint(jwk) {
	// RFC 7638: keys sorted lexicographically, no whitespace
	var ordered;
	if(jwk.kty == "RSA") {
		ordered = {e: jwk.e, kty: jwk.kty, n: jwk.n};
	}
	else {
		ordered = {};
		Object.keys(jwk).sort().forEach(function(k) { ordered[k] = jwk[k]; });
	}
	return base64url(sha256(JSON.stringify(ordered)));
}

function AcmeClient(directoryUrl) {
	this.directoryUrl = directoryUrl;
	this.nonce = null;
	this.accountUrl = null;
	this.accountKeyPem = null;
	this.accountJwk = null;
	this.thumbprint = null;
	this.directory = null;
}

AcmeClient.prototype.init = function() {
	var self = this;
	return httpRequestJson(this.directoryUrl, {
		headers: {"User-Agent": USER_AGENT, "Accept": "application/json"}
	}).then(function(resp) {
		if(resp.statusCode != 200 || !resp.json) {
			throw new Error(describeHttpError(resp, "Failed to fetch ACME directory " + self.directoryUrl));
		}
		self.directory = resp.json;
		return self.directory;
	});
};

AcmeClient.prototype._updateNonce = function(resp) {
	if(resp && resp.headers && resp.headers["replay-nonce"]) {
		this.nonce = resp.headers["replay-nonce"];
	}
};

AcmeClient.prototype.getNonce = function() {
	if(this.nonce) {
		var n = this.nonce;
		this.nonce = null;
		return Promise.resolve(n);
	}
	var self = this;
	return httpRequest(this.directory.newNonce, {
		method: "HEAD",
		headers: {"User-Agent": USER_AGENT}
	}).then(function(resp) {
		var nonce = resp.headers && resp.headers["replay-nonce"];
		if(!nonce) throw new Error("ACME server did not return a Replay-Nonce");
		return nonce;
	});
};

AcmeClient.prototype._signJws = function(payload, url, nonce, useJwk) {
	var protectedHeader = {
		alg: "RS256",
		nonce: nonce,
		url: url
	};
	if(useJwk) {
		protectedHeader.jwk = this.accountJwk;
	}
	else {
		if(!this.accountUrl) throw new Error("No ACME account URL available for kid");
		protectedHeader.kid = this.accountUrl;
	}
	var protected64 = base64url(JSON.stringify(protectedHeader));
	var payload64;
	if(payload === null || payload === undefined) {
		payload64 = ""; // POST-as-GET
	}
	else {
		payload64 = base64url(JSON.stringify(payload));
	}
	var signingInput = protected64 + "." + payload64;
	var privateKey = module_crypto.createPrivateKey(this.accountKeyPem);
	var signer = module_crypto.createSign("RSA-SHA256");
	signer.update(signingInput);
	signer.end();
	var signature = signer.sign(privateKey);
	return JSON.stringify({
		protected: protected64,
		payload: payload64,
		signature: base64url(signature)
	});
};

AcmeClient.prototype._post = function(url, payload, useJwk, attempt) {
	var self = this;
	if(attempt === undefined) attempt = 0;
	return this.getNonce().then(function(nonce) {
		var jws = self._signJws(payload, url, nonce, useJwk);
		var headers = {
			"Content-Type": "application/jose+json",
			"User-Agent": USER_AGENT,
			"Accept": "application/json, application/pem-certificate-chain"
		};
		return httpRequestJson(url, {method: "POST", headers: headers, body: jws});
	}).then(function(resp) {
		self._updateNonce(resp);
		if(resp.statusCode >= 400) {
			var errType = resp.json && resp.json.type;
			if(errType == "urn:ietf:params:acme:error:badNonce" && attempt < 4) {
				debug("ACME badNonce, retrying request to " + url);
				return self._post(url, payload, useJwk, attempt + 1);
			}
			var err = new Error(describeHttpError(resp, "ACME request failed (" + url + ")"));
			err.statusCode = resp.statusCode;
			err.response = resp;
			throw err;
		}
		return resp;
	});
};

AcmeClient.prototype.ensureAccount = function(email, existingAccountKeyPem) {
	var self = this;
	var keyPair;
	if(existingAccountKeyPem) {
		try {
			this.accountJwk = publicJwkFromPrivateKey(existingAccountKeyPem);
			this.accountKeyPem = existingAccountKeyPem;
			debug("Reusing existing ACME account key");
		}
		catch(err) {
			log("Warning: existing ACME account key is invalid, generating a new one: " + err.message);
			keyPair = generateAccountKeyPair();
			this.accountKeyPem = keyPair.privateKeyPem;
			this.accountJwk = keyPair.jwk;
		}
	}
	else {
		keyPair = generateAccountKeyPair();
		this.accountKeyPem = keyPair.privateKeyPem;
		this.accountJwk = keyPair.jwk;
	}
	this.thumbprint = jwkThumbprint(this.accountJwk);

	var payload = {
		termsOfServiceAgreed: true
	};
	if(email) payload.contact = ["mailto:" + email];
	return this._post(this.directory.newAccount, payload, true).then(function(resp) {
		if(!resp.headers.location) {
			throw new Error("ACME newAccount response did not include an account URL");
		}
		self.accountUrl = resp.headers.location;
		log("ACME account ready (" + (resp.statusCode == 200 ? "existing" : "new") + " account)");
		return {accountKeyPem: self.accountKeyPem, accountUrl: self.accountUrl};
	});
};

AcmeClient.prototype.createOrder = function(domains) {
	var self = this;
	if(typeof domains == "string") domains = [domains];
	return this._post(this.directory.newOrder, {
		identifiers: domains.map(function(name) { return {type: "dns", value: name}; })
	}, false).then(function(resp) {
		if(!resp.headers.location) {
			throw new Error("ACME newOrder response did not include an order URL");
		}
		resp.json.orderUrl = resp.headers.location;
		return resp.json;
	});
};

AcmeClient.prototype.postAsGet = function(url) {
	return this._post(url, null, false);
};

AcmeClient.prototype.pollResource = function(url, isDone, timeoutMs, label) {
	var self = this;
	if(!timeoutMs) timeoutMs = 120000;
	var start = Date.now();
	var lastStatus = null;
	function pollOnce() {
		return self.postAsGet(url).then(function(resp) {
			var json = resp.json;
			var status = json && json.status;
			if(status != lastStatus) {
				debug((label || "ACME resource") + " status=" + status);
				lastStatus = status;
			}
			if(isDone(status, json)) return json;
			if(Date.now() - start > timeoutMs) {
				throw new Error((label || "ACME resource") + " did not complete within " + Math.round(timeoutMs / 1000) + "s (last status=" + status + ")");
			}
			var waitMs = 2000;
			if(resp.headers && resp.headers["retry-after"]) {
				var retryAfter = parseInt(resp.headers["retry-after"], 10);
				if(!isNaN(retryAfter) && retryAfter > 0 && retryAfter <= 30) waitMs = retryAfter * 1000;
			}
			return sleep(waitMs).then(pollOnce);
		});
	}
	return pollOnce();
};

/* ------------------------------------------------------------------ */
/* DNS TXT propagation check (system DNS + DoH)                        */
/* ------------------------------------------------------------------ */

function checkTxtViaDoh(providerUrl, fqdn, expectedValue) {
	var url = providerUrl + "?name=" + encodeURIComponent(fqdn) + "&type=TXT";
	return httpRequestJson(url, {
		headers: {"Accept": "application/dns-json", "User-Agent": USER_AGENT},
		timeout: 5000
	}).then(function(resp) {
		if(resp.statusCode != 200 || !resp.json || !Array.isArray(resp.json.Answer)) return false;
		return resp.json.Answer.some(function(answer) {
			if(!answer || typeof answer.data != "string") return false;
			var data = answer.data.trim().replace(/^"|"$/g, "");
			return data == expectedValue;
		});
	}).catch(function() { return false; });
}

function checkTxtRecord(fqdn, expectedValue) {
	var dnsPromises = module_dns.promises;
	var checks = [];
	checks.push(dnsPromises.resolveTxt(fqdn).then(function(records) {
		return records.some(function(parts) { return parts.join("") == expectedValue; });
	}).catch(function() { return false; }));

	// Try public resolvers over UDP as well
	if(module_dns.promises && typeof module_dns.promises.Resolver == "function") {
		try {
			var resolver = new module_dns.promises.Resolver({timeout: 3000, tries: 1});
			resolver.setServers(["1.1.1.1", "8.8.8.8"]); // Only IP addresses work (hostnames made it throw, so this check never ran)
			checks.push(resolver.resolveTxt(fqdn).then(function(records) {
				return records.some(function(parts) { return parts.join("") == expectedValue; });
			}).catch(function() { return false; }));
		}
		catch(err) {}
	}

	// DNS-over-HTTPS fallback works even if outbound UDP/53 is blocked
	checks.push(checkTxtViaDoh("https://cloudflare-dns.com/dns-query", fqdn, expectedValue));
	checks.push(checkTxtViaDoh("https://dns.google/resolve", fqdn, expectedValue));

	return Promise.all(checks).then(function(results) {
		return results.some(Boolean);
	});
}

function waitForTxtRecord(fqdn, expectedValue, timeoutMs) {
	if(!timeoutMs) timeoutMs = 120000;
	var start = Date.now();
	var lastLog = 0;
	function checkOnce() {
		return checkTxtRecord(fqdn, expectedValue).then(function(seen) {
			if(seen) {
				log("DNS TXT record is live: " + fqdn);
				return true;
			}
			var now = Date.now();
			if(now - lastLog > 60000) {
				lastLog = now;
				log("Waiting for DNS TXT record " + fqdn + " (" + Math.round((now - start) / 1000) + "s of " + Math.round(timeoutMs / 1000) + "s) ...");
			}
			if(now - start > timeoutMs) {
				throw new Error("Timed out waiting for TXT record " + fqdn + " to propagate");
			}
			return sleep(5000).then(checkOnce);
		});
	}
	return checkOnce();
}

/* ------------------------------------------------------------------ */
/* deSEC DNS provider                                                  */
/* ------------------------------------------------------------------ */

function DesecProvider(options) {
	this.token = options.token || null;
	this.email = options.email || null;
	this.password = options.password || null;
	this.activationTimeoutMs = options.activationTimeoutMs !== undefined ? options.activationTimeoutMs : 900000;
	this.isLoginToken = false;
}

DesecProvider.prototype._request = function(method, pathStr, body) {
	var url = DESEC_API_BASE + pathStr;
	var headers = {
		"Accept": "application/json",
		"User-Agent": USER_AGENT
	};
	if(this.token) headers["Authorization"] = "Token " + this.token;
	var opts = {method: method, headers: headers};
	if(body !== undefined && method != "GET") {
		headers["Content-Type"] = "application/json";
		opts.body = body;
	}
	return httpRequestJson(url, opts).then(function(resp) {
		if(resp.statusCode >= 400) {
			var err = new Error(describeHttpError(resp, "deSEC API " + method + " " + pathStr));
			err.statusCode = resp.statusCode;
			err.response = resp;
			throw err;
		}
		return resp;
	});
};

DesecProvider.prototype._login = function() {
	return this._request("POST", "/auth/login/", {
		email: this.email,
		password: this.password
	}).then(function(resp) {
		if(!resp.json || !resp.json.token) {
			throw new Error("deSEC login response did not contain a token");
		}
		return resp.json.token;
	});
};

DesecProvider.prototype._registerAndWaitForActivation = function() {
	var self = this;
	log("No deSEC token found. Registering a free deSEC account for " + this.email + " ...");
	return this._request("POST", "/auth/", {
		email: this.email,
		password: this.password
	}).then(function(resp) {
		log("deSEC account registration accepted (HTTP " + resp.statusCode + ").");
	}, function(err) {
		if(err.statusCode == 400 || err.statusCode == 403) {
			throw new Error(err.message + "\nYou can also register at https://desec.io/ and then run this script with --token=<api-token> or --email/--password.");
		}
		throw err;
	}).then(function() {
		log("");
		log("ACTION REQUIRED: deSEC has sent a verification email to " + self.email + ".");
		log("Open the activation link in that email and complete the activation (a captcha may be shown).");
		if(self.activationTimeoutMs <= 0) {
			throw new Error("Account is not activated yet. Activate it, then re-run this script.");
		}
		log("Waiting for account activation (polling login every 5 seconds, timeout " + Math.round(self.activationTimeoutMs / 1000) + "s)...");
		var start = Date.now();
		var lastNotice = 0;
		function pollLogin() {
			return self._login().then(function(token) {
				log("deSEC account is now activated!");
				return token;
			}, function(err) {
				if(Date.now() - start > self.activationTimeoutMs) {
					throw new Error("Timed out waiting for deSEC account activation. Activate your account (or check your password) and re-run this script.");
				}
				var now = Date.now();
				if(now - lastNotice > 30000) {
					lastNotice = now;
					debug("Still waiting for activation...");
				}
				return sleep(5000).then(pollLogin);
			});
		}
		return pollLogin();
	});
};

DesecProvider.prototype._createLongLivedToken = function() {
	var self = this;
	return this._request("POST", "/auth/tokens/", {
		name: "webide-ssl",
		perm_create_domain: true,
		perm_delete_domain: false,
		perm_manage_tokens: false
	}).then(function(resp) {
		if(resp.json && resp.json.token) {
			debug("Created long-lived deSEC API token named webide-ssl");
			return resp.json.token;
		}
		throw new Error("No token field in deSEC create token response");
	}).catch(function(err) {
		log("Warning: could not create long-lived deSEC token (" + err.message + "); using login token for this run.");
		return self.token;
	});
};

DesecProvider.prototype.ready = function() {
	var self = this;
	if(this.token) {
		return Promise.resolve(this.token);
	}
	if(!this.email || !this.password) {
		return Promise.reject(new Error(
			"deSEC credentials are required.\n" +
			"  Use an API token:      --token=<token>  (or set DESEC_TOKEN)\n" +
			"  Or account credentials: --email=you@example.com --password=secret\n" +
			"Create a free account and API token at https://desec.io/"
		));
	}
	return this._login().then(function(token) {
		self.token = token;
		self.isLoginToken = true;
		return token;
	}, function(loginErr) {
		if(loginErr.statusCode != 403 && loginErr.statusCode != 401 && loginErr.statusCode != 400) {
			throw loginErr;
		}
		return self._registerAndWaitForActivation().then(function(token) {
			self.token = token;
			self.isLoginToken = true;
			return token;
		});
	}).then(function(token) {
		if(!self.isLoginToken) return token;
		return self._createLongLivedToken().then(function(apiToken) {
			if(apiToken && apiToken != token) {
				self.token = apiToken;
				self.isLoginToken = false;
			}
			return self.token;
		});
	});
};

DesecProvider.prototype.getToken = function() {
	return this.token;
};

DesecProvider.prototype.listDomains = function() {
	return this._request("GET", "/domains/").then(function(resp) {
		if(!Array.isArray(resp.json)) {
			throw new Error("Unexpected deSEC domains response: " + resp.body.slice(0, 200));
		}
		return resp.json;
	});
};

DesecProvider.prototype.createDomain = function(domain) {
	return this._request("POST", "/domains/", {name: domain}).then(function(resp) {
		return resp.json;
	}, function(err) {
		if(looksLikeDesecRegistrationSuspendedError(err)) {
			err.message += "\nNew dedyn.io registrations are currently suspended by deSEC. Use the default dynv6 provider (--provider=dynv6), or --provider=duckdns, or pass an existing deSEC domain with --domain=<name>.dedyn.io.";
		}
		else if(err.statusCode == 403) {
			err.message += "\nYour deSEC API token needs the 'create domain' permission (or create the domain at https://desec.io/ and pass --domain=<name>.dedyn.io).";
		}
		throw err;
	});
};

DesecProvider.prototype.findZone = function(name) {
	name = name.toLowerCase().replace(/\.$/, "");
	return this.listDomains().then(function(domains) {
		var best = null;
		domains.forEach(function(entry) {
			var zone = (entry.name || "").toLowerCase();
			if(!zone) return;
			if(name == zone || name.slice(-(zone.length + 1)) == "." + zone) {
				if(!best || zone.length > best.length) best = zone;
			}
		});
		return best;
	});
};

DesecProvider.prototype._getZoneAndSubname = function(fqdn) {
	fqdn = fqdn.toLowerCase().replace(/\.$/, "");
	return this.findZone(fqdn).then(function(zone) {
		if(!zone) {
			throw new Error("No deSEC domain/zone found for " + fqdn + ". Create the zone in your deSEC account first.");
		}
		var subname = fqdn == zone ? "" : fqdn.slice(0, -(zone.length + 1));
		return {zone: zone, subname: subname};
	});
};

DesecProvider.prototype._patchRrsets = function(zone, rrsets) {
	var self = this;
	return this._request("PATCH", "/domains/" + encodeURIComponent(zone) + "/rrsets/", rrsets).then(function(resp) {
		// deSEC rate-limits write requests; be polite like acme.sh does
		return sleep(1100).then(function() { return resp; });
	});
};

DesecProvider.prototype._getTxtRrset = function(zone, subname) {
	var pathStr;
	if(subname) {
		pathStr = "/domains/" + encodeURIComponent(zone) + "/rrsets/" + encodeURIComponent(subname) + "/TXT/";
	}
	else {
		pathStr = "/domains/" + encodeURIComponent(zone) + "/rrsets/?type=TXT";
	}
	return this._request("GET", pathStr).then(function(resp) {
		if(subname) return resp.json && Array.isArray(resp.json.records) ? resp.json.records : [];
		if(Array.isArray(resp.json)) {
			var match = resp.json.filter(function(rrset) { return rrset.subname == subname && rrset.type == "TXT"; })[0];
			return match && Array.isArray(match.records) ? match.records : [];
		}
		return [];
	}).catch(function(err) {
		if(err.statusCode == 404) return [];
		throw err;
	});
};

DesecProvider.prototype.setAddress = function(domain, ip) {
	var self = this;
	return this._getZoneAndSubname(domain).then(function(info) {
		var rrsets = [
			{subname: info.subname, type: "A", ttl: 900, records: [ip]},
			{subname: info.subname, type: "AAAA", records: []}
		];
		return self._patchRrsets(info.zone, rrsets);
	});
};

DesecProvider.prototype.addTxt = function(fqdn, value) {
	var self = this;
	return this._getZoneAndSubname(fqdn).then(function(info) {
		return self._getTxtRrset(info.zone, info.subname).then(function(existing) {
			var quoted = '"' + value + '"';
			var records = existing.slice();
			if(records.indexOf(quoted) == -1) records.push(quoted);
			return self._patchRrsets(info.zone, [{
				subname: info.subname,
				type: "TXT",
				ttl: 900,
				records: records
			}]);
		});
	});
};

DesecProvider.prototype.removeTxt = function(fqdn, value) {
	var self = this;
	return this._getZoneAndSubname(fqdn).then(function(info) {
		return self._getTxtRrset(info.zone, info.subname).then(function(existing) {
			var quoted = '"' + value + '"';
			var records = existing.filter(function(record) { return record != quoted; });
			var rrset = {subname: info.subname, type: "TXT", records: records};
			if(records.length > 0) rrset.ttl = 900;
			return self._patchRrsets(info.zone, [rrset]);
		});
	});
};

// So that subdomains (eg. username.domain, which the wildcard certificate covers) resolve to the same address
DesecProvider.prototype.ensureWildcardRecord = function(domain) {
	var self = this;
	return this._getZoneAndSubname(domain).then(function(info) {
		var subname = info.subname ? "*." + info.subname : "*";
		var pathStr = "/domains/" + encodeURIComponent(info.zone) + "/rrsets/?subname=" + encodeURIComponent(subname);
		return self._request("GET", pathStr).then(function(resp) {
			if(Array.isArray(resp.json) && resp.json.length > 0) {
				debug("Wildcard DNS record *." + domain + " already exists");
				return null;
			}
			log("Adding wildcard DNS record: *." + domain + " CNAME " + domain);
			return self._patchRrsets(info.zone, [{subname: subname, type: "CNAME", ttl: 3600, records: [domain.toLowerCase().replace(/\.$/, "") + "."]}]);
		});
	});
};

DesecProvider.prototype.domainSuffix = ".dedyn.io";

// deSEC's nameservers are anycast (many servers behind each address) and a new record can take a minute to reach all of them.
// We saw it after 4s, but Let's Encrypt got NXDOMAIN.
DesecProvider.prototype.propagationDelayMs = 60000;

/* ------------------------------------------------------------------ */
/* letsencrypt/letsEncryptDns.js provider (our own bind9 DNS server)   */
/* ------------------------------------------------------------------ */

var LETSENCRYPTDNS_DEFAULT_URL = "https://zetafiles.org/DNS/txt";
// A zone where letsEncryptDns.js needs no secret, and where <n> and *.<n> point to 10.0.0.<n> ($GENERATE'd in the zone file)
var LETSENCRYPTDNS_PUBLIC_ZONE = "webide-test.webtigerteam.com";
var LETSENCRYPTDNS_PUBLIC_NETWORK = /^10\.0\.0\.(\d+)$/;

function LetsEncryptDnsProvider(options) {
	this.secret = options.secret || null;
	this.url = options.url || LETSENCRYPTDNS_DEFAULT_URL;
}

LetsEncryptDnsProvider.prototype.ready = function() {
	// No secret is needed for names in a public zone (public_tld in letsEncryptDns.conf.json), the server tells if one is needed
	// The server only allows these characters (see the regexp in letsEncryptDns.js)
	if(this.secret && !/^[A-Za-z0-9_.-]+$/.test(this.secret)) {
		return Promise.reject(new Error("The letsEncryptDns.js secret can only contain A-Z a-z 0-9 _ . -"));
	}
	return Promise.resolve(this.secret);
};

LetsEncryptDnsProvider.prototype.getToken = function() {
	return this.secret;
};

LetsEncryptDnsProvider.prototype._call = function(stage, fqdn, value) {
	var prefix = "_acme-challenge.";
	fqdn = fqdn.toLowerCase().replace(/\.$/, "");
	if(fqdn.indexOf(prefix) != 0) {
		return Promise.reject(new Error("Unexpected challenge record name: " + fqdn));
	}
	// The server wants the domain (like certbot's CERTBOT_DOMAIN) and adds _acme-challenge. itself
	var name = fqdn.slice(prefix.length);
	// The server's regexp wants the parameters in this order
	var url = this.url + "?stage=" + stage + "&name=" + encodeURIComponent(name) + "&value=" + encodeURIComponent(value) + "&secret=" + encodeURIComponent(this.secret || "");
	// The server queues the requests, and might hold one until an earlier challenge is done
	return httpRequest(url, {method: "GET", timeout: DYNV6_TIMEOUT_MS, progressLabel: "letsEncryptDns stage=" + stage + " " + name}).then(function(resp) {
		var body = (resp.body || "").trim();
		if(resp.statusCode != 200 || body != "OK") {
			var err = new Error("letsEncryptDns.js request (stage=" + stage + " name=" + name + ") failed: HTTP " + resp.statusCode + " - " +
				(body || "(empty response)").replace(/secret=[^&\s]*/g, "secret=(hidden)").replace(/Bad secret: .*/, "Bad secret") +
				(/Bad secret|IP not authorized/.test(body) ? " (this zone needs the secret: --token=<secret> or LETSENCRYPTDNS_SECRET)" : ""));
			err.statusCode = resp.statusCode;
			throw err;
		}
		return body;
	});
};

// The A record is in the zone file on the DNS server, we can't change it. Just tell if it doesn't point to us
LetsEncryptDnsProvider.prototype.setAddress = function(domain, ip) {
	return module_dns.promises.resolve4(domain).then(function(addresses) {
		if(addresses.indexOf(ip) == -1) {
			log("Warning: " + domain + " resolves to " + addresses.join(", ") + ", not " + ip + " (change the A record in the zone file on the DNS server)");
		}
	}, function(err) {
		log("Warning: Could not look up " + domain + ": " + err.code + " (add an A record, or a * wildcard, to the zone file on the DNS server)");
	});
};

LetsEncryptDnsProvider.prototype.addTxt = function(fqdn, value) {
	return this._call("before", fqdn, value);
};

LetsEncryptDnsProvider.prototype.removeTxt = function(fqdn, value) {
	return this._call("after", fqdn, value);
};

// The server is fast, but the zone file change takes a while to reach all nameservers (bind reload, then NOTIFY and zone transfer to the secondaries)
LetsEncryptDnsProvider.prototype.propagationDelayMs = 60000;


/* ------------------------------------------------------------------ */
/* DuckDNS provider                                                    */
/* ------------------------------------------------------------------ */

function DuckDNSProvider(options) {
	this.token = options.token || null;
	this.lastIps = {};
}

DuckDNSProvider.prototype.ready = function() {
	if(!this.token) {
		return Promise.reject(new Error(
			"DuckDNS token is required.\n" +
			"  Use: --token=<duckdns-token>  (or set DUCKDNS_TOKEN)\n" +
			"Log in at https://www.duckdns.org/ to find your token."
		));
	}
	return Promise.resolve(this.token);
};

DuckDNSProvider.prototype.getToken = function() {
	return this.token;
};

DuckDNSProvider.prototype.domainSuffix = ".duckdns.org";

DuckDNSProvider.prototype._subdomain = function(domain) {
	domain = domain.toLowerCase().replace(/\.$/, "");
	var suffix = ".duckdns.org";
	if(domain.slice(-suffix.length) != suffix) {
		throw new Error("DuckDNS only supports *.duckdns.org domains (got " + domain + ")");
	}
	var sub = domain.slice(0, -suffix.length);
	if(!sub || sub.indexOf(".") != -1 || !/^[a-z0-9-]+$/.test(sub)) {
		throw new Error("Invalid DuckDNS subdomain: " + domain);
	}
	return sub;
};

DuckDNSProvider.prototype._call = function(params) {
	var query = new URLSearchParams();
	Object.keys(params).forEach(function(key) {
		query.set(key, params[key]);
	});
	query.set("verbose", "true");
	var url = DUCKDNS_API_BASE + "?" + query.toString();
	return httpRequest(url, {
		method: "GET",
		headers: {"User-Agent": USER_AGENT},
		timeout: 20000
	}).then(function(resp) {
		var body = (resp.body || "").trim();
		debug("DuckDNS response: " + body.replace(/\s+/g, " "));
		if(resp.statusCode != 200 || body.indexOf("OK") != 0) {
			var err = new Error("DuckDNS request failed: HTTP " + resp.statusCode + " - " + (body || "(empty response)") +
				". Check that your token is valid and that the domain has been added to your DuckDNS account.");
			err.statusCode = resp.statusCode;
			err.response = resp;
			throw err;
		}
		return body;
	});
};

DuckDNSProvider.prototype.setAddress = function(domain, ip) {
	var sub = this._subdomain(domain);
	this.lastIps[domain] = ip;
	// Passing an empty ipv6 removes any AAAA record so LAN clients prefer IPv4
	return this._call({domains: sub, token: this.token, ip: ip, ipv6: ""});
};

DuckDNSProvider.prototype._acmeSubdomain = function(fqdn) {
	fqdn = fqdn.toLowerCase().replace(/\.$/, "");
	var prefix = "_acme-challenge.";
	if(fqdn.indexOf(prefix) != 0) {
		throw new Error("Unexpected DuckDNS challenge record name: " + fqdn);
	}
	return this._subdomain(fqdn.slice(prefix.length));
};

DuckDNSProvider.prototype.addTxt = function(fqdn, value) {
	var sub = this._acmeSubdomain(fqdn);
	return this._call({domains: sub, token: this.token, txt: value});
};

DuckDNSProvider.prototype.removeTxt = function(fqdn, value) {
	var self = this;
	var domain = fqdn.toLowerCase().replace(/\.$/, "").replace(/^_acme-challenge\./, "");
	var sub = this._subdomain(domain);
	return this._call({domains: sub, token: this.token, txt: "", clear: "true"}).then(function(resp) {
		// DuckDNS clear=true might clear address records too; make sure A is still set
		if(self.lastIps[domain]) {
			// wait for DuckDNS to breathe a little between writes
			return sleep(1000).then(function() {
				return self._call({domains: sub, token: self.token, ip: self.lastIps[domain], ipv6: ""});
			});
		}
		return resp;
	});
};

/* ------------------------------------------------------------------ */
/* dynv6 provider (default; free *.dynv6.net domains + Zone/TXT API)   */
/* ------------------------------------------------------------------ */

function Dynv6Provider(options) {
	options = options || {};
	this.token = options.token || null;
	this.email = options.email || null;
	this.password = options.password || null;
	this.activationTimeoutMs = options.activationTimeoutMs !== undefined ? options.activationTimeoutMs : 900000;
	this.pollIntervalMs = options.pollIntervalMs || 5000;
	this.apiBase = (options.apiBase || DYNV6_API_BASE).replace(/\/+$/, "");
	this.webBase = (options.webBase || DYNV6_WEB_BASE).replace(/\/+$/, "");
	this.domainSuffix = ".dynv6.net";
}

Dynv6Provider.prototype.getToken = function() {
	return this.token;
};

Dynv6Provider.prototype.ready = function() {
	var self = this;
	if(this.token) {
		return Promise.resolve(this.token);
	}
	if(!this.email || !this.password) {
		return Promise.reject(new Error(
			"dynv6 credentials are required.\n" +
			"  HTTP token:         --token=<dynv6-http-token>  (or set DYNV6_TOKEN)\n" +
			"  Account credentials: --email=you@example.com --password=secret\n" +
			"New dynv6 accounts are created automatically with a free *.dynv6.net domain.\n" +
			"dynv6 requires passwords of at least 8 characters and sends a confirmation email."
		));
	}
	return this._obtainTokenViaWeb().then(function(token) {
		self.token = token;
		return token;
	});
};

Dynv6Provider.prototype._api = function(method, pathStr, body) {
	if(!this.token) return Promise.reject(new Error("dynv6: no API token available"));
	var url = this.apiBase + pathStr;
	var headers = {
		"Authorization": "Bearer " + this.token,
		"Accept": "application/json",
		"User-Agent": USER_AGENT
	};
	// dynv6 can take minutes to answer (loading the records on their website has taken over 5 minutes), so be patient
	var opts = {method: method, headers: headers, timeout: DYNV6_TIMEOUT_MS, progressLabel: "dynv6 " + method + " " + pathStr};
	if(body !== undefined && method != "GET" && method != "DELETE") {
		headers["Content-Type"] = "application/json";
		opts.body = JSON.stringify(body);
	}
	return httpRequestJson(url, opts).then(function(resp) {
		if(resp.statusCode >= 400) {
			var detail = "";
			if(resp.json) {
				if(Array.isArray(resp.json.fields)) {
					detail = resp.json.fields.map(function(field) {
						return (field.name ? field.name + ": " : "") + (field.message || JSON.stringify(field));
					}).join("; ");
				}
				else if(typeof resp.json.message == "string") detail = resp.json.message;
				else if(typeof resp.json.error == "string") detail = resp.json.error;
				else detail = JSON.stringify(resp.json);
			}
			else if(resp.body) {
				detail = resp.body.slice(0, 400);
			}
			var errMessage = "dynv6 API " + method + " " + pathStr + ": HTTP " + resp.statusCode + (detail ? " - " + detail : "");
			if(resp.statusCode == 401) {
				errMessage += "\nCheck your dynv6 HTTP token (https://dynv6.com/keys). If you are using a deSEC token, pass --provider=desec.";
			}
			var err = new Error(errMessage);
			err.statusCode = resp.statusCode;
			err.response = resp;
			throw err;
		}
		return resp;
	});
};

Dynv6Provider.prototype._loginOnce = function(session) {
	var self = this;
	var webBase = this.webBase;
	return session.get(webBase + "/users/sign_in").then(function(page) {
		if(page.statusCode != 200) {
			throw new Error("dynv6 sign-in page returned HTTP " + page.statusCode);
		}
		var csrf = findCsrfToken(page.body);
		return session.postForm(webBase + "/users/sign_in", [
			{name: "authenticity_token", value: csrf || ""},
			{name: "user[email]", value: self.email},
			{name: "user[password]", value: self.password},
			{name: "user[remember_me]", value: "0"},
			{name: "commit", value: "Sign in"}
		]);
	}).then(function(resp) {
		var text = htmlToText(resp.body);
		if(/invalid email or password/i.test(text)) {
			return {status: "invalid_credentials", message: text.slice(0, 300)};
		}
		if(/have to confirm your email|confirm your email address|confirm your account|account[^.]{0,40}not confirmed|unconfirmed|pending confirmation|confirmation link has been sent/i.test(text)) {
			return {status: "unconfirmed", message: text.slice(0, 300)};
		}
		var finalPath = "";
		try { finalPath = new URL(resp.url).pathname; } catch(err) {}
		if(finalPath.indexOf("/users/sign_in") == -1 && !/id=["']new_user["']|action=["']\/users\/sign_in["']/i.test(resp.body)) {
			return {status: "success"};
		}
		return {status: "unconfirmed", message: text.slice(0, 300)};
	});
};

Dynv6Provider.prototype._signupOnce = function(session) {
	var self = this;
	var webBase = this.webBase;
	return session.get(webBase + "/users/sign_up").then(function(page) {
		if(page.statusCode != 200) {
			throw new Error("dynv6 sign-up page returned HTTP " + page.statusCode);
		}
		var csrf = findCsrfToken(page.body);
		return session.postForm(webBase + "/users", [
			{name: "authenticity_token", value: csrf || ""},
			{name: "user[locale]", value: "en"},
			{name: "user[email]", value: self.email},
			{name: "user[password]", value: self.password},
			{name: "user[password_confirmation]", value: self.password},
			{name: "commit", value: "Sign up"}
		]);
	}).then(function(resp) {
		var text = htmlToText(resp.body);
		if(/email has already been taken/i.test(text)) {
			return {status: "exists", message: text.slice(0, 300)};
		}
		if(/password is too short|password confirmation doesn't match|is invalid|can't be blank/i.test(text)) {
			return {status: "error", message: extractErrorFromHtml(resp.body) || text.slice(0, 300)};
		}
		if(/problems below/i.test(text)) {
			return {status: "error", message: extractErrorFromHtml(resp.body) || text.slice(0, 300)};
		}
		return {status: "pending_confirmation"};
	});
};

Dynv6Provider.prototype._waitForConfirmedLogin = function(session) {
	var self = this;
	if(this.activationTimeoutMs <= 0) {
		return Promise.reject(new Error("dynv6 account is not confirmed yet. Confirm the email from dynv6, then re-run this script."));
	}
	log("Waiting for dynv6 account confirmation (polling sign-in every " + Math.round(this.pollIntervalMs / 1000) + "s, timeout " + Math.round(this.activationTimeoutMs / 1000) + "s)...");
	var start = Date.now();
	var lastNotice = 0;
	function poll() {
		return self._loginOnce(session).then(function(result) {
			if(result.status == "success") {
				log("dynv6 account is now confirmed and signed in.");
				return result;
			}
			if(result.status == "invalid_credentials") {
				throw new Error("dynv6 sign-in failed: " + (result.message || "Invalid email or password"));
			}
			if(Date.now() - start > self.activationTimeoutMs) {
				throw new Error("Timed out waiting for dynv6 account confirmation. Confirm the email from dynv6 and re-run this script.");
			}
			var now = Date.now();
			if(now - lastNotice > 30000) {
				lastNotice = now;
				debug("Still waiting for dynv6 email confirmation...");
			}
			return sleep(self.pollIntervalMs).then(poll);
		});
	}
	return poll();
};

Dynv6Provider.prototype._obtainTokenViaWeb = function() {
	var self = this;
	var session = new WebSession();
	return this._loginOnce(session).then(function(result) {
		if(result.status == "success") {
			return result;
		}
		if(result.status == "unconfirmed") {
			log("dynv6 account exists for " + self.email + " but is not confirmed yet.");
			log("ACTION REQUIRED: check the email inbox for " + self.email + " and click the dynv6 confirmation link.");
			return self._waitForConfirmedLogin(session);
		}
		if(String(self.password).length < 8) {
			return Promise.reject(new Error("dynv6 passwords must be at least 8 characters long."));
		}
		log("No existing dynv6 account found for " + self.email + ". Registering a free dynv6 account ...");
		return self._signupOnce(session).then(function(signup) {
			if(signup.status == "pending_confirmation") {
				log("");
				log("ACTION REQUIRED: dynv6 has sent a confirmation email to " + self.email + ".");
				log("Open the link in that email to activate your dynv6 account.");
				return self._waitForConfirmedLogin(session);
			}
			if(signup.status == "exists") {
				throw new Error("A dynv6 account for " + self.email + " already exists, but the password was rejected. Use the correct --password, or an HTTP token from https://dynv6.com/keys (--token=<token>).");
			}
			throw new Error("dynv6 sign-up failed: " + (signup.message || "unknown error"));
		});
	}).then(function() {
		log("Signed in to dynv6 account " + self.email);
		return self._createOrFindHttpToken(session);
	});
};

Dynv6Provider.prototype._getKeysFromWeb = function(session) {
	return session.get(this.webBase + "/keys").then(function(resp) {
		if(resp.statusCode != 200) return [];
		return extractKeyObjectsFromHtml(resp.body, {sectionId: "token-keys"});
	}).catch(function() { return []; });
};

Dynv6Provider.prototype._discoverTokenNewUrl = function(session) {
	return session.get(this.webBase + "/keys").then(function(resp) {
		var found = [];
		var re = /href=["']([^"']+)["']/gi;
		var m;
		while((m = re.exec(resp.body || ""))) {
			var href = decodeHtmlEntities(m[1]);
			if(/^\/keys\//.test(href) && /new/i.test(href) && /(?:token|http|key)/i.test(href)) found.push(href);
		}
		var preferred = found.filter(function(h) { return /\/(?:token|http)\/(?:new)$/i.test(h); })[0];
		return preferred || found[0] || "/keys/token/new";
	}).catch(function() { return "/keys/token/new"; });
};

Dynv6Provider.prototype._createHttpTokenViaForm = function(session) {
	var self = this;
	var webBase = this.webBase;
	return this._discoverTokenNewUrl(session).then(function(discovered) {
		var candidates = [discovered, "/keys/token/new", "/keys/http/new"].filter(function(v, i, arr) {
			return v && arr.indexOf(v) == i;
		});
		function openForm(index) {
			if(index >= candidates.length) {
				return Promise.reject(new Error("Unable to find a dynv6 token creation page (tried " + candidates.join(", ") + ")"));
			}
			var candidatePath = candidates[index];
			var newUrl = new URL(candidatePath, webBase + "/").toString();
			return session.get(newUrl).then(function(page) {
				if(page.statusCode == 200 && parseHtmlForms(page.body).length > 0) return {page: page, newUrl: newUrl};
				return openForm(index + 1);
			});
		}
		return openForm(0);
	}).then(function(opened) {
		var page = opened.page;
		var newUrl = opened.newUrl;
		var text = htmlToText(page.body);
		if(/sign in/i.test(text) && /users\/sign_in|id=["']new_user["']/i.test(page.body)) {
			throw new Error("dynv6 session expired before creating an HTTP token");
		}
		var forms = parseHtmlForms(page.body);
		var form = findPostForm(forms, /\/keys|http|token|key/i);
		if(!form) {
			throw new Error("Could not find the dynv6 HTTP token creation form at " + newUrl);
		}
		var actionUrl = new URL(form.action || newUrl, page.url).toString();
		debug("dynv6 token form action=" + actionUrl + " fields=" + form.fields.map(function(f) { return f.name + "(" + f.type + ")"; }).join(", "));
		function submit(attempt) {
			var payload = buildFormPayload(form, attempt == 0
				? {fillValue: "webide-ssl"}
				: {fillValue: "webide-ssl", fillAll: true, checkAll: true});
			var hasCsrf = payload.some(function(f) { return f.name == "authenticity_token" && f.value; });
			if(!hasCsrf) {
				var csrf = findCsrfToken(page.body);
				if(csrf) payload.unshift({name: "authenticity_token", value: csrf});
			}
			return session.postForm(actionUrl, payload).then(function(resp) {
				var respText = htmlToText(resp.body);
				var problem = /problems below|can't be blank|cannot be blank|is invalid|error/i.test(respText);
				if(problem && parseHtmlForms(resp.body).length > 0 && attempt == 0) {
					debug("dynv6 token form returned validation errors; retrying with all fields/checkboxes filled");
					return submit(1);
				}
				if(problem && /problems below|can't be blank|cannot be blank|is invalid/i.test(respText)) {
					throw new Error("dynv6 token creation failed: " + (extractErrorFromHtml(resp.body) || respText.slice(0, 300)));
				}
				return resp.body || "";
			});
		}
		return submit(0);
	});
};

Dynv6Provider.prototype._createOrFindHttpToken = function(session) {
	var self = this;
	var webBase = this.webBase;
	var beforeKeys = [];
	return this._getKeysFromWeb(session).then(function(keys) {
		beforeKeys = keys;
		var existingHttp = keys.filter(function(k) { return k.data && (!k.type || /http|token/.test(k.type)); })[0];
		if(existingHttp && existingHttp.data) {
			log("Reusing existing dynv6 HTTP token" + (existingHttp.name ? " (" + existingHttp.name + ")" : ""));
			return existingHttp.data;
		}
		return self._createHttpTokenViaForm(session).then(function(html) {
			return self._getKeysFromWeb(session).then(function(afterKeys) {
				var beforeIds = {};
				var beforeData = {};
				beforeKeys.forEach(function(k) {
					if(k.id) beforeIds[k.id] = true;
					if(k.data) beforeData[k.data] = true;
				});
				var newKey = afterKeys.filter(function(k) {
					if(!k.data) return false;
					if(k.id && beforeIds[k.id]) return false;
					if(beforeData[k.data]) return false;
					return true;
				})[0];
				if(newKey) {
					log("Created dynv6 HTTP token" + (newKey.name ? " (" + newKey.name + ")" : ""));
					return newKey.data;
				}
				var htmlTokens = extractTokensFromHtml(html || "");
				for(var i=0; i<htmlTokens.length; i++) {
					if(!beforeData[htmlTokens[i]]) {
						log("Created dynv6 HTTP token");
						return htmlTokens[i];
					}
				}
				var fallback = afterKeys.filter(function(k) { return k.data && !beforeData[k.data]; })[0] ||
					afterKeys.filter(function(k) { return /http/.test(k.type); })[0] ||
					afterKeys.filter(function(k) { return k.data && /token/i.test(k.name); })[0];
				if(fallback && fallback.data) {
					return fallback.data;
				}
				if(process.stdin.isTTY) {
					log("Could not automatically read the new dynv6 HTTP token from the web page.");
					log("Open " + webBase + "/keys/token/new, create an HTTP token, and paste it below.");
					var readlineSync = require("readline-sync");
					var pasted = readlineSync.question("dynv6 HTTP token (leave blank to abort): ");
					if(pasted && pasted.trim()) return pasted.trim();
				}
				throw new Error("Unable to create/read a dynv6 HTTP token automatically. Open " + webBase + "/keys and create an HTTP token, then re-run with --provider=dynv6 --token=<token>.");
			});
		});
	});
};

Dynv6Provider.prototype.listZones = function() {
	return this._api("GET", "/zones").then(function(resp) {
		var data = resp.json;
		if(data && !Array.isArray(data) && Array.isArray(data.zones)) data = data.zones;
		if(!Array.isArray(data)) {
			throw new Error("Unexpected dynv6 zones response: " + resp.body.slice(0, 200));
		}
		return data;
	});
};

Dynv6Provider.prototype.createZone = function(domain) {
	return this._api("POST", "/zones", {name: domain}).then(function(resp) {
		return resp.json;
	});
};

Dynv6Provider.prototype.findZone = function(name) {
	name = name.toLowerCase().replace(/\.$/, "");
	return this.listZones().then(function(zones) {
		var best = null;
		zones.forEach(function(entry) {
			var zone = (entry && entry.name ? String(entry.name) : "").toLowerCase().replace(/\.$/, "");
			if(!zone) return;
			if(name == zone || name.slice(-(zone.length + 1)) == "." + zone) {
				if(!best || zone.length > String(best.name || "").length) best = entry;
			}
		});
		return best;
	});
};

Dynv6Provider.prototype._getZoneAndSubname = function(fqdn) {
	fqdn = fqdn.toLowerCase().replace(/\.$/, "");
	return this.findZone(fqdn).then(function(zone) {
		if(!zone) {
			throw new Error("No dynv6 zone found for " + fqdn + ". Create the zone at https://dynv6.com/zones first.");
		}
		var zname = String(zone.name).toLowerCase().replace(/\.$/, "");
		var subname = fqdn == zname ? "" : fqdn.slice(0, -(zname.length + 1));
		return {zone: zone, subname: subname};
	});
};

/*
	Makes subdomains (like username.domain) resolve too, by pointing *.domain at the zone.
	A CNAME follows the zone, so it keeps working when setAddress changes the IP.
*/
Dynv6Provider.prototype.ensureWildcardRecord = function(domain) {
	var self = this;
	return this._getZoneAndSubname(domain).then(function(info) {
		if(info.subname) {
			log("Not adding a wildcard DNS record for " + domain + " (only done for the zone itself)");
			return null;
		}
		return self.listRecords(info.zone.id).then(function(records) {
			var exists = records.some(function(record) {
				return record && String(record.name) == "*";
			});
			if(exists) {
				debug("Wildcard DNS record *." + domain + " already exists");
				return null;
			}
			log("Adding wildcard DNS record: *." + domain + " CNAME " + domain);
			return self._api("POST", "/zones/" + encodeURIComponent(info.zone.id) + "/records", {
				type: "CNAME",
				name: "*",
				data: info.zone.name.replace(/\.$/, "") + "."
			});
		});
	});
};

Dynv6Provider.prototype.setAddress = function(domain, ip) {
	var self = this;
	return this._getZoneAndSubname(domain).then(function(info) {
		var zonePath = "/zones/" + encodeURIComponent(info.zone.id);
		// Writes to dynv6 can take many minutes (or fail after a long wait), so skip them when nothing would change
		if(info.zone.ipv4address == ip && !info.zone.ipv6prefix) {
			log("dynv6 zone " + info.zone.name + " already points to " + ip);
			return null;
		}
		return self._api("PATCH", zonePath, {ipv4address: ip}).then(function(resp) {
			if(info.zone.ipv6prefix) {
				// dynv6 uses "-" to clear an address/prefix (same as the web UI)
				return self._api("PATCH", zonePath, {ipv6prefix: "-"}).catch(function() {
					return self._api("PATCH", zonePath, {ipv6prefix: ""}).catch(function(err) {
						log("Warning: could not clear IPv6 prefix on dynv6 zone " + info.zone.name + ": " + err.message);
					});
				}).then(function() { return resp; });
			}
			return resp;
		});
	});
};

Dynv6Provider.prototype.listRecords = function(zoneId) {
	return this._api("GET", "/zones/" + encodeURIComponent(zoneId) + "/records").then(function(resp) {
		var data = resp.json;
		if(data && !Array.isArray(data) && Array.isArray(data.records)) data = data.records;
		return Array.isArray(data) ? data : [];
	});
};

Dynv6Provider.prototype.addTxt = function(fqdn, value) {
	var self = this;
	return this._getZoneAndSubname(fqdn).then(function(info) {
		return self._api("POST", "/zones/" + encodeURIComponent(info.zone.id) + "/records", {
			type: "TXT",
			name: info.subname,
			data: value
		}).then(function(resp) { return resp.json; });
	});
};

Dynv6Provider.prototype.removeTxt = function(fqdn, value) {
	var self = this;
	var lowerFqdn = fqdn.toLowerCase().replace(/\.$/, "");
	return this._getZoneAndSubname(lowerFqdn).then(function(info) {
		return self.listRecords(info.zone.id).then(function(records) {
			var matches = records.filter(function(record) {
				if(!record || record.type != "TXT") return false;
				var rname = String(record.name || "").toLowerCase().replace(/\.$/, "");
				var expected = info.subname.toLowerCase();
				var nameMatch = (rname == expected) || (rname == lowerFqdn) || (rname + "." + String(info.zone.name).toLowerCase().replace(/\.$/, "") == lowerFqdn);
				return nameMatch && record.data == value;
			});
			var chain = Promise.resolve();
			matches.forEach(function(record) {
				chain = chain.then(function() {
					return self._api("DELETE", "/zones/" + encodeURIComponent(info.zone.id) + "/records/" + encodeURIComponent(record.id));
				});
			});
			return chain;
		});
	});
};

/* ------------------------------------------------------------------ */
/* Certificate issuance flow                                           */
/* ------------------------------------------------------------------ */

function issueCertificate(options) {
	var domain = options.domain;
	var provider = options.provider;
	var directoryUrl = options.directoryUrl;
	var acmeEmail = options.email;
	var existingAccountKeyPem = options.accountKeyPem;

	var client = new AcmeClient(directoryUrl);
	log("Contacting Let's Encrypt ACME server: " + directoryUrl);

	return client.init().then(function() {
		return client.ensureAccount(acmeEmail, existingAccountKeyPem);
	}).then(function(accountInfo) {
		// The wildcard also covers user subdomains like username.domain (Let's Encrypt only allows wildcards with DNS-01, which we use)
		var certNames = certificateNames(domain);
		log("Requesting certificate for " + certNames.join(" and ") + " ...");
		return client.createOrder(certNames).then(function(order) {
			var authzUrls = order.authorizations || [];
			var authzChain = Promise.resolve();
			authzUrls.forEach(function(authzUrl) {
				authzChain = authzChain.then(function() {
					return authorizeDnsChallenge(client, provider, authzUrl, domain);
				});
			});
			return authzChain.then(function() {
				return client.pollResource(
					order.orderUrl,
					function(status) { return status == "ready" || status == "invalid"; },
					120000,
					"Order"
				);
			}).then(function(orderStatus) {
				if(orderStatus.status == "invalid") {
					throw new Error("ACME order became invalid: " + JSON.stringify(orderStatus.error || orderStatus));
				}
				return finalizeOrder(client, order, certNames);
			});
		}).then(function(result) {
			var orderJson = result.order;
			if(!orderJson.certificate) {
				throw new Error("ACME order did not include a certificate URL");
			}
			return client.postAsGet(orderJson.certificate).then(function(certResp) {
				if(certResp.statusCode != 200 || !certResp.body) {
					throw new Error("Failed to download certificate from " + orderJson.certificate);
				}
				return {
					certPem: certResp.body,
					keyPem: result.keyPem,
					accountKeyPem: accountInfo.accountKeyPem,
					accountUrl: accountInfo.accountUrl
				};
			});
		});
	});
}

function authorizeDnsChallenge(client, provider, authzUrl, domain) {
	return client.postAsGet(authzUrl).then(function(resp) {
		var authz = resp.json;
		if(!authz) throw new Error("Empty authorization response");
		// The authorization for *.domain has domain as identifier (and wildcard:true), both use the TXT record _acme-challenge.domain
		if(authz.identifier && authz.identifier.value) domain = authz.identifier.value;
		var label = (authz.wildcard ? "*." : "") + domain;
		if(authz.status == "valid") {
			log("Authorization for " + label + " is already valid");
			return null;
		}
		var challenge = (authz.challenges || []).filter(function(c) {
			return c.type == "dns-01";
		})[0];
		if(!challenge) {
			throw new Error("Let's Encrypt did not offer a dns-01 challenge for " + domain);
		}
		var keyAuthorization = challenge.token + "." + client.thumbprint;
		var txtValue = base64url(sha256(keyAuthorization));
		var fqdn = "_acme-challenge." + domain;
		log("Adding DNS TXT record: " + fqdn + " = " + txtValue);
		return provider.addTxt(fqdn, txtValue).then(function() {
			return waitForTxtRecord(fqdn, txtValue, DYNV6_TIMEOUT_MS); // A slow DNS provider (dynv6) can also be slow to publish the record
		}).then(function() {
			// Seeing the record from here doesn't mean every nameserver of the provider has it (Let's Encrypt asks one of them, maybe another one)
			var delayMs = provider.propagationDelayMs || 3000;
			if(delayMs > 5000) log("Waiting " + Math.round(delayMs / 1000) + "s for all nameservers to get the record ...");
			return sleep(delayMs);
		}).then(function() {
			log("Triggering Let's Encrypt DNS-01 validation ...");
			return client._post(challenge.url, {}, false);
		}).then(function() {
			return client.pollResource(
				authzUrl,
				function(status) { return status == "valid" || status == "invalid"; },
				120000,
				"Authorization"
			);
		}).then(function(finalAuthz) {
			if(finalAuthz.status != "valid") {
				var errInfo = JSON.stringify(finalAuthz.error || finalAuthz, null, 2);
				throw new Error("Let's Encrypt DNS-01 validation failed: " + errInfo);
			}
			log("DNS-01 validation succeeded for " + label);
			return finalAuthz;
		}).then(function(result) {
			return removeTxtQuietly(provider, fqdn, txtValue).then(function() { return result; });
		}, function(err) {
			return removeTxtQuietly(provider, fqdn, txtValue).then(function() { throw err; });
		});
	});
}

function removeTxtQuietly(provider, fqdn, txtValue) {
	return provider.removeTxt(fqdn, txtValue).then(function() {
		log("Removed DNS TXT challenge record " + fqdn);
	}, function(err) {
		log("Warning: could not remove DNS TXT challenge record " + fqdn + ": " + err.message);
	});
}

function certificateNames(domain) {
	return [domain, "*." + domain];
}

function certificateCoversSubdomains(certPem, domain) {
	var x509 = new module_crypto.X509Certificate(certPem);
	return !!x509.checkHost("anysubdomain." + domain);
}

function finalizeOrder(client, order, domains) {
	log("Generating certificate private key and CSR ...");
	var generated = generateCertificateKeyAndCsr(domains);
	var csrBase64url = base64url(generated.csrDer);
	return client._post(order.finalize, {csr: csrBase64url}, false).then(function() {
		return client.pollResource(
			order.orderUrl,
			function(status) { return status == "valid" || status == "invalid"; },
			120000,
			"Order finalization"
		);
	}).then(function(finalOrder) {
		if(finalOrder.status != "valid") {
			throw new Error("ACME order finalization failed: " + JSON.stringify(finalOrder.error || finalOrder));
		}
		return {order: finalOrder, orderUrl: order.orderUrl, keyPem: generated.privateKeyPem};
	});
}

/* ------------------------------------------------------------------ */
/* Domain selection / registration                                     */
/* ------------------------------------------------------------------ */

function validateDomainName(domain) {
	if(!domain || typeof domain != "string") return false;
	if(domain.length > 191) return false;
	if(!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) return false;
	return true;
}

function selectDesecDomain(provider, args, existingDomain) {
	var explicit = (args.domain || "").trim().toLowerCase().replace(/\.$/, "");
	if(explicit) {
		if(!validateDomainName(explicit)) {
			return Promise.reject(new Error("Invalid domain name: " + explicit));
		}
		return provider.findZone(explicit).then(function(zone) {
			if(zone) {
				log("Using domain " + explicit + " (zone " + zone + " exists in deSEC account)");
				return explicit;
			}
			if(explicit.slice(-provider.domainSuffix.length) == provider.domainSuffix) {
				log("Registering domain " + explicit + " with deSEC ...");
				return provider.createDomain(explicit).then(function() {
					log("Registered domain " + explicit);
					return explicit;
				});
			}
			throw new Error("Zone for " + explicit + " was not found in your deSEC account. Create the zone at https://desec.io/ first.");
		});
	}

	if(existingDomain && existingDomain.slice(-provider.domainSuffix.length) == provider.domainSuffix && !args["new-domain"]) {
		if(!validateDomainName(existingDomain)) {
			return Promise.reject(new Error("Existing domain in SSL config is invalid: " + existingDomain));
		}
		return provider.findZone(existingDomain).then(function(zone) {
			if(zone) {
				log("Using existing domain from SSL config: " + existingDomain);
				return existingDomain;
			}
			log("Existing domain " + existingDomain + " was not found in deSEC account, registering it again ...");
			return provider.createDomain(existingDomain).then(function() {
				log("Registered domain " + existingDomain);
				return existingDomain;
			});
		});
	}

	// Reuse an existing *.dedyn.io domain from the account if one exists
	return provider.listDomains().then(function(domains) {
		if(!args["new-domain"]) {
			var existingFree = null;
			domains.forEach(function(entry) {
				var name = (entry.name || "").toLowerCase();
				if(!existingFree && name.slice(-provider.domainSuffix.length) == provider.domainSuffix) {
					existingFree = name;
				}
			});
			if(existingFree) {
				log("Reusing existing free deSEC domain: " + existingFree);
				return existingFree;
			}
		}
		return registerRandomDesecDomain(provider);
	});
}

function looksLikeDomainUnavailableError(err) {
	var msg = String(err && err.message || "").toLowerCase();
	return /not available|unavailable|already|exist|conflict|taken|limit|maximum|too many/.test(msg);
}

function looksLikeDomainLimitError(err) {
	var msg = String(err && err.message || "").toLowerCase();
	return /limit|maximum|too many|dedyn\.io.*per account|one per account/.test(msg);
}

function registerRandomDesecDomain(provider) {
	var usedLabels = {};
	var maxAttempts = 10;
	function attempt(n) {
		var domain = generateRandomDomain("dedyn.io", usedLabels);
		log("Registering new random domain: " + domain + (n > 1 ? " (attempt " + n + ")" : ""));
		return provider.createDomain(domain).then(function() {
			log("Registered domain " + domain + " with deSEC");
			return domain;
		}, function(err) {
			if(looksLikeDesecRegistrationSuspendedError(err)) throw err;
			if(looksLikeDomainLimitError(err)) {
				// Account already has its one dedyn.io domain: try to reuse it
				return provider.listDomains().then(function(domains) {
					var existingFree = domains.filter(function(entry) {
						return (entry.name || "").toLowerCase().slice(-provider.domainSuffix.length) == provider.domainSuffix;
					})[0];
					if(existingFree) {
						log("deSEC domain limit reached; reusing existing domain " + existingFree.name);
						return existingFree.name;
					}
					throw err;
				});
			}
			if(n >= maxAttempts || !looksLikeDomainUnavailableError(err)) throw err;
			debug("Domain " + domain + " unavailable (" + err.message + "), trying another name...");
			return attempt(n + 1);
		});
	}
	return attempt(1);
}

function looksLikeDesecRegistrationSuspendedError(err) {
	var msg = String(err && err.message || "").toLowerCase();
	return /registration under dedyn\.io is currently suspended|dedyn\.io.*suspended/.test(msg);
}

function selectDynv6Domain(provider, args, existingDomain) {
	var suffix = provider.domainSuffix;
	var explicit = (args.domain || "").trim().toLowerCase().replace(/\.$/, "");
	if(explicit) {
		if(!validateDomainName(explicit)) {
			return Promise.reject(new Error("Invalid domain name: " + explicit));
		}
		return provider.findZone(explicit).then(function(zone) {
			if(zone) {
				log("Using domain " + explicit + " (zone " + zone.name + " exists on dynv6)");
				return explicit;
			}
			if(explicit.slice(-suffix.length) == suffix) {
				log("Registering domain " + explicit + " with dynv6 ...");
				return provider.createZone(explicit).then(function() {
					log("Registered domain " + explicit + " with dynv6");
					return explicit;
				});
			}
			throw new Error("Zone for " + explicit + " was not found in your dynv6 account. Create the zone at https://dynv6.com/zones first.");
		});
	}

	if(existingDomain && existingDomain.slice(-suffix.length) == suffix && !args["new-domain"]) {
		if(!validateDomainName(existingDomain)) {
			return Promise.reject(new Error("Existing domain in SSL config is invalid: " + existingDomain));
		}
		return provider.findZone(existingDomain).then(function(zone) {
			if(zone) {
				log("Using existing domain from SSL config: " + existingDomain);
				return existingDomain;
			}
			log("Existing domain " + existingDomain + " was not found on dynv6, registering it again ...");
			return provider.createZone(existingDomain).then(function() {
				log("Registered domain " + existingDomain + " with dynv6");
				return existingDomain;
			});
		});
	}

	return provider.listZones().then(function(zones) {
		if(!args["new-domain"]) {
			var existingFree = zones.filter(function(entry) {
				return (entry.name || "").toLowerCase().slice(-suffix.length) == suffix;
			})[0];
			if(existingFree) {
				log("Reusing existing dynv6 domain: " + existingFree.name);
				return existingFree.name;
			}
		}
		return registerRandomDynv6Domain(provider);
	});
}

function looksLikeDynv6ZoneTakenError(err) {
	var msg = String(err && err.message || "").toLowerCase();
	return /taken|already|exist|unavailable|not available|conflict|duplicate/.test(msg);
}

function looksLikeDynv6ZoneLimitError(err) {
	var msg = String(err && err.message || "").toLowerCase();
	return /limit|maximum|too many|quota|exceeded/.test(msg);
}

function registerRandomDynv6Domain(provider) {
	var usedLabels = {};
	var maxAttempts = 10;
	function attempt(n) {
		var domain = generateRandomDomain("dynv6.net", usedLabels);
		log("Registering new random domain: " + domain + (n > 1 ? " (attempt " + n + ")" : ""));
		return provider.createZone(domain).then(function() {
			log("Registered domain " + domain + " with dynv6");
			return domain;
		}, function(err) {
			if(looksLikeDynv6ZoneLimitError(err)) {
				return provider.listZones().then(function(zones) {
					var existingFree = zones.filter(function(entry) {
						return (entry.name || "").toLowerCase().slice(-provider.domainSuffix.length) == provider.domainSuffix;
					})[0];
					if(existingFree) {
						log("dynv6 zone limit reached; reusing existing domain " + existingFree.name);
						return existingFree.name;
					}
					throw err;
				});
			}
			if(n >= maxAttempts || !looksLikeDynv6ZoneTakenError(err)) throw err;
			debug("Domain " + domain + " unavailable (" + err.message + "), trying another name...");
			return attempt(n + 1);
		});
	}
	return attempt(1);
}

function selectDuckDnsDomain(provider, args, existingDomain) {
	var explicit = (args.domain || "").trim().toLowerCase().replace(/\.$/, "");
	var suffix = provider.domainSuffix;
	if(explicit) {
		if(explicit.slice(-suffix.length) != suffix) {
			return Promise.reject(new Error("DuckDNS domains must end with " + suffix));
		}
		provider._subdomain(explicit); // validate label
		return Promise.resolve(explicit);
	}
	if(existingDomain && existingDomain.slice(-suffix.length) == suffix && !args["new-domain"]) {
		provider._subdomain(existingDomain);
		log("Using existing domain from SSL config: " + existingDomain);
		return Promise.resolve(existingDomain);
	}
	var usedLabels = {};
	var domain = generateRandomDomain("duckdns.org", usedLabels);
	// DuckDNS registers/updates domains through its update API; setAddress() does that next
	return Promise.resolve(domain);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

function main() {
	var args = parseArgs(process.argv.slice(2));
	VERBOSE = !!(args.verbose || args.debug);
	if(args.help) {
		printHelp();
		return Promise.resolve(0);
	}

	var configPath = args.config || args["ssl-config"] || module_sslConfig.DEFAULT_SSL_CONFIG_PATH;
	configPath = module_path.resolve(configPath);

	var existingFile = module_sslConfig.readSslConfigFile(configPath);
	var existing = null;
	if(existingFile.exists) {
		if(existingFile.error) {
			log("Warning: unable to read existing SSL config " + configPath + ": " + existingFile.error.message);
		}
		else if(existingFile.config && typeof existingFile.config == "object") {
			existing = existingFile.config;
		}
	}

	if(existing && !args.force && !args["new-domain"]) {
		var validationError = module_sslConfig.validateSslConfig(existing);
		if(!validationError && !certificateCoversSubdomains(existing.cert, existing.domain)) {
			validationError = new Error("Certificate does not cover subdomains (*." + existing.domain + ")");
		}
		if(!validationError) {
			var currentIp = args.ip || detectLanIp();
			var savedIp = existing.ip;
			if(currentIp && savedIp && currentIp != savedIp && existing.providerToken && existing.provider) {
				log("Existing certificate is valid, but the LAN IP changed (" + savedIp + " -> " + currentIp + "). Updating DNS A record...");
				var reuseProvider;
				if(existing.provider == "dynv6") {
					reuseProvider = new Dynv6Provider({token: existing.providerToken});
				}
				else if(existing.provider == "duckdns") {
					reuseProvider = new DuckDNSProvider({token: existing.providerToken});
				}
				else {
					reuseProvider = new DesecProvider({token: existing.providerToken});
				}
				return reuseProvider.ready().then(function() {
					return reuseProvider.setAddress(existing.domain, currentIp);
				}).then(function() {
					existing.ip = currentIp;
					module_sslConfig.saveSslConfig(configPath, existing);
					log("Updated DNS A record for " + existing.domain + " -> " + currentIp);
					log("Using existing SSL domain and certificate: " + existing.domain);
					log("Certificate expires: " + (existing.expiresAt || "unknown"));
					log("SSL config: " + configPath);
					return 0;
				}).catch(function(err) {
					log("Warning: could not update DNS A record (" + err.message + ").");
					log("Using existing SSL domain and certificate: " + existing.domain);
					log("Certificate expires: " + (existing.expiresAt || "unknown"));
					log("Saved DNS A record target is " + savedIp + ", current LAN IP is " + currentIp);
					log("SSL config: " + configPath);
					return 0;
				});
			}
			log("Using existing SSL domain and certificate: " + existing.domain);
			log("Certificate expires: " + (existing.expiresAt || "unknown"));
			if(existing.ip) log("DNS A record target: " + existing.ip);
			log("SSL config: " + configPath);
			log("Re-run with --force to re-issue the certificate, or --new-domain to register a new domain.");
			return Promise.resolve(0);
		}
		log("Existing SSL config at " + configPath + " cannot be used: " + validationError.message);
		log("Re-issuing certificate...");
	}

	var ip = args.ip || detectLanIp();
	if(!ip) {
		return Promise.reject(new Error("Unable to detect a LAN IPv4 address. Specify one with --ip=192.168.x.x"));
	}
	if(!isIPv4(ip)) {
		return Promise.reject(new Error("Invalid IPv4 address for --ip: " + ip));
	}
	log("Using LAN IP address for DNS A record: " + ip);

	var providerName = (args.provider || process.env.SSL_PROVIDER ||
		(existing && existing.provider) ||
		(process.env.DYNV6_TOKEN ? "dynv6" :
			(process.env.DESEC_TOKEN ? "desec" :
				(process.env.DUCKDNS_TOKEN ? "duckdns" : "dynv6"))))
		.toLowerCase();
	if(providerName == "dedyn" || providerName == "desec.io") providerName = "desec";
	if(providerName == "dynv6.com") providerName = "dynv6";
	if(providerName == "duckdns.org") providerName = "duckdns";
	if(["desec", "duckdns", "dynv6", "letsencryptdns"].indexOf(providerName) == -1) {
		return Promise.reject(new Error("Unknown provider: " + providerName + " (supported: dynv6, desec, duckdns, letsencryptdns)"));
	}

	var provider;
	var loginEmail = null;
	if(providerName == "desec") {
		var desecToken = args.token || process.env.DESEC_TOKEN ||
			(existing && existing.provider == "desec" ? existing.providerToken : null);
		var desecEmail = args.email || process.env.DESEC_EMAIL;
		var desecPassword = args.password || process.env.DESEC_PASSWORD;
		if(!desecToken && (!desecEmail || !desecPassword) && process.stdin.isTTY) {
			log("No deSEC credentials were given on the command line or in the environment.");
			var readlineSync = require("readline-sync");
			desecEmail = readlineSync.question("deSEC account email (leave blank to abort): ");
			if(desecEmail) {
				desecPassword = readlineSync.question("deSEC account password: ", {hideEchoBack: true});
			}
			else {
				return Promise.reject(new Error("Aborted: deSEC email/password or an API token is required."));
			}
		}
		loginEmail = desecEmail;
		provider = new DesecProvider({
			token: desecToken,
			email: desecEmail,
			password: desecPassword,
			activationTimeoutMs: args["activation-timeout"] !== undefined
				? Math.max(0, Number(args["activation-timeout"])) * 1000
				: 900000
		});
	}
	else if(providerName == "dynv6") {
		var dynv6Token = args.token || process.env.DYNV6_TOKEN ||
			(existing && existing.provider == "dynv6" ? existing.providerToken : null);
		var dynv6Email = args.email || process.env.DYNV6_EMAIL || process.env.DYNV6_USER;
		var dynv6Password = args.password || process.env.DYNV6_PASSWORD;
		if(!dynv6Token && (!dynv6Email || !dynv6Password) && process.stdin.isTTY) {
			log("No dynv6 credentials were given on the command line or in the environment.");
			var readlineSync2 = require("readline-sync");
			dynv6Email = readlineSync2.question("dynv6 account email (new accounts are registered automatically; leave blank to abort): ");
			if(dynv6Email) {
				dynv6Password = readlineSync2.question("dynv6 account password (min 8 characters): ", {hideEchoBack: true});
			}
			else {
				return Promise.reject(new Error("Aborted: dynv6 email/password or an HTTP token is required."));
			}
		}
		loginEmail = dynv6Email;
		provider = new Dynv6Provider({
			token: dynv6Token,
			email: dynv6Email,
			password: dynv6Password,
			activationTimeoutMs: args["activation-timeout"] !== undefined
				? Math.max(0, Number(args["activation-timeout"])) * 1000
				: 900000
		});
	}
	else if(providerName == "letsencryptdns") {
		provider = new LetsEncryptDnsProvider({
			secret: args.token || process.env.LETSENCRYPTDNS_SECRET || (existing && existing.provider == "letsencryptdns" ? existing.providerToken : null),
			url: args["dns-url"] || process.env.LETSENCRYPTDNS_URL || (existing && existing.provider == "letsencryptdns" ? existing.providerUrl : null)
		});
	}
	else {
		var duckToken = args.token || process.env.DUCKDNS_TOKEN ||
			(existing && existing.provider == "duckdns" ? existing.providerToken : null);
		provider = new DuckDNSProvider({token: duckToken});
	}

	var staging = !!(args.staging || args.test);
	var directoryUrl = process.env.ACME_DIRECTORY_URL || (staging ? LETSENCRYPT_STAGING : LETSENCRYPT_PRODUCTION);
	if(staging) {
		log("WARNING: Using Let's Encrypt STAGING - the resulting certificate is NOT trusted by browsers.");
	}

	var domain;
	var acmeEmail = args["acme-email"] || args.email || process.env.ACME_EMAIL || process.env.DESEC_EMAIL || process.env.DYNV6_EMAIL || null;
	if(!acmeEmail && typeof loginEmail == "string" && loginEmail) acmeEmail = loginEmail;
	var existingDomain = existing && existing.domain ? String(existing.domain).toLowerCase().replace(/\.$/, "") : null;

	return provider.ready().then(function() {
		if(providerName == "desec") {
			log("Authenticated with deSEC");
			return selectDesecDomain(provider, args, existingDomain);
		}
		if(providerName == "dynv6") {
			log("Authenticated with dynv6");
			return selectDynv6Domain(provider, args, existingDomain);
		}
		if(providerName == "letsencryptdns") {
			// There's no API for listing or adding domains, it has to be in the zone file already
			var explicit = (args.domain || "").trim().toLowerCase().replace(/\.$/, "");
			if(explicit) return explicit;
			if(existingDomain && !args["new-domain"]) {
				log("Using existing domain from SSL config: " + existingDomain);
				return existingDomain;
			}
			// The public zone has a name for every 10.0.0.x address
			var lanMatch = ip.match(LETSENCRYPTDNS_PUBLIC_NETWORK);
			if(lanMatch) {
				var publicName = lanMatch[1] + "." + (args["dns-zone"] || LETSENCRYPTDNS_PUBLIC_ZONE);
				log("Using " + publicName + " (it points to " + ip + ")");
				return publicName;
			}
			throw new Error("--provider=letsencryptdns needs --domain=<name> (a name in a zone that letsEncryptDns.js manages). " +
				"Without it the LAN IP must be 10.0.0.x, to use <x>." + LETSENCRYPTDNS_PUBLIC_ZONE);
		}
		return selectDuckDnsDomain(provider, args, existingDomain);
	}).then(function(selectedDomain) {
		domain = selectedDomain;
		log("Configuring DNS A record: " + domain + " -> " + ip);
		return provider.setAddress(domain, ip);
	}).then(function() {
		log("DNS A record updated for " + domain);
		// DuckDNS needs none: it answers for all subdomains of a domain
		if(provider.ensureWildcardRecord) return provider.ensureWildcardRecord(domain);
	}).then(function() {
		var existingAccountKey = existing && existing.provider == providerName ? existing.acmeAccountKey : null;
		return issueCertificate({
			domain: domain,
			provider: provider,
			directoryUrl: directoryUrl,
			email: acmeEmail,
			accountKeyPem: existingAccountKey
		});
	}).then(function(result) {
		var expiresAt = null;
		var issuer = null;
		try {
			var x509 = new module_crypto.X509Certificate(result.certPem);
			expiresAt = new Date(x509.validTo).toISOString();
			issuer = x509.issuer;
			var covered = x509.checkHost(domain);
			if(!covered) {
				throw new Error("Issued certificate does not cover domain " + domain);
			}
			if(!certificateCoversSubdomains(result.certPem, domain)) {
				throw new Error("Issued certificate does not cover subdomains of " + domain);
			}
		}
		catch(err) {
			if(/does not cover/.test(err.message)) throw err;
			// X509Certificate unavailable or parsing failed; still save the cert
			debug("Could not inspect certificate: " + err.message);
		}

		var config = {
			domain: domain,
			provider: providerName,
			key: result.keyPem,
			cert: result.certPem,
			createdAt: new Date().toISOString(),
			expiresAt: expiresAt,
			ip: ip,
			acmeAccountKey: result.accountKeyPem
		};
		if(provider.getToken && provider.getToken() && !args["no-save-token"]) {
			config.providerToken = provider.getToken();
		}
		if(provider.url) config.providerUrl = provider.url;
		if(staging) config.staging = true;

		module_sslConfig.saveSslConfig(configPath, config);

		log("");
		log("Done! Domain: " + domain);
		if(issuer) log("Certificate issuer: " + issuer);
		if(expiresAt) log("Certificate expires: " + expiresAt);
		log("Saved SSL config to: " + configPath + " (permissions 0600)");
		if(staging) log("NOTE: This is a STAGING certificate. Browsers will not trust it; re-run without --staging for a real certificate.");
		log("");
		log("Start the server on this machine, e.g.:");
		log("  node server/server.js --username=admin --password=admin --ip=0.0.0.0 --port=8443");
		log("Then open in a browser on another LAN computer:");
		log("  https://" + domain + "/   (or https://" + domain + ":8443/ if using --port=8443)");
		return 0;
	});
}

if(require.main === module) {
	Promise.resolve().then(main).then(function(exitCode) {
		process.exit(exitCode || 0);
	}, function(err) {
		console.error("[get-ssl-domain] Error: " + (err && err.message ? err.message : err));
		if(VERBOSE && err && err.stack) console.error(err.stack);
		process.exit(1);
	});
}

module.exports = {
	parseArgs: parseArgs,
	generateRandomLabel: generateRandomLabel,
	generateRandomDomain: generateRandomDomain,
	detectLanIp: detectLanIp,
	isPrivateIPv4: isPrivateIPv4,
	isIPv4: isIPv4,
	base64url: base64url,
	jwkThumbprint: jwkThumbprint,
	buildCsrDer: buildCsrDer,
	generateCertificateKeyAndCsr: generateCertificateKeyAndCsr,
	createCsr: createCsr,
	AcmeClient: AcmeClient,
	DesecProvider: DesecProvider,
	DuckDNSProvider: DuckDNSProvider,
	Dynv6Provider: Dynv6Provider,
	WebSession: WebSession,
	parseHtmlForms: parseHtmlForms,
	buildFormPayload: buildFormPayload,
	extractKeyObjectsFromHtml: extractKeyObjectsFromHtml,
	selectDesecDomain: selectDesecDomain,
	selectDynv6Domain: selectDynv6Domain,
	selectDuckDnsDomain: selectDuckDnsDomain,
	issueCertificate: issueCertificate,
	main: main
};
