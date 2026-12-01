#!/bin/sh
# Applies only to the sealed mobile Home, cron wording and traded-player web release.
# Read the raw parent because a depth-one checkout hides HEAD^.
set -eu
head=$(git cat-file commit HEAD) || exit 1
parents=$(printf '%s
' "$head" | sed -n '/^$/q;s/^parent //p')
[ "$parents" = "85c745f7b2d4a639b1d295c5cc91fdbc3bb6cdb7" ] || exit 1
tree=$(git rev-parse 'HEAD^{tree}') || exit 1
[ "$(git log -1 --format=%s)" = "Home web release envelope $tree" ] || exit 1
entries=$(git ls-tree --full-tree HEAD) || exit 1
digest=$(printf '%s
' "$entries" | sed '/	forge-rso-build-gate\.sh$/d' | git hash-object --stdin)
[ "$digest" = "4a760b04f94ceb1903b6ad4e615cd84815680ea6" ]
