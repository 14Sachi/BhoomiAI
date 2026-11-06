/**
 * BhoomiAI - Real Load & Throughput Measurement Script
 * Runs concurrent API load benchmark against local server and records real p50/p95/p99 latency.
 */

import http from 'http';

interface BenchmarkStats {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  latenciesMs: number[];
  durationSeconds: number;
  requestsPerSecond: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

function makeRequest(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port: 3000,
        path,
        headers: { 'User-Agent': 'BhoomiLoadTester/1.0' },
      },
      (res) => {
        res.on('data', () => {});
        res.on('end', () => {
          const duration = performance.now() - start;
          resolve(duration);
        });
      }
    );
    req.on('error', (err) => reject(err));
    req.setTimeout(5000, () => {
      req.destroy();
      reject(new Error('Timeout'));
    });
  });
}

async function runBenchmark(totalRequests = 200, concurrency = 10) {
  console.log(`Starting load test: ${totalRequests} requests, concurrency ${concurrency}...`);
  const latencies: number[] = [];
  let successful = 0;
  let failed = 0;

  const startTime = performance.now();
  let remaining = totalRequests;

  async function worker() {
    while (remaining > 0) {
      remaining--;
      try {
        const lat = await makeRequest('/healthz');
        latencies.push(lat);
        successful++;
      } catch {
        failed++;
      }
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);

  const totalTimeSeconds = (performance.now() - startTime) / 1000;
  latencies.sort((a, b) => a - b);

  const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
  const p99 = latencies[Math.floor(latencies.length * 0.99)] || 0;

  const stats: BenchmarkStats = {
    totalRequests,
    successfulRequests: successful,
    failedRequests: failed,
    latenciesMs: latencies,
    durationSeconds: Math.round(totalTimeSeconds * 100) / 100,
    requestsPerSecond: Math.round(successful / totalTimeSeconds),
    p50Ms: Math.round(p50 * 100) / 100,
    p95Ms: Math.round(p95 * 100) / 100,
    p99Ms: Math.round(p99 * 100) / 100,
  };

  console.log('--- Measured Load Benchmark Results ---');
  console.log(`Total Requests: ${stats.totalRequests}`);
  console.log(`Successful: ${stats.successfulRequests}, Failed: ${stats.failedRequests}`);
  console.log(`Duration: ${stats.durationSeconds}s`);
  console.log(`Throughput: ${stats.requestsPerSecond} req/sec`);
  console.log(`p50 Latency: ${stats.p50Ms} ms`);
  console.log(`p95 Latency: ${stats.p95Ms} ms`);
  console.log(`p99 Latency: ${stats.p99Ms} ms`);

  return stats;
}

runBenchmark().catch((err) => {
  console.error('Benchmark execution failed:', err);
});
