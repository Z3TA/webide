Scripts that reproduce bugs. The entries in todo/bugs.txt have the name of the script after "Repro:"

    node headless-client/drive.js headless-client/repro/find-regexp-line-start-only-matches-file-start.txt
    node headless-client/run-repros.js            # Which bugs are still there?

To reproduce a bug, write what the user does and what should happen. Run it, and write how it fails after `!!` below the line that fails:

    key right
    expect js EDITOR.currentFile.caret.col => 7
    !! 8

* **BUG**: it still fails on that line, in that way
* **FIXED**: nothing failed. Remove the script and the entry in todo/bugs.txt. This is not a test suite, tests that should stay belong in the plugin files or in client/tests/
* **BROKEN**: something else failed, so the script says nothing about the bug

## Tried, but worked as it should (January 2027)

These entries in todo/bugs.txt are probably fixed. They were only tried in the headless client:

* Arrow function: expected on character=> to be a {
* Pressing Enter in yml file doesn't auto-indent
* XML parser is parsing even though file has been reloaded as plain text
* Can't open folders that have a space in them in file explorer
* Variables inside for(var a, b, c), and auto complete of them and of function arguments
* Start of function with a line break between name() and {
* No warning about one = in if statements (it's a red circle around the =)
* Save-as: focus stays in the editor, fileExtension is not updated, hgrc has no name in the tab, path without file type
* ctrl+P: Enter does nothing / can't open package.json when no file is open, .*menu.* or .service is not found
* Indentation when the { is on a line of its own, and of the paths with ** in a new text file
* Big files: EOF and then start of file, not opened again after reload
* Can't write after clicking OK on an alertBox
* No undo after save
* File was changed by another program, but is marked as saved
* Replace all where the new text contains the old (getSourceCode => getSourceCodeBody), or has a ( in it (shortString( => UTIL.shortString()

ASP and PHP files are no longer parsed (see fileExtensions in js_parser.js), so the entries about them can't happen now.
