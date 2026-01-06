#!/usr/bin/env bun
/**
 * Build script for creating a desktop-distributable package of Firecrawl.
 *
 * This creates a zip file containing:
 * - Bun runtime binary (so no Bun installation needed)
 * - Source TypeScript files
 * - package.json (for bun install)
 * - A startup script that runs bun install if needed
 *
 * The desktop app extracts the zip and runs start.sh which:
 * 1. Checks if node_modules exists, runs bun install if not
 * 2. Starts the bun-harness which manages all services
 *
 * Usage:
 *   bun run scripts/build-desktop.ts [--target <platform>] [--output <dir>]
 *
 * Targets:
 *   darwin-arm64  (macOS Apple Silicon)
 *   darwin-x64    (macOS Intel)
 *   linux-x64     (Linux x64)
 *   linux-arm64   (Linux ARM64)
 *   windows-x64   (Windows x64)
 */

import { $ } from "bun";
import * as fs from "node:fs";
import * as path from "node:path";

const BUN_VERSION = "1.3.5"; // Update this to match your preferred version

interface BuildConfig {
  target: string;
  bunTarget: string;
  bunBinaryName: string;
  archiveName: string;
}

const TARGETS: Record<string, BuildConfig> = {
  "darwin-arm64": {
    target: "darwin-arm64",
    bunTarget: "bun-darwin-aarch64",
    bunBinaryName: "bun",
    archiveName: "firecrawl-darwin-arm64",
  },
  "darwin-x64": {
    target: "darwin-x64",
    bunTarget: "bun-darwin-x64",
    bunBinaryName: "bun",
    archiveName: "firecrawl-darwin-x64",
  },
  "linux-x64": {
    target: "linux-x64",
    bunTarget: "bun-linux-x64",
    bunBinaryName: "bun",
    archiveName: "firecrawl-linux-x64",
  },
  "linux-arm64": {
    target: "linux-arm64",
    bunTarget: "bun-linux-aarch64",
    bunBinaryName: "bun",
    archiveName: "firecrawl-linux-arm64",
  },
  "windows-x64": {
    target: "windows-x64",
    bunTarget: "bun-windows-x64",
    bunBinaryName: "bun.exe",
    archiveName: "firecrawl-windows-x64",
  },
};

// Detect current platform
function detectPlatform(): string {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "win32" && arch === "x64") return "windows-x64";

  throw new Error(`Unsupported platform: ${platform}-${arch}`);
}

// Parse CLI arguments
function parseArgs(): { target: string; outputDir: string } {
  const args = process.argv.slice(2);
  let target = detectPlatform();
  let outputDir = "dist/desktop";

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--target" && args[i + 1]) {
      target = args[++i];
    } else if (args[i] === "--output" && args[i + 1]) {
      outputDir = args[++i];
    }
  }

  if (!TARGETS[target]) {
    console.error(`Unknown target: ${target}`);
    console.error(`Available targets: ${Object.keys(TARGETS).join(", ")}`);
    process.exit(1);
  }

  return { target, outputDir };
}

const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  green: "\x1b[32m",
  blue: "\x1b[34m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  dim: "\x1b[2m",
};

function log(message: string) {
  console.log(`${colors.blue}→${colors.reset} ${message}`);
}

function success(message: string) {
  console.log(`${colors.green}✓${colors.reset} ${message}`);
}

function warn(message: string) {
  console.log(`${colors.yellow}!${colors.reset} ${message}`);
}

function error(message: string) {
  console.error(`${colors.red}✗${colors.reset} ${message}`);
}

