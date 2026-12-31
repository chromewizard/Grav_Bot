#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
app="dist/Grav Bot Teams.app"
archive="dist/Grav-Bot-Teams-${version}-macOS-arm64.zip"
test -d "$app"
codesign --verify --deep --strict "$app"
cmp "Team Board.html" "$app/Contents/Resources/app/Team Board.html"
stage=$(mktemp -d "$PWD/dist/package.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
folder="$stage/Grav Bot Teams"
mkdir "$folder"
ditto --norsrc --noextattr --noacl "$app" "$folder/Grav Bot Teams.app"
cp "Team Board.html" "Start here.txt" launchers/*.command "$folder/"
ditto -c -k --norsrc --noextattr --noacl --keepParent "$folder" "$stage/app.zip"
mv "$stage/app.zip" "$archive"
cp 'Team Board.html' dist/Grav-Bot-Team-Board.html
cd dist
shasum -a 256 "${archive#dist/}" Grav-Bot-Team-Board.html > SHA256SUMS
shasum -a 256 -c SHA256SUMS
