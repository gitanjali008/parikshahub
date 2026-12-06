const baseUrl = process.env.PARIKSHAHUB_BASE_URL ?? 'http://localhost:3002';
const requests = Number(process.env.LOAD_REQUESTS ?? 200);
const concurrency = Number(process.env.LOAD_CONCURRENCY ?? 20);

async function main() {
const started = Date.now();
let completed = 0;
let failures = 0;

async function one() {
  try {
    const response = await fetch(`${baseUrl}/health`);
    if (!response.ok) failures += 1;
  } catch {
    failures += 1;
  } finally {
    completed += 1;
  }
}

async function worker(count: number) {
  for (let index = 0; index < count; index += 1) {
    await one();
  }
}

const workers = [];
const perWorker = Math.floor(requests / concurrency);
const remainder = requests % concurrency;
for (let index = 0; index < concurrency; index += 1) {
  workers.push(worker(perWorker + (index < remainder ? 1 : 0)));
}
await Promise.all(workers);

const elapsedMs = Date.now() - started;
console.log(JSON.stringify({
  baseUrl,
  requests,
  concurrency,
  completed,
  failures,
  elapsedMs,
  requestsPerSecond: Number((requests / (elapsedMs / 1000)).toFixed(2)),
}, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
