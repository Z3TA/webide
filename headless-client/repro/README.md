A place to reproduce things quickly, without opening a web browser.

This is not a test suite. Write what you want to reproduce as a new script (copy from the others) and run it:

    node headless-client/drive.js headless-client/repro/concurrent-typing.txt

Tests that should stay belong in the plugin files or in client/tests/

## Scripts for bugs that have not been fixed

The script says what should happen, so it fails as long as the bug is there. Write a part of the failure message in the header,
so that it's not mistaken for some other error:

    # bug: what goes wrong
    # Reproduced when: gave 8 expected 7

    node headless-client/run-repros.js            # Tells which bugs are still there (BUG) and which are fixed (PASSED)
    node headless-client/run-repros.js find-      # Only the scripts with "find-" in the name

The entries in todo/bugs.txt have the name of the script after "Repro:"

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
* Replace all where the new text contains the old (getSourceCode => getSourceCodeBody)

ASP and PHP files are no longer parsed (see fileExtensions in js_parser.js), so the entries about them can't happen now.
