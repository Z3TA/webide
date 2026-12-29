// Tests for the headless client's fake DOM. Run with: node headless-client/fakeDom.test.js

var assert = require("node:assert");
var createFakeDom = require("./fakeDom.js");

var tests = [];
var pendingAsync = []; // checks to run after a timer tick
function test(name, fn) { tests.push({name: name, fn: fn}); }

test("appendChild returns the child, sets parentNode and firstChild", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div"), b = dom.createElement("span");
	assert.strictEqual(a.firstChild, null);
	assert.strictEqual(a.appendChild(b), b);
	assert.strictEqual(b.parentNode, a);
	assert.strictEqual(a.firstChild, b);
});

test("appendChild moves a node from its old parent", function() {
	var dom = createFakeDom();
	var p1 = dom.createElement("ul"), p2 = dom.createElement("ul"), li = dom.createElement("li");
	p1.appendChild(li);
	p2.appendChild(li);
	assert.strictEqual(p1.childNodes.length, 0);
	assert.deepStrictEqual(p2.childNodes, [li]);
	assert.strictEqual(li.parentNode, p2);
});

test("appendChild of an existing child moves it to the end", function() {
	var dom = createFakeDom();
	var p = dom.createElement("ul"), a = dom.createElement("li"), b = dom.createElement("li");
	p.appendChild(a); p.appendChild(b); p.appendChild(a);
	assert.deepStrictEqual(p.childNodes, [b, a]);
});

test("appendChild refuses to create a cycle", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div"), b = dom.createElement("div");
	a.appendChild(b);
	assert.throws(function() { b.appendChild(a); }, /HierarchyRequestError/);
	assert.throws(function() { a.appendChild(a); }, /HierarchyRequestError/);
});

test("insertBefore uses DOM argument order", function() {
	var dom = createFakeDom();
	var p = dom.createElement("ul"), a = dom.createElement("li"), b = dom.createElement("li"), c = dom.createElement("li");
	p.appendChild(a); p.appendChild(c);
	assert.strictEqual(p.insertBefore(b, c), b);
	assert.deepStrictEqual(p.childNodes, [a, b, c]);
	assert.strictEqual(b.parentNode, p);
});

test("insertBefore(node, firstChild) prepends and updates firstChild", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span"), b = dom.createElement("img");
	p.appendChild(a);
	p.insertBefore(b, p.firstChild);
	assert.deepStrictEqual(p.childNodes, [b, a]);
	assert.strictEqual(p.firstChild, b);
});

test("insertBefore with null/undefined reference appends (e.g. empty firstChild, missing nextSibling)", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span"), b = dom.createElement("span");
	p.insertBefore(a, p.firstChild);
	p.insertBefore(b, undefined);
	assert.deepStrictEqual(p.childNodes, [a, b]);
});

test("insertBefore with a reference that is not a child appends instead of throwing", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span"), notChild = dom.createElement("span");
	p.insertBefore(a, notChild);
	assert.deepStrictEqual(p.childNodes, [a]);
});

test("insertBefore moves a node within the same parent", function() {
	var dom = createFakeDom();
	var p = dom.createElement("ul"), a = dom.createElement("li"), b = dom.createElement("li"), c = dom.createElement("li");
	p.appendChild(a); p.appendChild(b); p.appendChild(c);
	p.insertBefore(c, a);
	assert.deepStrictEqual(p.childNodes, [c, a, b]);
	p.insertBefore(a, a); // no-op
	assert.deepStrictEqual(p.childNodes, [c, a, b]);
});

test("insertBefore moves a node from another parent", function() {
	var dom = createFakeDom();
	var p1 = dom.createElement("ul"), p2 = dom.createElement("ul"), a = dom.createElement("li"), b = dom.createElement("li");
	p1.appendChild(a); p2.appendChild(b);
	p2.insertBefore(a, b);
	assert.strictEqual(p1.childNodes.length, 0);
	assert.deepStrictEqual(p2.childNodes, [a, b]);
});

