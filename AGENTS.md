This project is an editor/IDE for JavaScript
The backend is using nodejs and the current frontend is using the browser.
The app is written in vanilla JavaScript.
It uses callback convention (avoid async await, there is a depromisify function in client/UTIL.js for turning Promise based web API's into callback convention)
JavaScript functions should always have names, avoid anonymous functions and arrow functions.
The front-end code should be ES5 compatiable and work in old browsers.
Avoid try/catch blocks as they are not supported in some JS engines.

## Backend files
server/server.js (starts the main server)
server/user_worker.js (each user get assigned a worker process by the server)
server/server_api.js (core server api enpoints) 
server/plugin/** (the plugins are requre()'d in user_worker.js)

## Frontend files
client/index.htm
client/EDITOR.js (core functionality and API that can be called by plugins. example EDITOR.openFile(), or EDITOR.on() to listen for events)
client/UTIL.js (helper functions, that can also be used in the backend)
client/CLIENT.js (responsible for connecting to and talking to the backend, plugins can use CLIENT.cmd() to call backend api endpoints)
client/File.js (file operations like file.insertText can be called on specific files, all files in EDITOR.files are instances of File, except in rare cases when they are ImageFile)
client/plugin/** (all plugins goes in this folder)
client/tests/** (most of the time tests are in their respective plugin file between TEST-CODE-START and TEST-CODE-END comments, but if there are many tests, place the test file in this folder)

All other files and folders can basically be ignored.
When running grep you want to most of the time ignore all files except the ones listed above (under Backend and Frontend)!

Before starting the backend server, check if one is already running on localhost port 80 and use that one! It should be serving this worktree so edits are live there.

(optionally if the user is asleep -> ) Before you make changes to the client codebase check if there is a recent perflog for the commit you are on. Run dev-scripts/perflog-compare.js. If one does not exist run the performance tests to get a baseline.


Frontend plugins should use EDITOR methods and avoid using web api's directly
Plugins should try to be platform agnostic, do not assume the editor is running inside a web browser.

When fixing a bug you should first write a test that reproduces and detects it!
  1. Write a test that detects the bug
  2. Run the test you just wrote and confirm that the test finds the bug
  3. Fix the bug
  4. Run the test again to confirm that the bug is fixed.
  5. Run all tests to check if you broke something
  6. (optionally if the user is asleep ->) Run the performance tests to make sure you did not introduce performance regressions.

You can run one or more tests without a web browser using the headless-client
To test in an old browser, drive Opera Mobile Emulator (macOS) with dev-scripts/opera-mobile-drive.js (usage in the file header).
The tests should be in client/tests/ folder.

When you are done testing, remove the test order (we don't want to have tests set with an order below 1000) 
so if your tests really need to run in order put EDITOR.setTestPriority(DDDDDD) before the tests with an arbitary number above 1000
and keep the the order of your tests 1,2,3 etc and set EDITOR.setTestPriority(); after the tests. That way your tests run in order but not below 1000.

When creating new file/scripts it should be easy to tell from the file-name what the file does.
Same goes for variable names and function names when writing new code, it should be easy to tell from the name what it does.

When making commits, explain WHY you did the change rather than what you did
Keep commit messages small, only one line. Do not add "Co-Authored-By" or "Claude-Session" (we can already see that in Author)

## If you where asked to work on the backlog in todo/ folder
Once you have reproduced something, before you implement the fix, tell the user which bug(s) you intend to fix so the user knows what you are working on.
You can remove the entry once you have reproduced it and fixed it.


If you do work on the front-end, especially the render and prerender functions, you should test the performance before and after your fix, using your browser tool.
(only run the full performance suite if the user has told you that they will go to bed/sleep)
