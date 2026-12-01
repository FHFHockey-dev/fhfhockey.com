#!/bin/sh
# This exception applies only to the sealed release envelope built on the qualified FORGE candidate.
# Read the raw parent because a depth-one checkout hides HEAD^ even when HEAD itself is complete.
set -eu
head=$(git cat-file commit HEAD) || exit 1
parents=$(printf '%s\n' "$head" | sed -n '/^$/q;s/^parent //p')
[ "$parents" = "3ec2f934c0c15bfb4f72788b1ccf9057cc51a434" ] || exit 1
tree=$(git rev-parse 'HEAD^{tree}') || exit 1
[ "$(git log -1 --format=%s)" = "FORGE/RSO release envelope $tree" ] || exit 1
entries=$(git ls-tree --full-tree HEAD) || exit 1
digest=$(printf '%s\n' "$entries" | sed '/	forge-rso-build-gate\.sh$/d' | git hash-object --stdin)
[ "$digest" = "db477f8eda3e47f0cb4765c8524e8a2a6aedb1a5" ]