test("removeChild returns the node, clears parentNode and makes the subtree unfindable", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("div"), b = dom.createElement("span");
	a.setAttribute("id", "a"); b.setAttribute("id", "b");
	p.appendChild(a); a.appendChild(b);
	assert.strictEqual(dom.document.getElementById("b"), b);
	assert.strictEqual(p.removeChild(a), a);
	assert.strictEqual(a.parentNode, null);
	assert.strictEqual(p.firstChild, null);
	assert.strictEqual(dom.document.getElementById("a"), null);
	assert.strictEqual(dom.document.getElementById("b"), null);
	assert.strictEqual(p.removeChild(a), undefined); // not a child
});

test("a removed node is findable again after re-attaching", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("div"), b = dom.createElement("span");
	b.setAttribute("id", "b");
	a.appendChild(b); p.appendChild(a);
	p.removeChild(a);
	p.appendChild(a);
	assert.strictEqual(dom.document.getElementById("b"), b);
	assert.strictEqual(dom.allElements.filter(function(x) { return x === b; }).length, 1);
});

test("moving a node does not make it unfindable", function() {
	var dom = createFakeDom();
	var p1 = dom.createElement("div"), p2 = dom.createElement("div"), a = dom.createElement("div");
	a.setAttribute("id", "a");
	p1.appendChild(a); p2.appendChild(a);
	assert.strictEqual(dom.document.getElementById("a"), a);
});

test("elements are findable by id before being attached (unchanged behaviour)", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div");
	a.id = "direct";
	assert.strictEqual(dom.document.getElementById("direct"), a);
});

test("classList add/remove/contains/toggle", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div");
	a.classList.add("x");
	a.classList.add("x", "y");
	assert.strictEqual(a.className, "x y");
	assert.strictEqual(a.classList.contains("y"), true);
	a.classList.remove("x", "nope");
	assert.strictEqual(a.className, "y");
	assert.strictEqual(a.classList.toggle("z"), true);
	assert.strictEqual(a.classList.toggle("z"), false);
	assert.strictEqual(a.classList.toggle("y", true), true);
	assert.strictEqual(a.className, "y");
	a.removeAttribute("class");
	assert.strictEqual(a.classList.contains("y"), false);
	a.classList.add("w"); // must not crash after removeAttribute
	assert.strictEqual(a.className, "w");
});

test("className and classList share the class attribute", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div");
	assert.strictEqual(a.className, "");
	a.className = "sep  big";
	assert.strictEqual(a.classList.contains("big"), true);
	assert.strictEqual(a.getAttribute("class"), "sep  big");
	a.className += " more";
	assert.strictEqual(a.classList.contains("more"), true);
});

test("getElementsByClassName finds descendants / document elements by class", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span"), b = dom.createElement("span");
	a.className = "item active"; b.classList.add("item");
	p.appendChild(a); p.appendChild(b); p.appendChild(dom.createTextNode("text"));
	assert.deepStrictEqual(p.getElementsByClassName("item"), [a, b]);
	assert.deepStrictEqual(p.getElementsByClassName("active item"), [a]);
	assert.deepStrictEqual(p.getElementsByClassName("ite"), []);
	assert.deepStrictEqual(p.getElementsByClassName(""), []);
	assert.deepStrictEqual(dom.document.getElementsByClassName("active"), [a]);
});

test("getElementsByTagName is case insensitive and supports *", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span"), b = dom.createElement("SPAN"), c = dom.createElement("b");
	p.appendChild(a); a.appendChild(b); p.appendChild(c); p.appendChild(dom.createTextNode("t"));
	assert.deepStrictEqual(p.getElementsByTagName("span"), [a, b]);
	assert.deepStrictEqual(p.getElementsByTagName("SPAN"), [a, b]);
	assert.deepStrictEqual(p.getElementsByTagName("*"), [a, b, c]);
});

test("contains includes the node itself", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span");
	p.appendChild(a);
	assert.strictEqual(p.contains(p), true);
	assert.strictEqual(p.contains(a), true);
	assert.strictEqual(a.contains(p), false);
	assert.strictEqual(p.contains(null), false);
});

test("children excludes text nodes, childNodes includes them", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span"), t = dom.createTextNode("hi");
	p.appendChild(t); p.appendChild(a);
	assert.deepStrictEqual(p.children, [a]);
	assert.deepStrictEqual(p.childNodes, [t, a]);
});

