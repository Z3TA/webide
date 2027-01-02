/*

	The connections between the editors and the server. The editors see it as SockJS in a browser (CLIENT.js),
	the server as the sockjs module.

	Messages arrive after network.latency ms on the clock of the session. While network.isHeld they stay until they are
	delivered by hand, so any order that can happen on a real network can be tried.

*/

var EventEmitter = require("events");

var GS = String.fromCharCode(29); // Between id, command and JSON, see CLIENT.js
var NEVER_ANSWERED = ["echo", "log", "logout", "stdout"];

module.exports = function createNetwork(clock) {
	var onServerConnection = null; // From the server: function(connection)
	var waitingForServer = [];
	var links = []; // One for each connection
	var idCounter = 0;

	var network = {
		latency: 1,
		isHeld: false,
		log: [], // {client, text}
		createSockJs: createSockJs,
		setServer: function setServer(onConnection) {
			onServerConnection = onConnection;
			waitingForServer.splice(0).forEach(function connect(link) { onServerConnection(link.serverSide); });
		},
		deliver: deliver,
		release: function release() {
			network.isHeld = false;
			links.forEach(function each(link) {
				link.up.concat(link.down).forEach(function schedule(message) { clock.setTimeout(message.deliver, network.latency); });
			});
		},
		disconnect: function disconnect(client) {
			linksOf(client).forEach(close);
		},
		isBusy: function isBusy() {
			// Messages on their way, or commands that have not been answered
			return links.some(function each(link) { return link.up.length > 0 || link.down.length > 0 || Object.keys(link.unanswered).length > 0; });
		},
		giveUpWaiting: function giveUpWaiting() {
			// Returns the names of the commands that have not been answered, and doesn't wait for them any more
			var names = [];
			links.forEach(function each(link) {
				Object.keys(link.unanswered).forEach(function add(id) { names.push(link.unanswered[id]); });
				link.unanswered = {};
			});
			return names;
		}
	};
	return network;

	function createSockJs(client, guard) {
		// guard: function(fun) gives a function that handles errors in the editor
		return function SockJS(url) {
			var browserSide = this;
			var link = {client: client, up: [], down: [], unanswered: {}, isOpen: true, browserSide: browserSide, serverSide: new EventEmitter()};
			browserSide.url = url;
			browserSide.readyState = 0;
			browserSide.send = function sendToServer(message) {
				if(browserSide.readyState != 1) return;
				var parts = String(message).split(GS);
				if(NEVER_ANSWERED.indexOf(parts[1]) == -1) link.unanswered[parts[0]] = parts[1];
				transfer(link, "up", message);
			};
			browserSide.close = function closeFromBrowser() { close(link); };
			link.receive = guard(function receive(data) { if(browserSide.onmessage) browserSide.onmessage({data: data}); });
			link.closed = guard(function closed() { if(browserSide.onclose) browserSide.onclose({}); });

			Object.assign(link.serverSide, {
				id: "connection" + (++idCounter), protocol: "websocket", remoteAddress: "127.0.0.1", readyState: 1,
				headers: {"user-agent": "headless"},
				write: function writeToBrowser(data) { transfer(link, "down", data); },
				close: function closeFromServer() { close(link); }
			});
			links.push(link);

			clock.setTimeout(guard(function connected() {
				if(!link.isOpen) return;
				browserSide.readyState = 1;
				if(onServerConnection) onServerConnection(link.serverSide);
				else waitingForServer.push(link);
				if(browserSide.onopen) browserSide.onopen({});
			}), network.latency);
		};
	}

	function transfer(link, direction, data) {
		if(!link.isOpen) return;
		data = String(data);
		network.log.push({client: link.client, text: (direction == "up" ? "=> " : "<= ") + data.split(GS).join(" ")});
		if(network.log.length > 5000) network.log.shift();
		// The messages arrive in the order they were sent, so the oldest is delivered, not necessarily this one
		var message = {data: data, deliver: function deliverOldest() {
			if(!network.isHeld) deliverOne(link, direction);
		}};
		link[direction].push(message);
		if(!network.isHeld) clock.setTimeout(message.deliver, network.latency);
	}

	function deliverOne(link, direction) {
		var message = link[direction].shift();
		if(message === undefined) return false;
		if(direction == "up") link.serverSide.emit("data", message.data);
		else {
			var id = message.data.match(/"id":"?(\d+)"?\}$/) || message.data.match(/^\{"id":"?(\d+)"?,/);
			if(id) delete link.unanswered[id[1]];
			link.receive(message.data);
		}
		return true;
	}

	function deliver(client, direction, count) {
		// Delivers the oldest messages (default: all that are on their way now)
		linksOf(client).forEach(function each(link) {
			for (var left = count === undefined ? link[direction].length : count; left > 0; left--) {
				if(!deliverOne(link, direction)) break;
			}
		});
	}

	function linksOf(client) {
		return links.filter(function isClient(link) { return link.client == client; });
	}

	function close(link) {
		// What was on its way is lost
		if(!link.isOpen) return;
		link.isOpen = false;
		links.splice(links.indexOf(link), 1);
		link.browserSide.readyState = 3;
		link.serverSide.readyState = 3;
		link.serverSide.emit("close");
		link.closed();
	}
};
