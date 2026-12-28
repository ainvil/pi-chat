#!/bin/sh
# Installs or updates pi-chat from a release, without a checkout, git or npm (README "Install"):
#
#   curl -fsSL https://raw.githubusercontent.com/ainvil/pi-chat/main/install.sh | sh -s -- me@devbox
#
# It downloads the archive of the newest release, checks it against the release's SHA256SUMS,
# and runs the archive's bin/install with the same arguments.
# With --version <version> first, it takes that release instead of the newest one.
# With --view <app home> in place of the arguments of bin/install, it only puts the chat view of the release into the Herdr app
# (bin/copy-view). The launcher runs it so (herdr-app/mods/launcher/main.js).
set -eu

# Everything is in a function, so that a download of this script that breaks off runs nothing.
main() {
  # (The tests name a server of their own.)
  releases=${PI_CHAT_RELEASES:-https://github.com/ainvil/pi-chat/releases}
  version=
  if [ "${1:-}" = --version ]; then
    [ $# -ge 2 ] || die "--version needs a version, such as 0.1.1."
    version=${2#v}
    [ -n "$version" ] || die "--version needs a version, such as 0.1.1."
    shift 2
  fi
  for arg in "$@"; do
    [ "$arg" != --main ] || die "--main needs a checkout of pi-chat: run bin/install --main there."
  done
  for tool in curl tar; do
    command -v "$tool" >/dev/null || die "This computer has no $tool."
  done

  if [ -z "$version" ]; then
    # The page releases/latest redirects to releases/tag/v<version>.
    url=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$releases/latest") || die "Can't find the newest release at $releases."
    version=${url##*/v}
  fi
  case $version in
    *[!0-9.]* | "") die "pi-chat has no release that this script can install ($releases)." ;;
  esac

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  name=pi-chat-$version.tar.gz
  echo "Downloading pi-chat $version"
  for file in "$name" SHA256SUMS; do
    curl -fsSL -o "$work/$file" "$releases/download/v$version/$file" ||
      die "Can't download $file of release $version. If that release is older than 0.1.1, it has no such file: install it from a checkout, with bin/install."
  done
  want=$(awk -v file="$name" '$2 == file || $2 == "*" file { print $1 }' "$work/SHA256SUMS")
  if command -v shasum >/dev/null; then got=$(shasum -a 256 "$work/$name"); else got=$(sha256sum "$work/$name"); fi
  if [ -z "$want" ] || [ "${got%% *}" != "$want" ]; then
    die "The download $name doesn't match its checksum."
  fi
  tar -xzf "$work/$name" -C "$work"
  if [ "${1:-}" = --view ]; then
    [ $# -eq 2 ] || die "--view needs the folder of the Herdr app."
    "$work/pi-chat-$version/bin/copy-view" "$work/pi-chat-$version" "$2"
    return
  fi
  # (Under `curl … | sh`, the standard input is this script.)
  "$work/pi-chat-$version/bin/install" "$@" </dev/null
}

die() {
  echo "install: $* Nothing was changed." >&2
  exit 1
}

main "$@"
