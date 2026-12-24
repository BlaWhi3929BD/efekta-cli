BINARY_NAME=efekta
VERSION ?= 1.0.0-dev
EXT_VERSION := $(firstword $(subst -, ,$(VERSION)))
LDFLAGS=-s -w -X efekta-cli/pkg/version.Version=$(VERSION)
BUILD_DIR=bin
DIST_DIR=dist
TARGET_DIR=$(HOME)/.local/bin

.PHONY: all build test bench install clean release

all: test build

build:
	@mkdir -p $(BUILD_DIR)
	CGO_ENABLED=0 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BUILD_DIR)/$(BINARY_NAME) ./cmd/efekta

test:
	@node -e 'JSON.parse(require("fs").readFileSync("extension/manifest.json","utf8"))'
	@for f in extension/*.js extension/content/*.js extension/scripts/*.js extension/tests/*.js scripts/*.js; do node -c "$$f" || exit 1; done
	node --test extension/tests/extension.test.js
	go vet ./...
	go test -race -v ./...

bench:
	node scripts/bench_tokens.js

install: build
	@mkdir -p $(TARGET_DIR)
	@"$(BUILD_DIR)/$(BINARY_NAME)" daemon stop >/dev/null 2>&1 || true
	@rm -f $(TARGET_DIR)/$(BINARY_NAME)
	cp -f $(BUILD_DIR)/$(BINARY_NAME) $(TARGET_DIR)/$(BINARY_NAME)
	@chmod +x $(TARGET_DIR)/$(BINARY_NAME)
	@echo "✓ Installed $(BINARY_NAME) to $(TARGET_DIR)/$(BINARY_NAME)"
	@echo "Ensure $(TARGET_DIR) is in your PATH."

release:
	@mkdir -p $(DIST_DIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(DIST_DIR)/$(BINARY_NAME)-linux-amd64 ./cmd/efekta
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(DIST_DIR)/$(BINARY_NAME)-linux-arm64 ./cmd/efekta
	CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(DIST_DIR)/$(BINARY_NAME)-darwin-amd64 ./cmd/efekta
	CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(DIST_DIR)/$(BINARY_NAME)-darwin-arm64 ./cmd/efekta
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="$(LDFLAGS)" -o $(DIST_DIR)/$(BINARY_NAME)-windows-amd64.exe ./cmd/efekta
	node extension/scripts/build.js --target chrome --version $(EXT_VERSION) --out $(DIST_DIR)/ext-chrome
	node extension/scripts/build.js --target firefox --version $(EXT_VERSION) --out $(DIST_DIR)/ext-firefox
	@rm -f $(DIST_DIR)/$(BINARY_NAME)-extension-chrome-$(VERSION).zip $(DIST_DIR)/$(BINARY_NAME)-extension-firefox-$(VERSION).zip
	@if command -v zip >/dev/null 2>&1; then \
		(cd $(DIST_DIR)/ext-chrome && zip -rq "../$(BINARY_NAME)-extension-chrome-$(VERSION).zip" .); \
		(cd $(DIST_DIR)/ext-firefox && zip -rq "../$(BINARY_NAME)-extension-firefox-$(VERSION).zip" .); \
	elif command -v python3 >/dev/null 2>&1; then \
		python3 -c 'import os, zipfile; \
		[([z.write(os.path.join(r, f), os.path.relpath(os.path.join(r, f), src)) for r, _, files in os.walk(src) for f in sorted(files)], z.close()) \
		 for src, dst in [("$(DIST_DIR)/ext-chrome", "$(DIST_DIR)/$(BINARY_NAME)-extension-chrome-$(VERSION).zip"), ("$(DIST_DIR)/ext-firefox", "$(DIST_DIR)/$(BINARY_NAME)-extension-firefox-$(VERSION).zip")] \
		 for z in [zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED)]]'; \
	else \
		echo "Error: neither zip nor python3 found; cannot package extension archives." >&2; \
		exit 1; \
	fi
	@rm -rf $(DIST_DIR)/ext-chrome $(DIST_DIR)/ext-firefox
	@rm -f $(DIST_DIR)/SHA256SUMS
	@if command -v sha256sum >/dev/null 2>&1; then \
		(cd $(DIST_DIR) && sha256sum $(BINARY_NAME)-* > SHA256SUMS); \
	elif command -v shasum >/dev/null 2>&1; then \
		(cd $(DIST_DIR) && shasum -a 256 $(BINARY_NAME)-* > SHA256SUMS); \
	fi

clean:
	rm -rf $(BUILD_DIR) $(DIST_DIR)