async function downloadBun(config: BuildConfig, destDir: string): Promise<string> {
  const bunDir = path.join(destDir, "bun");
  fs.mkdirSync(bunDir, { recursive: true });

  const bunPath = path.join(bunDir, config.bunBinaryName);

  // Check if Bun is already downloaded
  if (fs.existsSync(bunPath)) {
    log(`Bun already exists at ${bunPath}`);
    return bunPath;
  }

  log(`Downloading Bun ${BUN_VERSION} for ${config.target}...`);

  const downloadUrl = `https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${config.bunTarget}.zip`;
  const tempArchive = path.join(destDir, `bun-temp.zip`);

  try {
    await $`curl -L -o ${tempArchive} ${downloadUrl}`.quiet();

    // Extract the archive
    const extractDir = path.join(destDir, "bun-extract");
    fs.mkdirSync(extractDir, { recursive: true });

    await $`unzip -o ${tempArchive} -d ${extractDir}`.quiet();

    // Find and move the bun binary
    const extractedBunDir = fs.readdirSync(extractDir).find(f => f.startsWith("bun-"));
    if (extractedBunDir) {
      const extractedBunPath = path.join(extractDir, extractedBunDir, config.bunBinaryName);
      fs.copyFileSync(extractedBunPath, bunPath);
      fs.chmodSync(bunPath, 0o755);
    }

    // Cleanup
    fs.rmSync(tempArchive, { force: true });
    fs.rmSync(extractDir, { recursive: true, force: true });

    success(`Downloaded Bun to ${bunPath}`);
  } catch (e) {
    error(`Failed to download Bun: ${e}`);
    throw e;
  }

  return bunPath;
}

async function copySourceFiles(destDir: string): Promise<void> {
  log("Copying source files...");

  const srcDir = path.join(destDir, "src");

  // Use rsync to copy src directory, excluding test files and unnecessary stuff
  try {
    await $`rsync -a --exclude='*.test.ts' --exclude='*.spec.ts' --exclude='__tests__' --exclude='__mocks__' src/ ${srcDir}/`.quiet();
    success("Copied src/");
  } catch (e) {
    // Fall back to cp if rsync is not available
    warn("rsync not available, using cp");
    await $`cp -r src ${srcDir}`.quiet();
    success("Copied src/");
  }

  // Copy shims directory (needed for native module fallbacks)
  const shimsDir = path.join(destDir, "shims");
  if (fs.existsSync("shims")) {
    await $`cp -r shims ${shimsDir}`.quiet();
    success("Copied shims/");
  }

  // Copy native directory (needed for native module if built)
  const nativeDir = path.join(destDir, "native");
  if (fs.existsSync("native")) {
    try {
      // Copy only essential files from native, not the full Rust source
      fs.mkdirSync(nativeDir, { recursive: true });
      const nativeFiles = ["index.js", "index.d.ts", "package.json"];
      for (const file of nativeFiles) {
        const srcPath = path.join("native", file);
        if (fs.existsSync(srcPath)) {
          fs.copyFileSync(srcPath, path.join(nativeDir, file));
        }
      }
      // Copy any .node files (prebuilt native modules)
      const nodeFiles = fs.readdirSync("native").filter(f => f.endsWith(".node"));
      for (const file of nodeFiles) {
        fs.copyFileSync(path.join("native", file), path.join(nativeDir, file));
      }
      success("Copied native/");
    } catch (e) {
      warn(`Could not copy native directory: ${e}`);
    }
  }
}

function createPackageJson(destDir: string): void {
  log("Creating package.json...");

  // Read the original package.json
  const originalPkg = JSON.parse(fs.readFileSync("package.json", "utf-8"));

  // Create a simplified package.json for the desktop distribution
  const pkg = {
    name: "firecrawl-desktop",
    version: originalPkg.version || "1.0.0",
    description: "Firecrawl Desktop Distribution",
    main: "src/bun-harness.ts",
    scripts: {
      start: "./start.sh",
      "start:bun": "./bun/bun run src/bun-harness.ts",
    },
    dependencies: originalPkg.dependencies,
    private: true,
  };

  fs.writeFileSync(
    path.join(destDir, "package.json"),
    JSON.stringify(pkg, null, 2)
  );

  success("Created package.json");
}

function createLockfile(destDir: string): void {
  // Copy the lockfile if it exists (speeds up bun install significantly)
  const lockfiles = ["bun.lockb", "bun.lock"];
  for (const lockfile of lockfiles) {
    if (fs.existsSync(lockfile)) {
      fs.copyFileSync(lockfile, path.join(destDir, lockfile));
      success(`Copied ${lockfile}`);
      return;
    }
  }
  warn("No lockfile found - bun install will be slower on first run");
}

