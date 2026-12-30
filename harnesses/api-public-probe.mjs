#!/usr/bin/env node
/**
 * Public black-box HTTP endpoint availability and latency probe for grov.
 * Requires zero API keys and zero third-party dependencies (Node.js >= 22).
 *
 * Usage:
 *   node harnesses/api-public-probe.mjs [--runs 5] [--json]
 */
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { summarizeSamples } from "./stats.mjs";

export const DEFAULT_PUBLIC_TARGETS = Object.freeze([
  {
    id: "benchmarks-json-feed",
    label: "grov.sh/benchmarks/latest.json",
    url: "https://grov.sh/benchmarks/latest.json",
    expectJson: true,
    required: true,
  },
  {
    id: "benchmarks-public-repo",
    label: "grov.sh/grov/benchmarks",
    url: "https://grov.sh/grov/benchmarks",
    expectJson: false,
    required: true,
  },
  {
    id: "boxes-openapi-schema",
    label: "api.grov.sh/openapi/boxes.json",
    url: "https://api.grov.sh/openapi/boxes.json",
    expectJson: true,
    required: true,
  },
  {
    id: "benchmarks-api-latest-v1",
    label: "api.grov.sh/v1/benchmarks/latest",
    url: "https://api.grov.sh/v1/benchmarks/latest",
    expectJson: true,
    required: false,
  },
  {
    id: "benchmarks-api-latest-compat",
    label: "api.grov.sh/grov/v1/benchmarks/latest",
    url: "https://api.grov.sh/grov/v1/benchmarks/latest",
    expectJson: true,
    required: false,
  },
]);

/**
 * Probes a single public URL `runs` times and records HTTP status + p50/p95/p99 RTT.
 *
 * @param {{
 *   target: { id: string, label: string, url: string, expectJson?: boolean, required?: boolean },
 *   runs?: number,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof globalThis.fetch
 * }} params
 */
export async function probeEndpoint(params) {
  const runs = Math.max(1, Number(params.runs ?? 5));
  const timeoutMs = Math.max(1_000, Number(params.timeoutMs ?? 15_000));
  const fetchImpl = params.fetchImpl ?? globalThis.fetch;
  const { target } = params;

  const samplesMs = [];
  let lastStatus = null;
  let contentBytes = 0;
  let okCount = 0;
  let validJsonCount = 0;
  let lastError = null;

  for (let i = 0; i < runs; i += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    try {
      const res = await fetchImpl(target.url, {
        method: "GET",
        headers: {
          Accept: target.expectJson ? "application/json" : "text/html,application/json,*/*",
          "User-Agent": "grov-sh-benchmarks-witness/1.0",
        },
        signal: controller.signal,
      });
      const body = await res.text();
      const elapsedMs = performance.now() - t0;
      lastStatus = res.status;
      contentBytes = Buffer.byteLength(body, "utf8");
      if (res.ok) {
        okCount += 1;
        samplesMs.push(elapsedMs);
        if (target.expectJson) {
          try {
            JSON.parse(body);
            validJsonCount += 1;
          } catch {
            lastError = "invalid_json";
          }
        }
      } else {
        lastError = `http_${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    id: target.id,
    label: target.label,
    url: target.url,
    required: Boolean(target.required),
    runs,
    okRuns: okCount,
    httpStatus: lastStatus,
    contentBytes,
    jsonValid: target.expectJson ? validJsonCount === runs && okCount === runs : null,
    latency: summarizeSamples(samplesMs),
    ...(lastError ? { lastError } : {}),
  };
}

/**
 * Runs the public endpoint probe suite across all targets.
 *
 * @param {{
 *   targets?: ReadonlyArray<{ id: string, label: string, url: string, expectJson?: boolean, required?: boolean }>,
 *   runs?: number,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof globalThis.fetch
 * }} [options]
 */
export async function runPublicApiProbes(options = {}) {
  const targets = options.targets ?? DEFAULT_PUBLIC_TARGETS;
  const runs = Math.max(1, Number(options.runs ?? 5));
  const measuredAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const results = [];

  for (const target of targets) {
    results.push(
      await probeEndpoint({
        target,
        runs,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.fetchImpl,
      }),
    );
  }

  const requiredFailures = results.filter((r) => r.required && r.okRuns === 0);
  return {
    suiteId: "live-public-api-probes",
    measuredAt,
    runsPerTarget: runs,
    ok: requiredFailures.length === 0,
    targets: results,
  };
}

function parseArgs(argv) {
  const opts = { runs: 5, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--runs" && argv[i + 1]) {
      opts.runs = Math.max(1, Number(argv[++i]));
    } else if (argv[i] === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const opts = parseArgs(process.argv.slice(2));
  runPublicApiProbes({ runs: opts.runs })
    .then((report) => {
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`[api-probe] Measured at ${report.measuredAt} (${report.runsPerTarget} runs/target)`);
        for (const t of report.targets) {
          console.log(
            `  - ${t.label}: HTTP ${t.httpStatus ?? "err"} (${t.okRuns}/${t.runs} ok) p50=${t.latency.p50Ms ?? "n/a"}ms p95=${t.latency.p95Ms ?? "n/a"}ms p99=${t.latency.p99Ms ?? "n/a"}ms`,
          );
        }
      }
      if (!report.ok) process.exit(1);
    })
    .catch((err) => {
      console.error(`[api-probe] FAILED: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
