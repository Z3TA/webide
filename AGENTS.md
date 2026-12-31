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
client/tests/** (most of the time tests are in their respecitve plugin file between TEST-CODE-START and TEST-CODE-END comments, but if there are many tests, place the test file in this folder)

## Helper files
headless-client/index.js (good for smoke test and used for running tests without having to open the app in a web browser)
headless-client/drive.js (type, click and see what the editor shows, no server needed. Use it to reproduce and verify bugs, see headless-client/README.md)
headless-client/fuzz.js (random editing with one or more users to find bugs)

All other files and folders can basically be ignored.
When running grep you want to most of the time ignore all files except the ones listed above (under Backend and Frontend)!

Frontend plugins should use EDITOR methods and avoid using web api's directly
Plugins should try to be platform agnostic, do not assume the editor is running inside a web browser.

When making commits, explain WHY you did the change rather then what you did
Keep commit messages small, only one line. Do not add "Co-Authored-By" or "Claude-Session" (we can already see that in Author)