function createStartupScript(config: BuildConfig, destDir: string): void {
  log("Creating startup scripts...");

  const isWindows = config.target.startsWith("windows");

  // Create Unix startup script
  if (!isWindows) {
    const script = `#!/bin/bash

# Firecrawl Startup Script
# This script is designed to be run by a desktop app or directly from terminal

set -e

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

BUN="./bun/bun"

# Check if bun is executable
if [ ! -x "$BUN" ]; then
    echo "Error: Bun executable not found or not executable at $BUN"
    exit 1
fi

# Check if node_modules exists, if not run bun install
if [ ! -d "node_modules" ]; then
    echo "Installing dependencies (first run)..."
    echo "This may take a few minutes..."
    "$BUN" install --frozen-lockfile 2>/dev/null || "$BUN" install
    echo ""
fi

# Set default environment variables if not already set
export PORT="\${PORT:-3002}"
export REDIS_URL="\${REDIS_URL:-redis://localhost:6379}"

echo "Starting Firecrawl..."
echo "API will be available at http://localhost:\$PORT"
echo ""

# Start the harness which manages all services
exec "$BUN" run src/bun-harness.ts "$@"
`;

    const scriptPath = path.join(destDir, "start.sh");
    fs.writeFileSync(scriptPath, script);
    fs.chmodSync(scriptPath, 0o755);
    success("Created start.sh");
  }

  // Create Windows startup script
  if (isWindows || !isWindows) { // Create both for cross-platform distribution
    const batScript = `@echo off
setlocal enabledelayedexpansion

REM Firecrawl Startup Script for Windows
set SCRIPT_DIR=%~dp0
cd /d "%SCRIPT_DIR%"

set BUN=.\\bun\\bun.exe

REM Check if bun exists
if not exist "%BUN%" (
    echo Error: Bun executable not found at %BUN%
    exit /b 1
)

REM Check if node_modules exists, if not run bun install
if not exist "node_modules" (
    echo Installing dependencies ^(first run^)...
    echo This may take a few minutes...
    "%BUN%" install --frozen-lockfile 2>nul || "%BUN%" install
    echo.
)

REM Set default environment variables if not already set
if not defined PORT set PORT=3002
if not defined REDIS_URL set REDIS_URL=redis://localhost:6379

echo Starting Firecrawl...
echo API will be available at http://localhost:%PORT%
echo.

REM Start the harness which manages all services
"%BUN%" run src\\bun-harness.ts %*

endlocal
`;

    const batPath = path.join(destDir, "start.bat");
    fs.writeFileSync(batPath, batScript);
    success("Created start.bat");
  }

  // Create Unix stop script
  if (!isWindows) {
    const stopScript = `#!/bin/bash

# Firecrawl Stop Script
# Kills all Firecrawl processes and optionally stops Docker containers

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

echo "Stopping Firecrawl..."

# Kill any bun processes running from this directory
pkill -f "$SCRIPT_DIR" 2>/dev/null || true

# Also kill by common process patterns
pkill -f "bun-harness" 2>/dev/null || true
pkill -f "nuq-worker" 2>/dev/null || true
pkill -f "queue-worker" 2>/dev/null || true
pkill -f "extract-worker" 2>/dev/null || true

# Stop Docker containers if requested
if [ "$1" = "--docker" ] || [ "$1" = "-d" ]; then
    echo "Stopping Docker containers..."
    docker stop firecrawl-postgres firecrawl-rabbitmq 2>/dev/null || true
    docker rm firecrawl-postgres firecrawl-rabbitmq 2>/dev/null || true
    echo "Docker containers stopped"
fi

echo "Firecrawl stopped"
`;

    const stopPath = path.join(destDir, "stop.sh");
    fs.writeFileSync(stopPath, stopScript);
    fs.chmodSync(stopPath, 0o755);
    success("Created stop.sh");
  }

  // Create Windows stop script
  if (isWindows || !isWindows) {
    const stopBatScript = `@echo off

REM Firecrawl Stop Script for Windows
echo Stopping Firecrawl...

REM Kill bun processes
taskkill /F /IM bun.exe 2>nul

REM Stop Docker containers if --docker flag is passed
if "%1"=="--docker" (
    echo Stopping Docker containers...
    docker stop firecrawl-postgres firecrawl-rabbitmq 2>nul
    docker rm firecrawl-postgres firecrawl-rabbitmq 2>nul
    echo Docker containers stopped
)

echo Firecrawl stopped
`;

    const stopBatPath = path.join(destDir, "stop.bat");
    fs.writeFileSync(stopBatPath, stopBatScript);
    success("Created stop.bat");
  }
}

