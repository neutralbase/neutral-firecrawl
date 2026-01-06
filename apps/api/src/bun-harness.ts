import { config } from "./config";
import { spawn, type Subprocess, $ } from "bun";
import * as net from "net";

const childProcesses = new Set<Subprocess>();
let shuttingDown = false;

// Check for --skip-docker flag (used when pixi manages PostgreSQL/RabbitMQ/Redis)
const SKIP_DOCKER = process.argv.includes("--skip-docker");

// Container tracking
let postgresContainer: string | null = null;
let rabbitmqContainer: string | null = null;

const PORT = config.PORT;
const WORKER_PORT = config.WORKER_PORT;
const EXTRACT_WORKER_PORT = config.EXTRACT_WORKER_PORT;
const NUQ_WORKER_START_PORT = config.NUQ_WORKER_START_PORT;
const NUQ_WORKER_COUNT = config.NUQ_WORKER_COUNT;
const NUQ_PREFETCH_WORKER_PORT = NUQ_WORKER_START_PORT + NUQ_WORKER_COUNT;

// PostgreSQL config
const POSTGRES_USER = config.POSTGRES_USER || "postgres";
const POSTGRES_PASSWORD = config.POSTGRES_PASSWORD || "postgres";
const POSTGRES_DB = config.POSTGRES_DB || "firecrawl";
const POSTGRES_PORT = 5432;

const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
  white: "\x1b[37m",
};

const processGroupColors: Record<string, string> = {
  api: colors.green,
  worker: colors.blue,
  extract: colors.magenta,
  nuq: colors.cyan,
  index: colors.yellow,
  docker: colors.blue,
};

function getProcessGroup(name: string): string {
  let group = name;
  if (name.includes("@")) group = name.split("@")[0];
  if (name.includes("-")) group = name.split("-")[0];
  return group;
}

function getProcessColor(name: string): string {
  const group = getProcessGroup(name);
  return processGroupColors[group] || colors.gray;
}

const logger = {
  section(message: string) {
    console.log(
      `\n${colors.bold}${colors.blue}── ${message} ──${colors.reset}\n`,
    );
  },
  info(message: string) {
    console.log(`${colors.blue}ℹ${colors.reset} ${message}`);
  },
  success(message: string) {
    console.log(`${colors.green}✓${colors.reset} ${message}`);
  },
  warn(message: string) {
    console.log(`${colors.yellow}!${colors.reset} ${message}`);
  },
  error(message: string, error?: any) {
    if (error) {
      console.error(`${colors.red}✗${colors.reset} ${message}`, error);
    } else {
      console.error(`${colors.red}✗${colors.reset} ${message}`);
    }
  },
  processStart(name: string, cmd: string) {
    const color = getProcessColor(name);
    console.log(
      `${color}>${colors.reset} ${color}${colors.bold}${name.padEnd(14)}${colors.reset} ${colors.dim}${cmd}${colors.reset}`,
    );
  },
};

function waitForPort(
  port: number,
  host: string,
  timeoutMs: number = 30000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let retryTimer: Timer | null = null;
    let socket: net.Socket | null = null;

    const done = (err?: Error) => {
      if (settled) return;
      settled = true;

      if (retryTimer) clearTimeout(retryTimer);
      if (socket) socket.destroy();
      if (overallTimer) clearTimeout(overallTimer);

      err ? reject(err) : resolve();
    };

    const overallTimer = setTimeout(
      () => done(new Error(`Port ${port} did not become available within ${timeoutMs}ms`)),
      timeoutMs,
    );

    const check = () => {
      if (settled) return;
      socket = new net.Socket();
      const retry = () => {
        socket?.destroy();
        if (!settled) retryTimer = setTimeout(check, 250);
      };
      socket.once("error", retry);
      socket.setTimeout(1000, retry);
      socket.connect(port, host, () => done());
    };

    check();
  });
}

async function detectContainerRuntime(): Promise<string | null> {
  for (const runtime of ["docker", "podman"]) {
    try {
      const result = await $`${runtime} --version`.quiet();
      if (result.exitCode === 0) return runtime;
    } catch {
      // Runtime not available
    }
  }
  return null;
}

async function stopAndRemoveContainer(runtime: string, containerName: string): Promise<void> {
  try {
    await $`${runtime} stop ${containerName}`.quiet();
  } catch {
    // Container might not be running
  }
  try {
    await $`${runtime} rm -f ${containerName}`.quiet();
  } catch {
    // Container might not exist
  }
}

