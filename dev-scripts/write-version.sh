#!/bin/sh
#
# Writes version.json in the root of the checkout (worktree) this script is in, describing which git version the code is.
#
# Why: The server often runs inside Docker, where git can not be used
# (a worktree's .git is only a link to a folder outside the mounted directory, and .git is not in the image).
# So we write the version to a file on the host, and the server reads the file. See server/git_version.js
#
# The file is written automatically by the git hooks in dev-scripts/git-hooks (after commit, checkout, merge and rebase),
# activate them once per clone with:
#   git config core.hooksPath dev-scripts/git-hooks
#
# The headless client also runs this script on start, so that "dirty" is always up to date there.
#
# The version id is <branch>@<git describe --tags --long --always --dirty>
# Example: main@18.0.0-419-g3114fec2  or  no-grid-optimization@18.0.0-419-g3114fec2-dirty
# It's unique for a commit (the g<hash> part), the branch is only to make it easier to read.
# -dirty means there were uncommitted changes when the file was written,
# and the server adds +modified if source files have been changed after the file was written.

root=$(cd "$(dirname "$0")/.." && git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$root" ]; then
	echo "write-version.sh: Not in a git checkout, not writing version.json" >&2
	exit 0
fi

cd "$root" || exit 1

describe=$(git describe --tags --long --always --dirty 2>/dev/null)
branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null)
if [ "$branch" = "HEAD" ]; then branch="detached"; fi
commit=$(git rev-parse HEAD 2>/dev/null)
commitDate=$(git log -1 --format=%cI 2>/dev/null)
# Escape backslashes and double quotes for JSON
subject=$(git log -1 --format=%s 2>/dev/null | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/	/ /g')
dirty=false
case "$describe" in
	*-dirty) dirty=true ;;
esac
writtenAt=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Write to a temp file and move it, so the server never reads a half written file
tmp="version.json.tmp.$$"
cat > "$tmp" <<EOF
{
	"version": "$branch@$describe",
	"branch": "$branch",
	"describe": "$describe",
	"commit": "$commit",
	"commitDate": "$commitDate",
	"subject": "$subject",
	"dirty": $dirty,
	"writtenAt": "$writtenAt"
}
EOF
mv "$tmp" version.json