function createReadme(destDir: string): void {
  log("Creating README...");

  const readme = `# Firecrawl Desktop Distribution

This is a self-contained distribution of Firecrawl that includes:
- Bun runtime (no need to install Bun separately)
- Firecrawl source code
- All dependencies (installed on first run)

## Requirements

- Docker or Podman (for PostgreSQL and RabbitMQ containers)
- Redis (or the harness will warn you)

## Quick Start

### macOS / Linux
\`\`\`bash
./start.sh
\`\`\`

### Windows
\`\`\`cmd
start.bat
\`\`\`

## What Happens on First Run

1. Dependencies are installed using the bundled Bun runtime (~2-5 minutes)
2. PostgreSQL and RabbitMQ containers are started automatically
3. All Firecrawl services are started

## Environment Variables

- \`PORT\` - API port (default: 3002)
- \`REDIS_URL\` - Redis connection URL (default: redis://localhost:6379)
- \`NUQ_DATABASE_URL\` - PostgreSQL URL (auto-configured if using Docker)
- \`NUQ_RABBITMQ_URL\` - RabbitMQ URL (auto-configured if using Docker)

## API Access

Once started, the API is available at:
- http://localhost:3002 (or your configured PORT)
- API docs: http://localhost:3002/docs (if enabled)

## Stopping

Press Ctrl+C in the terminal. The harness will gracefully shut down all services
and stop the Docker containers.

## Troubleshooting

### "Docker not found"
Install Docker Desktop or Podman. The harness uses Docker to run PostgreSQL and RabbitMQ.

### "Port already in use"
Another process is using port 3002 (or your configured port). Either stop that process
or set a different PORT environment variable.

### Dependencies fail to install
Delete the \`node_modules\` folder and try again. If issues persist, ensure you have
internet connectivity for downloading packages.
`;

  fs.writeFileSync(path.join(destDir, "README.md"), readme);
  success("Created README.md");
}

async function createArchive(config: BuildConfig, destDir: string): Promise<string> {
  log("Creating archive...");

  const archiveName = `${config.archiveName}.zip`;
  const archivePath = path.join(path.dirname(destDir), archiveName);

  // Remove existing archive
  fs.rmSync(archivePath, { force: true });

  // Create zip archive
  const parentDir = path.dirname(destDir);
  const dirName = path.basename(destDir);

  await $`cd ${parentDir} && zip -r ${archiveName} ${dirName}`.quiet();

  success(`Created ${archivePath}`);

  return archivePath;
}

async function main() {
  console.log(`\n${colors.bold}${colors.blue}Firecrawl Desktop Build${colors.reset}\n`);

  const { target, outputDir } = parseArgs();
  const config = TARGETS[target];

  log(`Target: ${config.target}`);
  log(`Output: ${outputDir}`);

  // Clean output directory
  const destDir = path.join(outputDir, config.archiveName);
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  try {
    // Step 1: Download Bun runtime
    await downloadBun(config, destDir);

    // Step 2: Copy source files (TypeScript, not bundled)
    await copySourceFiles(destDir);

    // Step 3: Create package.json with dependencies
    createPackageJson(destDir);

    // Step 4: Copy lockfile for faster installs
    createLockfile(destDir);

    // Step 5: Create startup scripts
    createStartupScript(config, destDir);

    // Step 6: Create README
    createReadme(destDir);

    // Step 7: Create archive
    const archivePath = await createArchive(config, destDir);

    // Show final sizes
    const dirSize = await $`du -sh ${destDir}`.text();
    const zipSize = await $`du -sh ${archivePath}`.text();

    console.log(`\n${colors.bold}${colors.green}Build complete!${colors.reset}`);
    console.log(`\nOutput directory: ${destDir}`);
    console.log(`Directory size: ${dirSize.trim().split('\t')[0]}`);
    console.log(`Archive: ${archivePath}`);
    console.log(`Archive size: ${zipSize.trim().split('\t')[0]}`);
    console.log(`\n${colors.dim}To test locally:${colors.reset}`);
    console.log(`  cd ${destDir}`);
    console.log(`  ./start.sh`);
    console.log(`\n${colors.dim}On first run, it will install dependencies (~2-5 min).${colors.reset}`);

  } catch (e) {
    error(`Build failed: ${e}`);
    process.exit(1);
  }
}

main();
