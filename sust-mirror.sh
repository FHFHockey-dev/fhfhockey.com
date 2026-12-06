#!/bin/sh
# K1 A-R0 release RK′ on R′ (K-16): build web once from this commit's own Git event; skip CMS and Functions.
# The seal binds this exact commit (tree, parent BK′, identity, message) and every top-level tree entry.
# Any other commit fails it, so each project falls back to its diff rule in its vercel.json.
set -eu
seal=981a7d8c3b78d0afd4428728b12b8bfe53549067
name=sust-mirror.sh
tree=$(git rev-parse --verify 'HEAD^{tree}')
head=$(git rev-parse --verify HEAD)
expected=$(printf '%s\n' "tree $tree" \
    'parent abf64898755efbd77d74ea2b8d6e5047fa0c0680' \
    'author FHFH Release <release@localhost> 1796429100 +0000' \
    'committer FHFH Release <release@localhost> 1796429100 +0000' \
    '' 'Register FORGE producer closure 5be7537c and seal the K1 A-R0 web release' | git hash-object -t commit --stdin)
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
