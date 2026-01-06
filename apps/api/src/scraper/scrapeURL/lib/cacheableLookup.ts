import CacheableLookup from "cacheable-lookup";
import dns from "dns";

import { config } from "../../../config";

// Detect Bun runtime - cacheable-lookup doesn't work with Bun's globalAgent
const isBun = typeof (globalThis as any).Bun !== 'undefined';

export const cacheableLookup =
  config.SENTRY_ENVIRONMENT === "dev" || isBun
    ? { lookup: dns.lookup, install: () => {} }
    : new CacheableLookup({});
