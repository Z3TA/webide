Headless client
===============

Runs the editor in Node.js, without a browser.

| File | What it does |
|---|---|
| `drive.js` | Control one or more editors with a script and see what they show. No server needed |
| `fuzz.js` | Random editing and network delays, looking for bugs. No server needed |
| `index.js` | Runs the test suite (needs the server, see the top of the file) |
| `repro/` | Scripts for known bugs. `repro/run.sh` says which are left |

    node headless-client/drive.js script.txt
    node headless-client/fuzz.js --profile collab --runs 200 --out /tmp/fuzz
    node headless-client/fuzz.js --list
    node headless-client/session.test.js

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

How it works
------------

* `editorVm.js` loads the client code into a `vm` context with a fake DOM (`fakeDom.js`). Several editors can run in one process
* `fakeServer.js` replaces SockJS, so `CLIENT.js` is unchanged. Messages wait in queues until delivered.
  Login, join, leave and echo work like in `server.js`. A command it doesn't have gives an `ENOSYS` error: add it there
* `clock.js`: timers only run when the virtual clock moves, so the same script always does the same thing
* `screen.js`: the text is the render buffer after the pre-renders, `canvas` is what was drawn with `fillText`/`fillRect`
* `session.js`: the JavaScript API, for when a script isn't enough. Keys and mouse go to the same listeners as in a browser

Limitations
-----------

* No layout: it can't tell if things overlap or fit on the screen, or how wide a font draws a character
* Line numbers and other things drawn through a cache canvas are not in `canvas`
* Markup assigned to `innerHTML` is not parsed, so elements made that way can't be clicked
* New windows are only noted (`client.windows`), not loaded
* tree-sitter is off (ES modules): Node never frees a `vm` context that has had one. `createSession({modules: true})` turns it on
* The fuzzer only presses OK on collaboration notices. It does not answer other dialogs, so "has made changes, save a backup?" is only tested by hand
