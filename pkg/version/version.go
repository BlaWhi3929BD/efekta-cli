package version

// Version is the CLI/daemon/MCP version string, injected at build time via
// -ldflags="-X efekta-cli/pkg/version.Version=<version>".
var Version = "dev"
