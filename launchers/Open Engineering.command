#!/bin/zsh
set -eu
app="${0:A:h}/Grav Bot Teams.app"
if [[ ! -d "$app" ]]; then
  app="/Applications/Grav Bot Teams.app"
fi
if [[ ! -d "$app" ]]; then
  app="$HOME/Applications/Grav Bot Teams.app"
fi
if [[ ! -d "$app" ]]; then
  print -u2 "Install Grav Bot Teams.app in Applications or put this launcher beside the app."
  exit 1
fi
/usr/bin/open -n "$app" --args --team=engineering
