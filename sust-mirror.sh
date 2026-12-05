#!/bin/sh
# Post-S2G release R′: build web once from this commit's own Git event; skip CMS and Functions.
# The seal binds this exact commit (tree, parent B′, identity, message) and every top-level tree entry.
# Any other commit fails it, so each project falls back to its diff rule in its vercel.json.
set -eu
seal=4cb2c19fc39471de0a612e755ce942aa750cb6f5
name=sust-mirror.sh
tree=$(git rev-parse --verify 'HEAD^{tree}')
head=$(git rev-parse --verify HEAD)
expected=$(printf '%s\n' "tree $tree" \
    'parent 7f0b1cd836fcbcce7e579fb110c0fbc63be08e6d' \
    'author FHFH Release <release@localhost> 1796428860 +0000' \
    'committer FHFH Release <release@localhost> 1796428860 +0000' \
    '' 'Register FORGE producer closure 04f996f8 and seal the post-S2G web release' | git hash-object -t commit --stdin)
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
