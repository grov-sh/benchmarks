#!/usr/bin/env node
/**
 * Reproducible local CI verification startup and warm-cache timing harness for `grov ci check`.
 * Zero third-party dependencies (Node.js >= 22).
 *
 * Usage:
 *   node harnesses/ci-startup-probe.mjs [--path .] [--runs 5] [--json]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { summarizeSamples } from "./stats.mjs";

export function runCiStartupProbe(options = {}) {
  const targetPath = path.resolve(options.targetPath ?? ".");
  const runs = Math.max(1, Number(options.runs ?? 5));
  const grovBin = options.grovBin ?? process.env.GROV_BIN ?? "grov";
  const measuredAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  let version = null;
  try {
    version = execFileSync(grovBin, ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    }).trim();
  } catch {
    return {
      suiteId: "live-ci-startup-probe",
      measuredAt,
      status: "grov_cli_not_installed",
      installCommand: "curl -fsSL https://get.grov.sh | sh",
      targetPath,
    };
  }

  const coldSamples = [];
  const warmSamples = [];
  const warmCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "grov-ci-warm-"));

  try {
    for (let i = 0; i < runs; i += 1) {
      const coldCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "grov-ci-cold-"));
      try {
        const t0 = performance.now();
        execFileSync(grovBin, ["ci", "check", "--path", targetPath, "--fast"], {
          env: { ...process.env, GROV_CACHE_DIR: coldCacheDir },
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 120_000,
        });
        coldSamples.push(performance.now() - t0);
      } finally {
        fs.rmSync(coldCacheDir, { recursive: true, force: true });
      }
    }

    // Prime warm cache once, then measure N warm runs.
    execFileSync(grovBin, ["ci", "check", "--path", targetPath, "--fast"], {
      env: { ...process.env, GROV_CACHE_DIR: warmCacheDir },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now();
      execFileSync(grovBin, ["ci", "check", "--path", targetPath, "--fast"], {
        env: { ...process.env, GROV_CACHE_DIR: warmCacheDir },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000,
      });
      warmSamples.push(performance.now() - t0);
    }
  } finally {
    fs.rmSync(warmCacheDir, { recursive: true, force: true });
  }

  return {
    suiteId: "live-ci-startup-probe",
    measuredAt,
    status: "measured",
    grovVersion: version,
    platform: `${process.platform}/${process.arch}`,
    runs,
    cold: summarizeSamples(coldSamples),
    warm: summarizeSamples(warmSamples),
  };
}

function parseArgs(argv) {
  const opts = { targetPath: ".", runs: 5, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--path" && argv[i + 1]) {
      opts.targetPath = argv[++i];
    } else if (argv[i] === "--runs" && argv[i + 1]) {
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
  const report = runCiStartupProbe(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.status !== "measured") {
    console.log(`[ci-probe] SKIPPED: grov CLI not installed (${report.installCommand})`);
  } else {
    console.log(`[ci-probe] ${report.grovVersion} on ${report.platform} (${report.runs} runs)`);
    console.log(`  cold: p50=${report.cold.p50Ms}ms p95=${report.cold.p95Ms}ms p99=${report.cold.p99Ms}ms`);
    console.log(`  warm: p50=${report.warm.p50Ms}ms p95=${report.warm.p95Ms}ms p99=${report.warm.p99Ms}ms`);
  }
}
