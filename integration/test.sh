#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$root"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
npm install --prefix "$work" --no-save --no-package-lock --ignore-scripts --no-audit --no-fund faceboard@1.0.14
FACEBOARD_INTEGRATION_SOURCE="$work/node_modules/faceboard/src/server.js" node --test integration/faceboard.test.mjs
