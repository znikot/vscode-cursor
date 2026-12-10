# Cursor Agent VS Code extension — local build helpers.
# Requires Node.js, npm, and network for first-time `npm install` / vsce fetch.

NPM ?= npm
NODE_MODULES := node_modules
DIST := dist
VSIX_GLOB := *.vsix

.DEFAULT_GOAL := vsix

.PHONY: all help deps compile typecheck test vsix package watch clean

all: vsix

help:
	@echo "Targets:"
	@echo "  make deps      Install npm dependencies ($(NODE_MODULES))"
	@echo "  make compile   Build extension + webview bundles ($(DIST)/)"
	@echo "  make typecheck Run TypeScript (host + webview)"
	@echo "  make test      Compile and run tests"
	@echo "  make vsix      Build $(VSIX_GLOB) installable package (default)"
	@echo "  make package   Alias for vsix"
	@echo "  make watch     Rebuild on source changes"
	@echo "  make clean     Remove $(DIST)/ and $(VSIX_GLOB)"

deps: $(NODE_MODULES)

$(NODE_MODULES): package.json package-lock.json
	$(NPM) ci

compile: deps
	$(NPM) run compile

typecheck: deps
	$(NPM) run typecheck

test: deps
	$(NPM) test

vsix: deps
	$(NPM) run package
	@echo "VSIX: $$(ls -1t $(VSIX_GLOB) 2>/dev/null | head -1)"

package: vsix

watch: deps
	$(NPM) run watch

clean:
	rm -rf $(DIST) $(VSIX_GLOB)