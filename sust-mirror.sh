#!/bin/sh
# Save-fix release on c0f0e96b (a86e5f619 cherry-picked): build web once from this commit's own Git event; skip CMS and Functions.
# The seal binds this exact commit (tree, parent S, identity, message) and every top-level tree entry.
# Any other commit fails it, so each project falls back to its diff rule in its vercel.json.
set -eu
seal=996a0ccb2b158a3d2914685d8a989b33ca718f04
name=sust-mirror.sh
tree=$(git rev-parse --verify 'HEAD^{tree}')
head=$(git rev-parse --verify HEAD)
expected=$(printf '%s\n' "tree $tree" \
    'parent 1f76b778de1752bda42ddbba6b67ad498d360179' \
    'author FHFH Release <release@localhost> 1796925600 +0000' \
    'committer FHFH Release <release@localhost> 1796925600 +0000' \
    '' 'Register FORGE producer closure 25a39cb5 and seal the save-fix web release' | git hash-object -t commit --stdin)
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
