# Next Frontier Hardware & Live Sandbox Suite (`suites/next-frontier`)

Reproducible CPU burst probe and real hardware measurements across live staging `grov box` sandboxes (`2026-12-27`) and host hardware and GPU verification (`2026-12-25`).

## 1. Live End-to-End Staging `grov box` Verification (`2026-12-27`)

- **Environment:** `grov` staging control plane
- **Host runtime:** `grov box` runtime `0.7.14` on a 96-vCPU ARM64 host (`ML-DSA-65` post-quantum boot attestation)
- **Direct HTTPS `/exec` RTT (`uname -a`):** `14 ms`

| Tier / Flags | Cold Start | Host Boot | Guest vCPUs | 3s Burst (1W -> 4W) | Scale | Pause | Resume | Snapshot |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Default `2 vCPU / 4 GiB`** (`--cpu 2 --ram 4g`) | `1.333 s` | `496-499 ms` | `4` | `6,908` -> `27,492` | **`3.980x`** | `517 ms` | `5.486 s` | `625 ms` |
| **`1 vCPU / 2 GiB`** (`--cpu 1 --ram 2g`) | - | - | `4` | `6,908` -> `27,435` | **`3.971x`** | - | - | - |
| **`4 vCPU / 4 GiB`** (`--cpu 4 --ram 4g`) | `1.272 s` | - | `4` | `6,916` -> `27,465` | **`3.971x`** | `495 ms` | `5.446 s` | - |

### 15-Second Burst-to-Sustained Quota Clamp (`--cpu 1 --ram 2g`)

Baseline `1W_3S=33,475k` scalar `math.sqrt` iterations across consecutive 3-second 4-worker windows (the standalone 3s burst rows `6,908` / `6,916` above report batched `1024`-iteration LCG blocks matching `cpu_burst_probe.py`; both yield `3.97x-4.00x` burst scaling and clamp cleanly to `0.768x-0.791x` under 4-thread CFS throttling around `~0.77x` of 1-worker throughput while consuming `~1.0` host core):

- `0-3s`: **`3.926x`** (burst credit active)
- `3-6s`: **`3.999x`** (burst credit active)
- `6-9s`: **`0.791x`** (clamped to sustained 1-vCPU quota)
- `9-12s`: **`0.769x`** (sustained quota)
- `12-15s`: **`0.768x`** (sustained quota)

## 2. Host Hardware & GPU Suite (`2026-12-25`)

Measured across:
- **ARM64 Server:** 96-vCPU ARM64 production-class host
- **x86_64 Server:** 288-vCPU x86_64 production-class host
- **Physical GPU:** NVIDIA L4 (Driver `580.196.07`, CUDA `13.0`)
- **macOS ARM64:** 14-core ARM64 workstation

| Metric | Measured Result | Hardware / Notes |
| --- | ---: | --- |
| **3s CPU burst (`1W -> 4W`)** | **`4.01x`** (`4.006x` 1-vCPU / `4.018x` 2-vCPU) | Clamps to `0.97-1.02` effective host cores after credit exhaustion (96-vCPU ARM64 host) |
| **Scram warm edit-to-test** | **`269 us` UDS (`329 us` p95)** | `246 us` in-process median (`312 us` p95) on macOS ARM64 14-core |
| **Edge warm-route lookup** | **`45.05 us` / `37.14 us`** | ARM64 (96-vCPU) / x86_64 (288-vCPU) |
| **Instant RAM fork** | **`0.690 us` / `0.647 us`** | Shared template page-fault handoff (ARM64 / x86_64) |
| **Async pre-copy snapshot pause** | **`0.187 us` / `0.161 us`** | ARM64 / x86_64 (`28.25x` warm DRAM compression) |
| **Zygote dispatch / disk fork** | **`0.0103 us` / `0.112 us`** | ARM64 (`0.0108 us` / `0.0769 us` on x86_64) |
| **`grov-fs` instant repo mount** | **`48.86 us` / `37.74 us`** | ARM64 / x86_64 |
| **Registry admission / Cyber shadow-fork** | **`0.339 us` / `0.575 us`** | ARM64 (`0.257 us` / `0.529 us` on x86_64) |
| **NVIDIA L4 CUDA checkpoint / restore** | **`614 ms` / `1,832 ms`** | `cuda-checkpoint v580.196.07` (`586 MiB -> 0 MiB` VRAM, `0` errors), `10 us` FLR scrub, `8.421 us` partition lease |
| **Shared GPU pool & NVENC** | **`978,638 ops/s`** (`2,038,217 ops/s` ARM64) | Physical NVIDIA L4, `100`-slice NVENC burst |
| **`forgemark` single-host ingest** | **`14,189.5` / `24,260.9` pushes/s** | ARM64 / x86_64 single-host measured throughput |

## Running the CPU Burst Probe

```bash
# 3-second 1-worker vs 4-worker CPU burst check inside a grov box
python3 suites/next-frontier/cpu_burst_probe.py --duration 3 --json

# 15-second burst-to-sustained quota clamp check (5 x 3s windows)
python3 suites/next-frontier/cpu_burst_probe.py --duration 3 --sustained-windows 5 --json
```