async function setupPostgres(): Promise<void> {
  // Skip if NUQ_DATABASE_URL is already set
  if (config.NUQ_DATABASE_URL) {
    logger.info("NUQ_DATABASE_URL is set, skipping PostgreSQL container");
    return;
  }

  logger.section("Setting up PostgreSQL");

  const runtime = await detectContainerRuntime();
  if (!runtime) {
    logger.warn("Docker/Podman not found. NUQ workers will fail without PostgreSQL.");
    logger.warn("Set NUQ_DATABASE_URL manually or install Docker/Podman.");
    return;
  }

  logger.info(`Using container runtime: ${runtime}`);

  const containerName = "firecrawl-bun-postgres";
  postgresContainer = containerName;

  // Stop any existing container
  await stopAndRemoveContainer(runtime, containerName);

  // Start PostgreSQL container
  logger.processStart("docker", `${runtime} run postgres:15`);

  try {
    await $`${runtime} run -d --name ${containerName} -p ${POSTGRES_PORT}:5432 -e POSTGRES_USER=${POSTGRES_USER} -e POSTGRES_PASSWORD=${POSTGRES_PASSWORD} -e POSTGRES_DB=${POSTGRES_DB} postgres:15`.quiet();
  } catch (error) {
    logger.error("Failed to start PostgreSQL container", error);
    return;
  }

  // Wait for PostgreSQL to be ready
  logger.info("Waiting for PostgreSQL to be ready...");

  const maxRetries = 30;
  for (let i = 0; i < maxRetries; i++) {
    try {
      await waitForPort(POSTGRES_PORT, "localhost", 2000);
      // Additional check - try to connect
      const { Client } = await import("pg");
      const client = new Client({
        host: "localhost",
        port: POSTGRES_PORT,
        user: POSTGRES_USER,
        password: POSTGRES_PASSWORD,
        database: POSTGRES_DB,
        connectionTimeoutMillis: 2000,
      });
      await client.connect();
      await client.query("SELECT 1");
      await client.end();

      logger.success("PostgreSQL is ready");

      // Set environment variables
      const dbUrl = `postgresql://${encodeURIComponent(POSTGRES_USER)}:${encodeURIComponent(POSTGRES_PASSWORD)}@localhost:${POSTGRES_PORT}/${encodeURIComponent(POSTGRES_DB)}`;
      process.env.NUQ_DATABASE_URL = dbUrl;
      process.env.NUQ_DATABASE_URL_LISTEN = dbUrl;

      return;
    } catch {
      await Bun.sleep(1000);
    }
  }

  logger.error("PostgreSQL did not become ready in time");
}

async function setupRabbitMQ(): Promise<void> {
  // Skip if NUQ_RABBITMQ_URL is already set
  if (config.NUQ_RABBITMQ_URL) {
    logger.info("NUQ_RABBITMQ_URL is set, skipping RabbitMQ container");
    return;
  }

  logger.section("Setting up RabbitMQ");

  const runtime = await detectContainerRuntime();
  if (!runtime) {
    logger.warn("Docker/Podman not found. Extract worker will fail without RabbitMQ.");
    return;
  }

  const containerName = "firecrawl-bun-rabbitmq";
  rabbitmqContainer = containerName;

  // Stop any existing container
  await stopAndRemoveContainer(runtime, containerName);

  // Start RabbitMQ container
  logger.processStart("docker", `${runtime} run rabbitmq:3-management`);

  try {
    await $`${runtime} run -d --name ${containerName} -p 5672:5672 -p 15672:15672 rabbitmq:3-management`.quiet();
  } catch (error) {
    logger.error("Failed to start RabbitMQ container", error);
    return;
  }

  // Wait for RabbitMQ to be ready
  logger.info("Waiting for RabbitMQ to be ready...");

  const maxRetries = 30;
  for (let i = 0; i < maxRetries; i++) {
    try {
      await waitForPort(5672, "localhost", 2000);

      // Additional check - try to connect
      const amqp = await import("amqplib");
      const connection = await amqp.connect("amqp://localhost:5672", { timeout: 2000 });
      await connection.close();

      logger.success("RabbitMQ is ready");

      // Set environment variable
      process.env.NUQ_RABBITMQ_URL = "amqp://localhost:5672";

      return;
    } catch {
      await Bun.sleep(1000);
    }
  }

  logger.error("RabbitMQ did not become ready in time");
}

interface ProcessResult {
  name: string;
  process: Subprocess;
}

// Detect if we're running from bundled JS or TypeScript source
// Use process.argv[1] which works in both ESM and CJS contexts
const SCRIPT_PATH = process.argv[1] || __filename;
const SCRIPT_DIR = SCRIPT_PATH.substring(0, SCRIPT_PATH.lastIndexOf("/"));
const IS_BUNDLED = SCRIPT_PATH.endsWith(".js") && !SCRIPT_PATH.includes("node_modules");

// Find the Bun executable - use bundled one if available, otherwise use system bun
function getBunPath(): string {
  if (IS_BUNDLED) {
    // When bundled, check for bun in ../bun/ relative to src/
    const bundledBunPath = `${SCRIPT_DIR}/../bun/bun`;
    try {
      if (Bun.file(bundledBunPath).size > 0) {
        return bundledBunPath;
      }
    } catch {
      // File doesn't exist, use system bun
    }
  }
  return "bun";
}