test("nodeType, nodeName, text node properties", function() {
	var dom = createFakeDom();
	var a = dom.createElement("input"), t = dom.createTextNode("hi");
	assert.strictEqual(a.nodeType, 1);
	assert.strictEqual(a.nodeName, "INPUT");
	assert.strictEqual(t.nodeType, 3);
	assert.strictEqual(t.nodeName, "#text");
	assert.strictEqual(t.textContent, "hi");
	t.textContent = "yo";
	assert.strictEqual(t.data, "yo");
	assert.strictEqual(t.nodeValue, "yo");
	a.appendChild(t);
	assert.strictEqual(t.parentNode, a);
});

test("textContent get/set", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("b");
	a.setAttribute("id", "inner");
	p.appendChild(dom.createTextNode("Hello "));
	p.appendChild(a); a.appendChild(dom.createTextNode("world"));
	assert.strictEqual(p.textContent, "Hello world");
	p.textContent = "replaced <b>";
	assert.strictEqual(p.textContent, "replaced <b>");
	assert.strictEqual(p.childNodes.length, 1);
	assert.strictEqual(dom.document.getElementById("inner"), null);
	assert.strictEqual(p.innerHTML, "replaced &lt;b&gt;");
	var s = dom.createElement("span");
	s.innerText = "via innerText";
	assert.strictEqual(s.textContent, "via innerText");
});

test("innerHTML setter replaces children; plain text becomes a text node", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("span");
	p.appendChild(a);
	p.innerHTML = "";
	assert.strictEqual(p.childNodes.length, 0);
	p.innerHTML = "just text";
	assert.strictEqual(p.childNodes.length, 1);
	assert.strictEqual(p.firstChild.nodeType, 3);
	assert.strictEqual(p.innerHTML, "just text");
	p.innerHTML = "<i>raw</i> &amp; more";
	assert.strictEqual(p.childNodes.length, 0);
	assert.strictEqual(p.innerHTML, "<i>raw</i> &amp; more");
	assert.strictEqual(p.textContent, "raw & more");
	p.appendChild(dom.createElement("br"));
	assert.strictEqual(p.innerHTML, "<i>raw</i> &amp; more\n<br>");
});

test("innerHTML/outerHTML are formatted", function() {
	var dom = createFakeDom();
	var div = dom.createElement("div");
	div.setAttribute("id", "main"); div.classList.add("wrap");
	var ul = dom.createElement("ul"); ul.style.backgroundColor = "red";
	div.appendChild(ul);
	for (var i=0; i<2; i++) { var li = dom.createElement("li"); li.appendChild(dom.createTextNode("item <" + i + ">")); ul.appendChild(li); }
	var input = dom.createElement("input"); input.setAttribute("disabled", true); input.setAttribute("value", 'a"b');
	div.appendChild(input);
	assert.strictEqual(div.outerHTML, [
		'<div class="wrap" id="main">',
		'  <ul style="background-color: red">',
		'    <li>item &lt;0&gt;</li>',
		'    <li>item &lt;1&gt;</li>',
		'  </ul>',
		'  <input disabled value="a&quot;b">',
		'</div>'
	].join("\n"));
});

test("focus sets document.activeElement", function() {
	var dom = createFakeDom();
	var a = dom.createElement("input");
	a.focus();
	assert.strictEqual(dom.document.activeElement, a);
});

test("script elements call the hooks", function() {
	var created = [], srcs = [];
	var dom = createFakeDom({
		onScriptCreated: function(el) { created.push(el); },
		onScriptSrc: function(src, el) { srcs.push([src, el]); }
	});
	var s = dom.createElement("script");
	s.src = "/plugin/foo.js";
	assert.deepStrictEqual(created, [s]);
	assert.deepStrictEqual(srcs, [["/plugin/foo.js", s]]);
	assert.strictEqual(s.src, "/plugin/foo.js");
});

test("canvas has a 2d context", function() {
	var dom = createFakeDom();
	var c = dom.createElement("canvas");
	assert.strictEqual(c.getContext("2d").measureText("abc").width, 30);
});

