/*

	A virtual clock: setTimeout, setInterval and Date of an editor that only move when advance() is called.
	This makes runs repeatable: the same actions give the same result every time.

*/

var START_TIME = 1700000000000;

module.exports = function createClock(onError) {
	// onError(err) is called when a timer callback throws (like in a browser, the other timers keep running)
	var time = START_TIME;
	var timers = [];
	var idCounter = 0;

	function add(fun, delay, args, repeat) {
		if(typeof fun != "function") throw new Error("Timer callback is not a function: " + fun);
		delay = Math.max(1, Number(delay) || 0);
		var timer = {id: ++idCounter, fun: fun, args: args, time: time + delay, interval: repeat ? delay : 0};
		timers.push(timer);
		return timer.id;
	}

	function remove(id) {
		for (var i=0; i<timers.length; i++) {
			if(timers[i].id === id) return timers.splice(i, 1);
		}
	}

	function nextTimer(until) {
		var next = null;
		for (var i=0; i<timers.length; i++) {
			var timer = timers[i];
			if(timer.time > until) continue;
			if(next === null || timer.time < next.time || (timer.time == next.time && timer.id < next.id)) next = timer;
		}
		return next;
	}

	return {
		now: function now() {
			return time;
		},
		advance: function advance(ms) {
			// Runs all timers that are due within ms milliseconds, in order
			var until = time + ms;
			var timer;
			var count = 0;
			while((timer = nextTimer(until)) !== null) {
				if(++count > 100000) throw new Error("More than 100000 timers ran while advancing the clock " + ms + "ms. Is there a setTimeout loop?");
				time = timer.time;
				if(timer.interval) timer.time += timer.interval;
				else remove(timer.id);
				try {
					timer.fun.apply(null, timer.args);
				}
				catch(err) {
					onError(err);
				}
			}
			time = until;
		},
		timers: {
			setTimeout: function setVirtualTimeout(fun, delay) {
				return add(fun, delay, Array.prototype.slice.call(arguments, 2), false);
			},
			setInterval: function setVirtualInterval(fun, delay) {
				return add(fun, delay, Array.prototype.slice.call(arguments, 2), true);
			},
			clearTimeout: remove,
			clearInterval: remove
		}
	};
};
