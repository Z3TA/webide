This is a nodejs/pwa. The backend is using nodejs and the current frontend is using the browser.
The app is written in vanilla JavaScript.
It uses callback convention (avoid async await, there is a depromisify function in UTILS.js for turning Promise based web API's into callback convention)
JavaScript functions should always have names, avoid anonymous functions and arrow functions.
The front-end code should be ES5 compatiable and work in old browsers.
Avoid try/catch blocks as they are not supported in some JS engines.

Backend
-------
server/server.js
server/user_worker.js
server/server_api.js (core server api enpoints) 
server/plugin/** (the plugins are requre()'d in user_worker.js)

Frontend
--------
client/index.htm
client/EDITOR.js (core functionality and API that can be called by plugins. example EDITOR.openFile(), or EDITOR.on() to listen for events)
client/UTIL.js (helper functions, can also be used in the backend)
client/CLIENT.js (responsible for connecting to and talking to the backend, plugins can use CLIENT.cmd() to call backend api endpoints)
client/File.js (file operations like file.insertText can be called on specific files, all files in EDITOR.files are instances of File, except in rare cases when they are ImageFile)
client/plugin/** (all plugins goes in this folder)
client/tests/** (most of the time tests are in their respecitve plugin file between TEST-CODE-START and TEST-CODE-END comments, but if there are many tests, place the test file in here)


Misc
----
headless-client/index.js (good for smoke test and used for running tests without having to open the app in a web browser, note that you pass the query string as second argument)


All other files anf folders can basically be ignored.
When running grep you want to most of the time ignore all files except the ones listed above (under Backend and Frontend)!


Plugins should use EDITOR methods and avoid using web api's directly
Plugins should try to be platform agnostic, do not assume the editor is running inside a web browser. 