test("lastChild, nextSibling, previousSibling", function() {
	var dom = createFakeDom();
	var p = dom.createElement("ul"), a = dom.createElement("li"), t = dom.createTextNode("t"), b = dom.createElement("li");
	assert.strictEqual(p.lastChild, null);
	assert.strictEqual(a.nextSibling, null); // detached
	p.appendChild(a); p.appendChild(t); p.appendChild(b);
	assert.strictEqual(p.lastChild, b);
	assert.strictEqual(a.previousSibling, null);
	assert.strictEqual(a.nextSibling, t);
	assert.strictEqual(t.nextSibling, b);
	assert.strictEqual(b.previousSibling, t);
	assert.strictEqual(b.nextSibling, null);
	p.removeChild(t);
	assert.strictEqual(a.nextSibling, b);
	assert.strictEqual(t.previousSibling, null);
});

test("insertBefore(node, ref.nextSibling) inserts after ref, or appends when ref is last", function() {
	var dom = createFakeDom();
	var p = dom.createElement("div"), a = dom.createElement("i"), b = dom.createElement("b"), c = dom.createElement("u");
	p.appendChild(a); p.appendChild(c);
	p.insertBefore(b, a.nextSibling);
	assert.deepStrictEqual(p.childNodes, [a, b, c]);
	var d = dom.createElement("s");
	p.insertBefore(d, c.nextSibling);
	assert.deepStrictEqual(p.childNodes, [a, b, c, d]);
});

test("while(firstChild) removeChild(lastChild) empties the element", function() {
	var dom = createFakeDom();
	var p = dom.createElement("ul");
	for (var i=0; i<5; i++) p.appendChild(dom.createElement("li"));
	p.appendChild(dom.createTextNode("x"));
	var guard = 0;
	while (p.firstChild && guard++ < 100) p.removeChild(p.lastChild);
	assert.strictEqual(p.childNodes.length, 0);
	assert.ok(guard <= 6);
});

test("parentElement follows parentNode and walks up to the root", function() {
	var dom = createFakeDom();
	var root = dom.createElement("div"), mid = dom.createElement("div"), leaf = dom.createElement("span"), t = dom.createTextNode("x");
	root.appendChild(mid); mid.appendChild(leaf); leaf.appendChild(t);
	assert.strictEqual(root.parentElement, null);
	assert.strictEqual(leaf.parentElement, mid);
	assert.strictEqual(t.parentElement, leaf);
	var steps = 0, el = t;
	while (el.parentElement) { el = el.parentElement; steps++; }
	assert.strictEqual(el, root);
	assert.strictEqual(steps, 3);
	mid.removeChild(leaf);
	assert.strictEqual(leaf.parentElement, null);
	// Dialog.close pattern
	mid.appendChild(leaf);
	if(leaf.parentElement) leaf.parentElement.removeChild(leaf);
	assert.strictEqual(mid.childNodes.length, 0);
});

test("tree accessors are not enumerable (no console.log noise / JSON cycles via siblings)", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div");
	["parentElement", "nextSibling", "previousSibling", "lastChild", "firstChild", "children"].forEach(function(prop) {
		assert.strictEqual(Object.keys(a).indexOf(prop), -1, prop);
	});
});

test("getAttribute returns null for missing attributes", function() {
	var dom = createFakeDom();
	var a = dom.createElement("div");
	assert.strictEqual(a.getAttribute("path"), null);
	a.setAttribute("path", "/x");
	assert.strictEqual(a.getAttribute("path"), "/x");
	a.removeAttribute("path");
	assert.strictEqual(a.getAttribute("path"), null);
	assert.strictEqual(a.getAttribute("hasOwnProperty"), null);
});

