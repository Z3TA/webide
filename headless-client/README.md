# Headless client

These scripts make it possible to run the front-end inside Node.js, and might be quicker than launching the front-end in a web browser.

## Start the client
By default it connects to the server and runs the tests: 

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

## Run performance tests

    node --expose-gc headless-client/index.js -q "user=ltest1&pw=123&perf=1&testName=perf_suite&maxWait=1800000"

`dev-scripts/perflog-compare.js` can be used to compare different runs

## Run an interaction script that automates the client

    node headless-client/drive.js script.txt

Example (all commands are described at the top of `script.js`):

    node headless-client/drive.js <<'END'
    file /home/ltest1/a.txt "hello\n"
    open /home/ltest1/a.txt
    click 0 5
    type " world"
    screen
    END

With several users, declare them with `clients` and start each editing command with the name:

    clients ada bob
    file /home/ltest1/a.txt "hello\nworld"
    open /home/ltest1/a.txt
    dismiss                 # "bob joined your session" etc
    net manual              # Hold the messages ...
    ada type "A"
    bob click 1 5
    bob type "B"
    net flush               # ... and deliver them
    ada screen
    check converged

## Reproduce a bug

See [repro/README.md](repro/README.md). If a command hangs, the place in the code is printed (after 20 seconds, see `--max-seconds`).

Useful for finding out what happens: `messages` prints what was sent to and from the server, `screen styles`, `layout`, `display`.

## The backend

By default the commands are answered by a few simple functions in `fakeServer.js`. Put one of these at the top of the script to use the code in `server/`:

* `backend virtual` runs `server/user_worker.js` inside the same process, on the virtual clock and with a virtual disk. Use this one if you can: it's fast, always does the same thing, and the disk can be slow or broken (`disk delay`, `disk error`)
* `backend virtual npm` same, but fails without the npm modules of the server (they are used if they are installed)
* `backend real` runs it as a process of its own. Needed for other programs (hg, git, terminal), and to check that a bug is not caused by the virtual disk. Runs in real time

The last two need `npm install`. If the modules are missing, the script is run in the test container.

`net latency 300` gives a slow connection, with all of them.

## Fuzzer for finding bugs in the client

    node headless-client/fuzz.js --profile collab --runs 200 --out /tmp/fuzz
    node headless-client/fuzz.js --list

The profiles `selection*`, `javascript*`, `html` and `svg` check after each step that the selection is right, and that the functions, quotes, comments and
indentation that the parser has updated are the same as after parsing the whole file.
