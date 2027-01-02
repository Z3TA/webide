# Headless client

Runs the front-end inside Node.js, without a web browser. There are two ways to use it:

1. **Scripts**: control one or more editors with a script, and see what happens. No server needed. For finding out how something works, and for reproducing bugs.
2. **Tests**: run the tests in the plugins and in client/tests/ against a running server.

## Scripts

    node headless-client/drive.js <<'END'
    file ~/a.txt "hello\n"
    open ~/a.txt
    click 0 5
    type " world"
    screen
    END

`--help` prints all commands. The language is described at the top of `script.js`.

With several users, start the line with the name. `net hold` stops the messages between them and the server, until they are delivered by hand or with `auto`:

    clients ada bob
    file ~/a.txt "hello\nworld"
    open ~/a.txt
    dismiss                 # "bob joined your session" etc
    net hold
    ada type "A"
    bob click 1 5
    bob type "B"
    auto
    expect converged

To see what goes on: `screen styles`, `layout`, `messages` (to and from the server) and `serverlog`. If something hangs, the place in the code is printed.

### What is real and what is not

Everything runs in one process, and time only passes when the script says so. So a script does the same thing every time (only the dates of files and the session ids are different), and takes less than a second.

* The editor is the real one, with a simple DOM (`fakeDom.js`). There is no layout, and the canvas doesn't draw anything, but `screen.js` keeps track of the characters on it
* The server is the real `server/server.js` and `server/user_worker.js`, in a virtual machine (`virtualMachine.js`): the disk is a temporary folder (`virtualDisk.js`), other programs are "not found", and the only ones who can connect are the editors (`network.js`)

The disk can be slow or broken, and so can the network: `disk delay`, `disk error`, `net latency`, `disconnect`.

With `machine real` at the top of the script, the user worker is a process of its own, with a real disk and real time. Use it for things that need other programs:

    machine real
    file ~/repo/a.txt "one\n"
    open ~/repo/a.txt
    eval CLIENT.cmd("run", {command: "cd ~/repo && hg init && hg add a.txt && hg commit -u me -m first && hg log --template '{desc}'"}, function(err, resp) { window.answer = resp.stdout; })
    advance 2000
    expect js answer => "first"

It needs the npm modules of the server. If they are not installed here, the script is run in the test container (see `drive.js`).

If a bug in the server only happens without `machine real`, suspect the virtual machine.

### Bugs

See [repro/README.md](repro/README.md).

### Finding bugs

    node headless-client/fuzz.js --profile collab --runs 200 --out /tmp/fuzz
    node headless-client/fuzz.js --list

Does random things, and checks that what always should be true (`checks.js`) is true. A failure is made as short as possible and saved as a script.

## Tests

By default it connects to the server on port 80 and runs the tests:

    node --experimental-vm-modules headless-client/index.js -q "user=ltest1&pw=123"

`-q` is the query string. Example of variables you can add:

* `&testName=test_foo,test_bar` (run only these tests, in this order. Good when working on a feature or bug fix)
* `&disable=something` (some plugins and features look for this flag and won't run if the particular name is in there)
* `&testPrio=10` (run tests which have prio 10 or below)
* `&maxTests=20` (run only 20 tests, they are ordered by prio)
* `&maxWait=60000` (fail a test that has not called back after 60s, default is 20s)
* `&maxFails=all` (run all tests. By default the tests stop after the first failing test. maxFails=5 stops after 5 failed tests)

Some plugins check the QUERY_STRING for feature flags

The tests refuse to run if another client (browser tab, headless client) is logged in as the same user.

### Tests that open a new window

`window.open` gives a window with a real DOM ([jsdom](https://github.com/jsdom/jsdom)), that loads the page from the server and runs its scripts (`popupWindow.js`). It needs to be installed once, or those tests fail:

    npm install --prefix headless-client

There is no real layout and no typing in those windows. So the tests that opened a window are listed after the test results, with a link for running them in a real browser.

### Performance tests

    node --expose-gc headless-client/index.js -q "user=ltest1&pw=123&perf=1&testName=perf_suite&maxWait=1800000"

`dev-scripts/perflog-compare.js` can be used to compare different runs
