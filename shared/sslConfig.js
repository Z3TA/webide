"use strict";

/*
	Shared SSL config handling for the LAN HTTPS feature.

	get-ssl-domain.js writes a JSON file (default: <repo>/secrets/ssl-config.json) that
	contains the free domain name, the Let's Encrypt certificate and private key.

	server.js reads the same file and automatically starts HTTPS when a valid
	config is present (in local/LAN mode where --username and --password are set).
*/

var module_fs = require("fs");
var module_path = require("path");
var module_crypto = require("crypto");

// All secrets are in one folder, so they're easy to copy between git worktrees (git ignores it)
var SECRETS_DIR = module_path.resolve(__dirname, "..", "secrets");
var DEFAULT_SSL_CONFIG_PATH = module_path.join(SECRETS_DIR, "ssl-config.json");
// It used to be in the repo root. Keep using it there until it's moved
var LEGACY_SSL_CONFIG_PATH = module_path.resolve(__dirname, "..", "ssl-config.json");
if(!module_fs.existsSync(DEFAULT_SSL_CONFIG_PATH) && module_fs.existsSync(LEGACY_SSL_CONFIG_PATH)) DEFAULT_SSL_CONFIG_PATH = LEGACY_SSL_CONFIG_PATH;

function defaultSslConfigPath() {
	return DEFAULT_SSL_CONFIG_PATH;
}

function readSslConfigFile(configPath) {
	if(!configPath) configPath = DEFAULT_SSL_CONFIG_PATH;
	var raw;
	try {
		raw = module_fs.readFileSync(configPath, "utf8");
	}
	catch(err) {
		if(err.code == "ENOENT") {
			return {path: configPath, exists: false, config: null, error: null};
		}
		return {path: configPath, exists: true, config: null, error: err};
	}
	var config;
	try {
		config = JSON.parse(raw);
	}
	catch(err) {
		return {
			path: configPath,
			exists: true,
			config: null,
			error: new Error("Invalid JSON in SSL config " + configPath + ": " + err.message)
		};
	}
	return {path: configPath, exists: true, config: config, error: null};
}

function validateSslConfig(config) {
	if(!config || typeof config != "object") {
		return new Error("SSL config must be a JSON object");
	}
	if(typeof config.domain != "string" || !config.domain.trim()) {
		return new Error('SSL config is missing "domain"');
	}
	if(typeof config.key != "string" || !config.key.trim()) {
		return new Error('SSL config is missing "key"');
	}
	if(typeof config.cert != "string" || !config.cert.trim()) {
		return new Error('SSL config is missing "cert"');
	}

	var key;
	var x509;
	try {
		key = module_crypto.createPrivateKey(config.key);
	}
	catch(err) {
		return new Error("Invalid private key in SSL config: " + err.message);
	}
	try {
		x509 = new module_crypto.X509Certificate(config.cert);
	}
	catch(err) {
		return new Error("Invalid certificate in SSL config: " + err.message);
	}

	// Make sure the private key belongs to the certificate
	try {
		var certPublic = x509.publicKey.export({type: "spki", format: "der"});
		var keyPublic = module_crypto.createPublicKey(key).export({type: "spki", format: "der"});
		if(!certPublic.equals(keyPublic)) {
			return new Error("Private key does not match certificate in SSL config");
		}
	}
	catch(err) {
		return new Error("Unable to verify key/certificate pair in SSL config: " + err.message);
	}

	var now = new Date();
	var validFrom = new Date(x509.validFrom);
	var validTo = new Date(x509.validTo);
	if(!isNaN(validFrom.getTime()) && validFrom > now) {
		return new Error("Certificate in SSL config is not valid until " + x509.validFrom);
	}
	if(!isNaN(validTo.getTime()) && validTo < now) {
		return new Error("Certificate in SSL config expired on " + x509.validTo + " - re-run get-ssl-domain.js");
	}

	var domain = config.domain.trim().replace(/\.$/, "").toLowerCase();
	try {
		var checkedHost = x509.checkHost(domain);
		if(!checkedHost) {
			return new Error("Certificate does not cover domain " + domain + " in SSL config");
		}
	}
	catch(err) {
		// checkHost may not exist on very old Node versions
	}

	return null;
}

/*
	Reads and validates the config for the server.
	Returns {path, exists, config, error} where config is only set when valid.
*/
function loadValidSslConfig(configPath) {
	var result = readSslConfigFile(configPath);
	if(!result.exists || result.error || !result.config) return result;
	var validationError = validateSslConfig(result.config);
	if(validationError) {
		return {path: result.path, exists: true, config: null, error: validationError, rawConfig: result.config};
	}
	result.config.domain = result.config.domain.trim().replace(/\.$/, "").toLowerCase();
	return result;
}

function saveSslConfig(configPath, config) {
	if(!configPath) configPath = DEFAULT_SSL_CONFIG_PATH;
	var dir = module_path.dirname(configPath);
	module_fs.mkdirSync(dir, {recursive: true, mode: 448}); // 0700, only for new folders like secrets/
	var tmpPath = configPath + ".tmp." + process.pid + "." + Date.now();
	module_fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2) + "\n", {mode: 384}); // 0600
	try { module_fs.chmodSync(tmpPath, 384); } catch(err) {}
	module_fs.renameSync(tmpPath, configPath);
	try { module_fs.chmodSync(configPath, 384); } catch(err) {}
	return configPath;
}

module.exports = {
	DEFAULT_SSL_CONFIG_PATH: DEFAULT_SSL_CONFIG_PATH,
	SECRETS_DIR: SECRETS_DIR,
	defaultSslConfigPath: defaultSslConfigPath,
	readSslConfigFile: readSslConfigFile,
	validateSslConfig: validateSslConfig,
	loadValidSslConfig: loadValidSslConfig,
	saveSslConfig: saveSslConfig
};
