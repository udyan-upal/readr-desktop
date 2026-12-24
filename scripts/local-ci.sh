#!/bin/sh
set -e

cd "$(dirname "$0")/.."

step() {
	printf '\n==> %s\n' "$1"
}

step "Lint"
pnpm lint

step "Typecheck"
pnpm typecheck

step "Unit tests"
pnpm test

step "Build"
pnpm build

step "Electron smoke test"
pnpm test:e2e

printf '\nLocal CI passed.\n'
