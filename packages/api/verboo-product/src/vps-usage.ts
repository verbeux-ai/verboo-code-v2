/** What a customer server is using, read by one command inside the customer's environment. */
import { z } from 'zod'
import type { ServerCommand, ServerRun, ServerUsageResult } from './types.ts'

/** Time for the whole reading. It measures for one second, and the next one comes soon. */
export const USAGE_MS = 10_000

const MARK = 'verboo-usage '

/**
 * Reads the limits and counters that the kernel keeps for this environment, so the program that manages the server stays out.
 * The answer is one marked line, because the profile of the customer's shell can write to the same output.
 */
const script = String.raw`cd /sys/fs/cgroup || exit 1
field() { local name value; while read -r name value; do [[ $name == "$2" ]] && printf %s "$value" && return; done < "$1"; }
cpu=$(field cpu.stat usage_usec) at=${'$'}{EPOCHREALTIME//[^0-9]/}
sleep 1
cpu=$(($(field cpu.stat usage_usec) - cpu)) at=$((${'$'}{EPOCHREALTIME//[^0-9]/} - at))
# Files kept in memory while nothing else needs the space are not in use.
memory=$(($(<memory.current) - $(field memory.stat file) + $(field memory.stat shmem) - $(field memory.stat slab_reclaimable)))
read -r used free < <(df -B1 --output=used,avail / | tail -n 1)
printf '${MARK}[%s,%s,%s,%s,%s,%s,%s]\n' "$cpu" "$at" "$(nproc)" "$memory" "$(<memory.max)" "$used" "$free"`

/** The reading as a command. */
export const usageCommand: ServerCommand = { command: script, directory: '/', timeoutSeconds: 5 }

const amount = z.number().nonnegative()
const total = z.number().positive()
/** Processor time and elapsed time in microseconds, processors, then bytes. Rounding can put memory in use below zero. */
const reading = z.tuple([amount, total, total, z.number(), total, amount, amount])

/**
 * Read the answer of the command. The customer controls the environment, so the numbers are checked and limited.
 * @param run - finished command.
 * @returns processor share, memory and disk, or that the reading did not work.
 */
export function serverUsage(run: ServerRun): ServerUsageResult {
  const line = run.stdout.split('\n').findLast(text => text.startsWith(MARK))
  if (run.exitCode !== 0 || line === undefined) return { ok: false, code: 'command_not_run' }
  try {
    const [spent, elapsed, cores, memory, memoryLimit, used, free] = reading.parse(JSON.parse(line.slice(MARK.length)))
    return { ok: true, data: {
      cpu: { percent: Math.min(100, spent / elapsed / cores * 100), cores },
      memory: { usedBytes: Math.min(memoryLimit, Math.max(0, memory)), totalBytes: memoryLimit },
      disk: { usedBytes: used, totalBytes: used + free },
    } }
  } catch (_malformed) {
    return { ok: false, code: 'command_not_run' }
  }
}
