#!/usr/bin/env node
/**
 * Public black-box Git smart-HTTP latency harness (`git ls-remote` + shallow clone).
 * Measures real end-to-end p50/p95/p99 latency from any external machine or CI runner.
 * Zero third-party dependencies (Node.js >= 22 + system `git`).
 *
 * Usage:
 *   node harnesses/git-http-probe.mjs [--repo https://grov.sh/keeta/benchmarks.git] [--runs 5] [--json]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { summarizeSamples } from "./stats.mjs";

export const DEFAULT_GIT_PROBE_REPO = "https://grov.sh/grov/benchmarks.git";
export const FALLBACK_GIT_PROBE_REPO = "https://grov.sh/keeta/benchmarks.git";

function runGitTimed(args, cwd) {
  const t0 = performance.now();
  execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  return performance.now() - t0;
}

/**
 * Probes Git smart-HTTP `ls-remote` and shallow `--depth 1` clone latency.
 *
 * @param {{
 *   repoUrl?: string,
 *   fallbackRepoUrl?: string,
 *   runs?: number,
 *   cloneRuns?: number
 * }} [options]
 */
export function runGitHttpProbe(options = {}) {
  const primaryUrl = options.repoUrl ?? DEFAULT_GIT_PROBE_REPO;
  const fallbackUrl = options.fallbackRepoUrl ?? FALLBACK_GIT_PROBE_REPO;
  const runs = Math.max(1, Number(options.runs ?? 5));
  const cloneRuns = Math.max(1, Number(options.cloneRuns ?? 3));
  const measuredAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  let activeUrl = primaryUrl;
  let primaryAccessible = true;
  let fallbackUsed = false;

  try {
    runGitTimed(["ls-remote", "--heads", primaryUrl], process.cwd());
  } catch {
    primaryAccessible = false;
    if (fallbackUrl && fallbackUrl !== primaryUrl) {
      try {
        runGitTimed(["ls-remote", "--heads", fallbackUrl], process.cwd());
        activeUrl = fallbackUrl;
        fallbackUsed = true;
      } catch {
        return {
          suiteId: "live-git-http-probe",
          measuredAt,
          primaryUrl,
          activeUrl: null,
          primaryAccessible: false,
          fallbackUsed: false,
          ok: false,
          lsRemote: summarizeSamples([]),
          shallowClone: summarizeSamples([]),
        };
      }
    }
  }

  const lsRemoteSamples = [];
  for (let i = 0; i < runs; i += 1) {
    lsRemoteSamples.push(runGitTimed(["ls-remote", "--heads", activeUrl], process.cwd()));
  }

  const cloneSamples = [];
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grov-git-probe-"));
  try {
    for (let i = 0; i < cloneRuns; i += 1) {
      const dest = path.join(tmpRoot, `clone-${i}`);
      cloneSamples.push(runGitTimed(["clone", "--depth", "1", "--quiet", activeUrl, dest], tmpRoot));
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  return {
    suiteId: "live-git-http-probe",
    measuredAt,
    primaryUrl,
    activeUrl,
    primaryAccessible,
    fallbackUsed,
    ok: lsRemoteSamples.length === runs && cloneSamples.length === cloneRuns,
    lsRemote: summarizeSamples(lsRemoteSamples),
    shallowClone: summarizeSamples(cloneSamples),
  };
}

function parseArgs(argv) {
  const opts = {
    repoUrl: DEFAULT_GIT_PROBE_REPO,
    runs: 5,
    cloneRuns: 3,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--repo" && argv[i + 1]) {
      opts.repoUrl = argv[++i];
    } else if (argv[i] === "--runs" && argv[i + 1]) {
      opts.runs = Math.max(1, Number(argv[++i]));
    } else if (argv[i] === "--clone-runs" && argv[i + 1]) {
      opts.cloneRuns = Math.max(1, Number(argv[++i]));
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
  const report = runGitHttpProbe(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[git-probe] Measured at ${report.measuredAt} against ${report.activeUrl ?? "none"}`);
    console.log(
      `  ls-remote (${report.lsRemote.count} runs):     p50=${report.lsRemote.p50Ms}ms p95=${report.lsRemote.p95Ms}ms p99=${report.lsRemote.p99Ms}ms`,
    );
    console.log(
      `  shallow clone (${report.shallowClone.count} runs): p50=${report.shallowClone.p50Ms}ms p95=${report.shallowClone.p95Ms}ms p99=${report.shallowClone.p99Ms}ms`,
    );
  }
  if (!report.ok) process.exit(1);
}
