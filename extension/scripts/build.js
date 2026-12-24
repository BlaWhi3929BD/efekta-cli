#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const EXT_DIR = path.resolve(__dirname, "..");

const CONTENT_FILES = [
  "content/core.js",
  "content/dom.js",
  "content/inspector.js",
  "content/actions.js",
  "content/voice.js",
  "content/solvers.js",
  "content/dialogue.js",
  "content/autopilot.js",
  "content/lesson.js"
];

const ICON_FILES = [
  "icons/icon16.png",
  "icons/icon48.png",
  "icons/icon128.png"
];

const RUNTIME_FILES = [
  "background.js",
  "content.js",
  "injected.js",
  "popup.html",
  "popup.js",
  ...CONTENT_FILES,
  ...ICON_FILES
];

const VERSION_RE = /^\d+(?:\.\d+){0,3}$/;
const VALID_TARGETS = new Set(["chrome", "firefox"]);

function validateVersion(raw) {
  const normalized = String(raw || "").trim().replace(/^v/i, "");
  if (!VERSION_RE.test(normalized)) {
    throw new Error(
      `Invalid extension version "${raw}". Expected 1-4 dot-separated numeric parts (e.g. 1.0.0).`
    );
  }
  return normalized;
}

function parseArgs(argv) {
  const opts = { target: "", version: "", out: "" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target" || arg === "-t") {
      opts.target = argv[++i] || "";
    } else if (arg.startsWith("--target=")) {
      opts.target = arg.slice("--target=".length);
    } else if (arg === "--version" || arg === "-v") {
      opts.version = argv[++i] || "";
    } else if (arg.startsWith("--version=")) {
      opts.version = arg.slice("--version=".length);
    } else if (arg === "--out" || arg === "-o") {
      opts.out = argv[++i] || "";
    } else if (arg.startsWith("--out=")) {
      opts.out = arg.slice("--out=".length);
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function resolveRealPathMaybeMissing(targetPath) {
  const abs = path.resolve(targetPath);
  const missing = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    missing.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(realBase, ...missing);
}

function isInsideOrEqual(candidatePath, baseDir) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function buildExtension({ target, version, out, extDir = EXT_DIR }) {
  const normTarget = String(target || "").trim().toLowerCase();
  if (!VALID_TARGETS.has(normTarget)) {
    throw new Error(`Invalid or missing --target "${target}". Expected "chrome" or "firefox".`);
  }
  if (!out || !String(out).trim()) {
    throw new Error("Missing required --out <dir> argument.");
  }

  const realExtDir = fs.realpathSync(path.resolve(extDir));
  const realOutDir = resolveRealPathMaybeMissing(out);
  if (isInsideOrEqual(realOutDir, realExtDir)) {
    throw new Error(
      `Refusing to write build output inside extension source directory: ${realOutDir}`
    );
  }

  const sourceManifestPath = path.join(realExtDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(sourceManifestPath, "utf8"));
  const normVersion = validateVersion(version || manifest.version);
  manifest.version = normVersion;

  // Verify every JS file declared in manifest content_scripts is present in RUNTIME_FILES
  const runtimeSet = new Set(RUNTIME_FILES);
  for (const cs of manifest.content_scripts || []) {
    for (const jsFile of cs.js || []) {
      if (!runtimeSet.has(jsFile)) {
        throw new Error(`manifest.json references "${jsFile}" missing from RUNTIME_FILES.`);
      }
    }
  }

  if (normTarget === "chrome") {
    manifest.background = { service_worker: "background.js" };
    delete manifest.browser_specific_settings;
  } else {
    manifest.background = { scripts: ["background.js"] };
    const prevSettings =
      manifest.browser_specific_settings && typeof manifest.browser_specific_settings === "object"
        ? manifest.browser_specific_settings
        : {};
    const prevGecko =
      prevSettings.gecko && typeof prevSettings.gecko === "object" ? prevSettings.gecko : {};
    manifest.browser_specific_settings = Object.assign({}, prevSettings, {
      gecko: Object.assign({}, prevGecko, {
        id: prevGecko.id || "efekta-bridge@efekta-cli.local",
        strict_min_version: "140.0",
        data_collection_permissions: {
          required: ["none"]
        }
      })
    });
  }

  fs.mkdirSync(realOutDir, { recursive: true });
  for (const relPath of RUNTIME_FILES) {
    const src = path.join(realExtDir, relPath);
    if (!fs.existsSync(src)) {
      throw new Error(`Required runtime file missing: ${src}`);
    }
    const dst = path.join(realOutDir, relPath);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  const outManifestPath = path.join(realOutDir, "manifest.json");
  fs.writeFileSync(outManifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  return {
    target: normTarget,
    version: normVersion,
    outDir: realOutDir,
    files: [...RUNTIME_FILES, "manifest.json"]
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node extension/scripts/build.js --target chrome|firefox [--version 1.0.0] --out <dir>"
    );
    return;
  }
  const result = buildExtension(opts);
  console.log(
    `Built ${result.target} extension v${result.version} -> ${result.outDir} (${result.files.length} files)`
  );
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  RUNTIME_FILES,
  validateVersion,
  parseArgs,
  buildExtension
};
