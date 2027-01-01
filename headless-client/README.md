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

## Fuzzer for finding bugs in the client

    node headless-client/fuzz.js --profile collab --runs 200 --out /tmp/fuzz
    node headless-client/fuzz.js --list