// Resolve file path - use .js extension when bundled
function resolveFile(file: string): string {
  if (IS_BUNDLED) {
    // When bundled, files are in the same directory as the harness
    // and have .js extension instead of .ts
    const baseName = file.replace(/^src\//, "").replace(/\.ts$/, ".js");
    // For nested paths like src/services/worker/nuq-worker.ts -> nuq-worker.js
    const fileName = baseName.split("/").pop()!;
    return `${SCRIPT_DIR}/${fileName}`;
  }
  return file;
}

function startBunProcess(
  name: string,
  file: string,
  env: Record<string, string> = {},
): ProcessResult {
  const bunPath = getBunPath();
  const resolvedFile = resolveFile(file);

  logger.processStart(name, `${bunPath} run ${resolvedFile}`);

  const proc = spawn({
    cmd: [bunPath, "run", resolvedFile],
    env: { ...process.env, ...env },
    stdout: "inherit",
    stderr: "inherit",
  });

  childProcesses.add(proc);

  return { name, process: proc };
}

interface Services {
  api: ProcessResult;
  worker: ProcessResult;
  extractWorker: ProcessResult;
  nuqWorkers: ProcessResult[];
  nuqPrefetchWorker: ProcessResult;
  indexWorker?: ProcessResult;
}

async function startServices(): Promise<Services> {
  logger.section("Starting services with Bun");

  const api = startBunProcess("api", "src/index.ts", {
    NUQ_POD_NAME: "api",
  });

  const worker = startBunProcess("worker", "src/services/queue-worker.ts", {
    NUQ_POD_NAME: "worker",
    WORKER_PORT: String(WORKER_PORT),
  });

  const extractWorker = startBunProcess("extract-worker", "src/services/extract-worker.ts", {
    NUQ_POD_NAME: "extract-worker",
    EXTRACT_WORKER_PORT: String(EXTRACT_WORKER_PORT),
  });

  const nuqWorkers = Array.from({ length: NUQ_WORKER_COUNT }, (_, i) =>
    startBunProcess(`nuq-worker-${i}`, "src/services/worker/nuq-worker.ts", {
      NUQ_WORKER_PORT: String(NUQ_WORKER_START_PORT + i),
      NUQ_POD_NAME: `nuq-worker-${i}`,
    }),
  );

  const nuqPrefetchWorker = startBunProcess(
    "nuq-prefetch-worker",
    "src/services/worker/nuq-prefetch-worker.ts",
    {
      NUQ_PREFETCH_WORKER_PORT: String(NUQ_PREFETCH_WORKER_PORT),
      NUQ_POD_NAME: "nuq-prefetch-worker-0",
      NUQ_PREFETCH_REPLICAS: String(1),
    },
  );

  const indexWorker = config.USE_DB_AUTHENTICATION
    ? startBunProcess("index-worker", "src/services/indexing/index-worker.ts", {
        NUQ_POD_NAME: "index-worker",
      })
    : undefined;

  return {
    api,
    worker,
    extractWorker,
    nuqWorkers,
    nuqPrefetchWorker,
    indexWorker,
  };
}

async function gracefulShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.section("Shutting down");

  // Kill all child processes
  for (const proc of childProcesses) {
    try {
      proc.kill();
    } catch (e) {
      // Process may already be dead
    }
  }

  // Stop containers
  const runtime = await detectContainerRuntime();
  if (runtime) {
    if (postgresContainer) {
      logger.info("Stopping PostgreSQL container...");
      await stopAndRemoveContainer(runtime, postgresContainer);
    }
    if (rabbitmqContainer) {
      logger.info("Stopping RabbitMQ container...");
      await stopAndRemoveContainer(runtime, rabbitmqContainer);
    }
  }

  logger.success("All processes terminated");
}

async function main() {
  process.on("SIGINT", gracefulShutdown);
  process.on("SIGTERM", gracefulShutdown);

  try {
    // Setup infrastructure (skip if using pixi-managed services)
    if (!SKIP_DOCKER) {
      await setupPostgres();
      await setupRabbitMQ();
    } else {
      logger.info("Skipping Docker setup (--skip-docker flag set)");
      logger.info("Assuming PostgreSQL, RabbitMQ, and Redis are already running");
    }

    // Start services
    const services = await startServices();

    logger.info(`Waiting for API on localhost:${PORT}`);
    await waitForPort(Number(PORT), "localhost");

    logger.success("All services started. Press Ctrl+C to stop");

    // Keep the process alive
    await new Promise<void>((resolve) => {
      process.on("SIGINT", resolve);
      process.on("SIGTERM", resolve);
    });
  } catch (error: any) {
    logger.error("Fatal error occurred");
    console.error(error?.stack || error?.message || error);
    process.exit(1);
  } finally {
    await gracefulShutdown();
    logger.info("Goodbye!");
    process.exit(0);
  }
}

main().catch(async (error) => {
  logger.error("Fatal error in main");
  console.error(error?.stack || error?.message || error);
  await gracefulShutdown();
  process.exit(1);
});
