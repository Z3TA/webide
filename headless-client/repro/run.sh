#!/bin/sh
# Runs all repro scripts and says which bugs are still there
cd "$(dirname "$0")/../.." || exit 1
for script in headless-client/repro/*.txt; do
	if node headless-client/drive.js "$script" > /dev/null 2>&1; then echo "passes  $script"; else echo "FAILS   $script"; fi
done
