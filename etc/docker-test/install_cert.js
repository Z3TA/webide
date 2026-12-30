/*
	Used by etc/docker-test/start.sh (inside the test container)

	Copies the certificate made by get-ssl-domain.js (secrets/ssl-config.json) to where the nginx configs in etc/nginx expect it:
	/etc/letsencrypt/live/DOMAIN/fullchain.pem and privkey.pem

	node install_cert.js /srv/webide/secrets/ssl-config.json DOMAIN

	Prints "wildcard" if the certificate also covers subdomains, otherwise "single".
	Exits with code 1 (and prints why to stderr) if there is no usable certificate for DOMAIN.
*/

"use strict";

var module_fs = require("fs");
var module_crypto = require("crypto");

var configPath = process.argv[2];
var domain = process.argv[3];

if(!configPath || !domain) fail("Usage: node install_cert.js path/to/ssl-config.json domain");

module_fs.readFile(configPath, "utf8", function readSslConfig(err, json) {
	if(err) fail("Unable to read " + configPath + ": " + err.message);

	var config = JSON.parse(json);

	if(String(config.domain).toLowerCase() != domain.toLowerCase()) fail(configPath + " is for domain=" + config.domain + ", not " + domain);
	if(!config.cert || !config.key) fail(configPath + " has no certificate or key");

	var x509 = new module_crypto.X509Certificate(config.cert);
	if(new Date(x509.validTo) < new Date()) fail("The certificate expired " + x509.validTo + " (run get-ssl-domain.js on the host)");
	if(!x509.checkHost(domain)) fail("The certificate does not cover " + domain);
	if(config.staging) console.error("Warning: It's a Let's Encrypt staging certificate, browsers will not trust it");

	var wildcard = !!x509.checkHost("anysubdomain." + domain);

	var dir = "/etc/letsencrypt/live/" + domain + "/";
	module_fs.mkdir(dir, {recursive: true}, function madeCertDir(err) {
		if(err) fail(err.message);

		// The cert from Let's Encrypt already includes the chain
		module_fs.writeFile(dir + "fullchain.pem", config.cert, {mode: 0o644}, function wroteCert(err) {
			if(err) fail(err.message);

			module_fs.writeFile(dir + "privkey.pem", config.key, {mode: 0o600}, function wroteKey(err) {
				if(err) fail(err.message);

				console.log(wildcard ? "wildcard" : "single");
			});
		});
	});
});

function fail(message) {
	console.error("install_cert.js: " + message);
	process.exit(1);
}
