#!/bin/sh
# At exactly this sealed commit, the ordinary Git event builds web once (native VERCEL_GIT_COMMIT_SHA) and
# skips the companions. Any other commit fails the seal and falls back to each root's diff rules.
set -eu
if prior=$(git show HEAD:forge-rso-build-gate.sh 2>/dev/null) && [ "$prior" ] && sh -c "$prior"; then
    exit 0
fi
seal=c34bfbb2d5765c76ad03dda2a3cfc60fa1cc8ed2
name=sust-mirror.sh
tree=$(git rev-parse --verify 'HEAD^{tree}')
head=$(git rev-parse --verify HEAD)
expected=$(printf '%s\n' "tree $tree" \
    'parent 5631aa41b7c4edc5d94e25a5c071294cbba18030' \
    'author Sustainability Release <release@localhost> 1796190000 +0000' \
    'committer Sustainability Release <release@localhost> 1796190000 +0000' \
    '' 'Build web once from Git and synchronize the sealed Sustainability release' | git hash-object -t commit --stdin)
[ "$expected" = "$head" ]
entries=$(git ls-tree --full-tree HEAD)
helper=$(git show "HEAD:$name")
# Remove just the embedded seal from its own input. Every other helper byte,
# including the file mode, is bound via canonical Git blob and tree records.
entry=$(printf '%s\n' "$entries" | grep "$(printf '\t')$name\$")
blob=$(git rev-parse "HEAD:$name")
[ "$entry" = "$(printf '100644 blob %s\t%s' "$blob" "$name")" ]
# Use the raw blob stream so a change in trailing newlines changes the digest.
normalized=$(git cat-file blob "$blob" | sed "s/^seal=$seal\$/seal=0000000000000000000000000000000000000000/" | git hash-object --stdin)
[ -n "$helper" ]
fingerprint=$(printf '%s\n' "$entries" | sed "s/^100644 blob $blob\($(printf '\t')$name\)\$/100644 blob $normalized\1/" | git hash-object --stdin)
[ "$fingerprint" = "$seal" ]
if [ "$0" = w ]; then
    printf '%s\n' 1
else
    printf '%s\n' 0
fi
