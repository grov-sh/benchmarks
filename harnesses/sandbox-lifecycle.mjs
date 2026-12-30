#!/usr/bin/env node
/**
 * Live grov box sandbox lifecycle latency harness against the public Boxes API
 * (`https://api.grov.sh/v1/boxes`, backwards-compatible alias `/grov/v1/boxes`;
 * OpenAPI at `https://api.grov.sh/openapi/boxes.json`).
 *
 * Measures:
 *   1. Box cold start (`POST /v1/boxes`)
 *   2. In-box command exec RTT (`POST /v1/boxes/{id}/exec` x N)
 *   3. Box teardown (`DELETE /v1/boxes/{id}`)
 *
 * Usage:
 *   GROV_API_KEY="grov_sk_..." node harnesses/sandbox-lifecycle.mjs [--exec-runs 10] [--json]
 */
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { summarizeSamples } from "./stats.mjs";

export const DEFAULT_BOXES_API_BASE = "https://api.grov.sh/v1/boxes";

async function apiJson(url, opts, fetchImpl = globalThis.fetch) {
  const t0 = performance.now();
  const res = await fetchImpl(url, opts);
  const text = await res.text();
  const elapsedMs = performance.now() - t0;
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${opts.method ?? "GET"} ${url}: ${text.slice(0, 200)}`);
  }
  return { status: res.status, json, elapsedMs };
}

/**
 * Runs a live sandbox lifecycle benchmark when `apiKey` is provided.
 *
 * @param {{
 *   apiBase?: string,
 *   apiKey?: string,
 *   execRuns?: number,
 *   fetchImpl?: typeof globalThis.fetch
 * }} [options]
 */
export async function runSandboxLifecycleHarness(options = {}) {
  const apiBase = (options.apiBase ?? process.env.GROV_BOXES_API_URL ?? DEFAULT_BOXES_API_BASE).replace(
    /\/+$/,
    "",
  );
  const apiKey = options.apiKey ?? process.env.GROV_API_KEY;
  const execRuns = Math.max(1, Number(options.execRuns ?? 10));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const measuredAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  if (!apiKey) {
    return {
      suiteId: "live-sandbox-lifecycle",
      measuredAt,
      status: "requires_api_key",
      apiBase,
      note: "Set GROV_API_KEY (from https://grov.sh/settings/account) to run live sandbox create/exec/delete probes against /v1/boxes.",
    };
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": "grov-sh-benchmarks-witness/1.0",
  };

  let boxId = null;
  try {
    const created = await apiJson(
      apiBase,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ tier: "nano" }),
      },
      fetchImpl,
    );
    boxId = created.json?.id ?? created.json?.box?.id ?? null;
    if (!boxId) {
      throw new Error("Create box response did not include box id");
    }

    const execSamples = [];
    for (let i = 0; i < execRuns; i += 1) {
      const execRes = await apiJson(
        `${apiBase}/${encodeURIComponent(boxId)}/exec`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ command: ["true"] }),
        },
        fetchImpl,
      );
      execSamples.push(execRes.elapsedMs);
    }

    const deleted = await apiJson(
      `${apiBase}/${encodeURIComponent(boxId)}`,
      { method: "DELETE", headers },
      fetchImpl,
    );
    boxId = null;

    return {
      suiteId: "live-sandbox-lifecycle",
      measuredAt,
      status: "measured",
      apiBase,
      tier: "nano",
      coldStartWallMs: Number(created.elapsedMs.toFixed(2)),
      execRtt: summarizeSamples(execSamples),
      deleteWallMs: Number(deleted.elapsedMs.toFixed(2)),
    };
  } finally {
    if (boxId) {
      await fetchImpl(`${apiBase}/${encodeURIComponent(boxId)}`, {
        method: "DELETE",
        headers,
      }).catch(() => {});
    }
  }
}

function parseArgs(argv) {
  const opts = { execRuns: 10, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--exec-runs" && argv[i + 1]) {
      opts.execRuns = Math.max(1, Number(argv[++i]));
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
  runSandboxLifecycleHarness(opts)
    .then((report) => {
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else if (report.status === "requires_api_key") {
        console.log(`[sandbox-harness] SKIPPED: ${report.note}`);
      } else {
        console.log(`[sandbox-harness] Measured at ${report.measuredAt} (tier=${report.tier})`);
        console.log(`  cold start:  ${report.coldStartWallMs} ms`);
        console.log(
          `  exec RTT:    p50=${report.execRtt.p50Ms}ms p95=${report.execRtt.p95Ms}ms p99=${report.execRtt.p99Ms}ms (n=${report.execRtt.count})`,
        );
        console.log("  teardown wall: " + String(report.deleteWallMs) + " ms");
      }
    })
    .catch((err) => {
      console.error(`[sandbox-harness] FAILED: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
