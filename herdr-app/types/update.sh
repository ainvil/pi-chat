#!/bin/sh
# Downloads the types of the Herdr version that the app tests run (HERDR_APP in tests/box/Dockerfile).
set -eu
cd "$(dirname "$0")"
version=$(sed -n 's/^ARG HERDR_APP=//p' ../../tests/box/Dockerfile)
for file in api/gpui-kit.d.ts api/herdr.d.ts LICENSE; do
  curl -fsSLO "https://raw.githubusercontent.com/herdrdev/herdr-app/v$version/$file"
done
echo "$version" >VERSION
