/*

	The clock of a session (see session.js): setTimeout, setInterval and Date, for the editors, the server, the disk and
	the network. Time only passes when session.js says so, which makes runs repeatable.

*/

var START_TIME = 1700000000000;

module.exports = function createClock() {
	var time = START_TIME;
	var timers = []; // {id, fun, args, time, interval}
	var idCounter = 0;

	function add(fun, delay, args, isInterval) {
		if(typeof fun != "function") throw new TypeError("Timer callback is not a function: " + fun);
		delay = Math.max(1, Number(delay) || 0);
		var timer = {id: ++idCounter, fun: fun, args: args, time: time + delay, interval: isInterval ? delay : 0};
		timers.push(timer);
		return timer.id;
	}

	function findNext() {
		var next = null;
		for (var i=0; i<timers.length; i++) {
			if(next === null || timers[i].time < next.time || (timers[i].time == next.time && timers[i].id < next.id)) next = timers[i];
		}
		return next;
	}

	function clear(id) {
		// Node programs give the object they got from setTimeout
		if(id && typeof id == "object") id = id.id;
		for (var i=0; i<timers.length; i++) {
			if(timers[i].id === id) return void timers.splice(i, 1);
		}
	}

	return {
		now: function now() {
			return time;
		},
		setTimeout: function setVirtualTimeout(fun, delay) {
			return add(fun, delay, Array.prototype.slice.call(arguments, 2), false);
		},
		setInterval: function setVirtualInterval(fun, delay) {
			return add(fun, delay, Array.prototype.slice.call(arguments, 2), true);
		},
		clearTimeout: clear,
		clearInterval: clear,
		runNextTimer: function runNextTimer(until) {
			// Runs one timer, if there is one before until. Returns false when there isn't, and then the time is until
			var timer = findNext();
			if(timer === null || timer.time > until) {
				time = Math.max(time, until);
				return false;
			}
			time = Math.max(time, timer.time);
			if(timer.interval) timer.time = time + timer.interval;
			else clear(timer.id);
			timer.fun.apply(null, timer.args);
			return true;
		},
		makeDate: function makeDate(RealDate) {
			// A Date for programs that use this clock
			return class Date extends RealDate {
				constructor() {
					if(arguments.length == 0) super(time);
					else super(...arguments);
				}
				static now() { return time; }
			};
		}
	};
};