test("select.options, selectedIndex, value and option.text", function() {
	var dom = createFakeDom();
	var select = dom.createElement("select");
	assert.strictEqual(select.selectedIndex, -1);
	assert.strictEqual(select.value, "");
	["  a", "\u00a0\u00a0b  c "].forEach(function(text, i) {
		var option = dom.createElement("option");
		option.appendChild(dom.createTextNode(text));
		option.setAttribute("value", 10 + i);
		select.appendChild(option);
	});
	assert.strictEqual(select.options.length, 2);
	assert.strictEqual(select.options[0].text, "a"); // ASCII whitespace stripped
	assert.strictEqual(select.options[1].text, "\u00a0\u00a0b c"); // but not nbsp
	assert.strictEqual(select.selectedIndex, 0); // drop-down: first is selected by default
	assert.strictEqual(select.value, "10");
	select.options[1].selected = true;
	assert.strictEqual(select.selectedIndex, 1);
	select.selectedIndex = 0;
	assert.strictEqual(select.options[1].selected, false);
	select.value = "11";
	assert.strictEqual(select.selectedIndex, 1);
	select.setAttribute("multiple", true);
	select.options[1].selected = false;
	assert.strictEqual(select.selectedIndex, -1);
	var noValue = dom.createElement("option");
	noValue.textContent = "text";
	assert.strictEqual(noValue.value, "text");
});

test("input/textarea value, selection and type", function() {
	var dom = createFakeDom();
	var input = dom.createElement("input");
	assert.strictEqual(input.type, "text");
	assert.strictEqual(input.value, "");
	input.setAttribute("value", "default");
	assert.strictEqual(input.value, "default");
	input.value = "abc";
	assert.strictEqual(input.value, "abc");
	assert.strictEqual(input.getAttribute("value"), "default");
	assert.strictEqual(input.selectionStart, 3);
	assert.strictEqual(input.selectionEnd, 3);
	input.type = "Password";
	assert.strictEqual(input.type, "password");
	assert.strictEqual(input.getAttribute("type"), "Password");
	var textarea = dom.createElement("textarea");
	textarea.textContent = "hello";
	assert.strictEqual(textarea.value, "hello");
	textarea.value = 5;
	assert.strictEqual(textarea.value, "5");
	assert.strictEqual(textarea.type, undefined);
	assert.strictEqual(input.dispatchEvent({type: "keydown"}), true);
});

test("blur moves activeElement to document.body", function() {
	var dom = createFakeDom();
	var body = dom.createElement("body"), a = dom.createElement("input"), b = dom.createElement("input");
	dom.document.body = body;
	a.focus();
	b.blur(); // not focused: no change
	assert.strictEqual(dom.document.activeElement, a);
	a.blur();
	assert.strictEqual(dom.document.activeElement, body);
});

test("canvas context has the methods the editor uses", function() {
	var dom = createFakeDom();
	var ctx = dom.createElement("canvas").getContext("2d");
	["rect", "strokeRect", "arc", "quadraticCurveTo", "translate", "setLineDash", "closePath", "commit"].forEach(function(name) {
		assert.strictEqual(typeof ctx[name], "function", name);
	});
	assert.strictEqual(ctx.getImageData(0, 0, 2, 3).data.length, 24);
	ctx.createLinearGradient(0, 0, 1, 1).addColorStop(0, "red");
});

test("new Image() and img.onload after setting src", function(done) {
	var dom = createFakeDom();
	var img = new dom.Image(10, 20);
	assert.strictEqual(img.tagName, "IMG");
	assert.strictEqual(img.width, 10);
	assert.strictEqual(img.height, 20);
	var loaded = 0;
	img.onload = function() { loaded++; };
	img.src = "";
	img.src = "data:image/svg+xml;utf8,<svg></svg>";
	assert.strictEqual(loaded, 0); // async, like a browser
	assert.strictEqual(img.complete, false);
	pendingAsync.push(function() {
		assert.strictEqual(loaded, 1);
		assert.strictEqual(img.complete, true);
	});
});

var failed = 0;
tests.forEach(function(t) {
	try {
		t.fn();
		console.log("ok   " + t.name);
	}
	catch(err) {
		failed++;
		console.log("FAIL " + t.name + "\n     " + String(err.message).split("\n").join("\n     "));
	}
});
setTimeout(function() {
	pendingAsync.forEach(function(check) {
		try { check(); }
		catch(err) { failed++; console.log("FAIL (async check) " + err.message); }
	});
	console.log("\n" + (tests.length - failed) + "/" + tests.length + " passed");
	process.exit(failed ? 1 : 0);
}, 10);
