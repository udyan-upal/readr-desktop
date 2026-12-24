PNPM ?= pnpm

.DEFAULT_GOAL := help

.PHONY: help install dev start build native lint format typecheck test e2e check ci hooks package dist clean

help: ## Show the available commands
	@printf 'readr desktop\n\n'
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z0-9_-]+:.*?## / {printf "  make %-12s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install dependencies and native modules
	$(PNPM) install

dev: ## Run the app with Vite HMR
	$(PNPM) dev

start: ## Run the built app without HMR
	$(PNPM) start

build: ## Build main, preload and renderer into out/
	$(PNPM) build

native: ## Build the Swift define helper
	$(PNPM) build:native

lint: ## Check lint and formatting
	$(PNPM) lint

format: ## Apply Biome fixes and formatting
	$(PNPM) lint:fix

typecheck: ## Typecheck with project references
	$(PNPM) typecheck

test: ## Run the Vitest suite once
	$(PNPM) test

e2e: ## Run the Playwright smoke test (builds first)
	$(PNPM) test:e2e

check: lint typecheck test ## Run lint, typecheck and unit tests

ci: ## Run the full local CI suite (also runs before each push)
	./scripts/local-ci.sh

hooks: ## Install the git pre-push hook
	git config core.hooksPath .githooks

package: ## Build an unsigned macOS dmg and zip
	$(PNPM) dist:mac

dist: package ## Alias for package

clean: ## Remove build output (out/, dist/, reports)
	rm -rf out dist test-results playwright-report
