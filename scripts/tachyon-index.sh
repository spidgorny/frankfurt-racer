#!/bin/sh
set -eu

# Pinned v4-world OCI layers, published by the Tachyon project.
repository=marselnenaj/tachyon/shards
data_dir=${1:-/data}
mkdir -p "$data_dir"
token=

download() {
  name=$1
  digest=$2
  destination="$data_dir/$name"
  if [ -f "$destination" ] && [ "$(sha256sum "$destination" | awk '{print $1}')" = "$digest" ]; then
    echo "$name is already present and verified."
    return
  fi
  if [ -z "$token" ]; then
    token=$(curl -fsSL --proto '=https' --tlsv1.2 \
      "https://ghcr.io/token?service=ghcr.io&scope=repository:$repository:pull" \
      | sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
    if [ -z "$token" ]; then
      echo "Could not obtain a token for the public Tachyon index." >&2
      exit 1
    fi
  fi
  temporary=$(mktemp "$data_dir/$name.part.XXXXXX")
  trap 'rm -f "$temporary"' EXIT HUP INT TERM
  echo "Downloading $name..."
  curl -fSL --retry 3 --proto '=https' --proto-redir '=https' --tlsv1.2 \
    -H "Authorization: Bearer $token" \
    "https://ghcr.io/v2/$repository/blobs/sha256:$digest" -o "$temporary"
  if [ "$(sha256sum "$temporary" | awk '{print $1}')" != "$digest" ]; then
    echo "Checksum verification failed for $name." >&2
    exit 1
  fi
  chmod 644 "$temporary"
  mv -f "$temporary" "$destination"
  trap - EXIT HUP INT TERM
}

download world.idx 3b7fb6d178dee38eef1533592444ce7ef1dcf52f7bb2ba0890bf70cdba473d62
download ATTRIBUTION.txt 0f3d420cc3cf1465e731e0d1a1d9e99f457410c58f264beab8cb39a8a7ea0142
