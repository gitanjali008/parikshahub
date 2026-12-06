const args = process.argv.slice(2);
const scenarioArg = args.find((arg) => arg.startsWith('--scenarios='));
const seedArg = args.find((arg) => arg.startsWith('--seed='));

const seed = seedArg ? seedArg.split('=')[1] : '20261206';
const scenarios = scenarioArg
  ? scenarioArg.split('=')[1].split(',').map((value) => value.trim())
  : ['1', '2', '3', '4', '5', '6', '7', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18'];

process.env.PARIKSHAHUB_SEED = seed;

async function main() {
console.log(`Scenario runner seed=${seed}`);
console.log(`Scenarios=${scenarios.join(',')}`);

const services = [
  ['payment', 'http://localhost:3001/health'],
  ['exam', 'http://localhost:3002/health'],
  ['notifications', 'http://localhost:3003/health'],
] as const;

for (const [name, url] of services) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    console.log(`PASS service:${name}`);
  } catch (error) {
    console.error(`FAIL service:${name}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const paymentScenarios = new Set(['1', '9']);
const examScenarios = new Set(['2', '3', '4', '5', '6', '7', '10', '11', '12', '14', '15', '16', '18']);
const notificationScenarios = new Set(['13', '17']);

const runWorkspaceTest = async (workspace: string) => {
  const { spawn } = await import('node:child_process');
  await new Promise<void>((resolve, reject) => {
    const npmCommand = process.platform === 'win32' ? 'cmd.exe' : 'npm';
    const npmArgs = process.platform === 'win32'
      ? ['/d', '/s', '/c', `npm run test --workspace=${workspace}`]
      : ['run', 'test', `--workspace=${workspace}`];
    const child = spawn(npmCommand, npmArgs, {
      stdio: 'inherit',
      env: { ...process.env, PARIKSHAHUB_SEED: seed },
    });
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`${workspace} tests failed`)));
  });
};

if (scenarios.some((scenario) => paymentScenarios.has(scenario))) {
  await runWorkspaceTest('@parikshahub/payment');
}
if (scenarios.some((scenario) => examScenarios.has(scenario))) {
  await runWorkspaceTest('@parikshahub/exam');
}
if (scenarios.some((scenario) => notificationScenarios.has(scenario))) {
  await runWorkspaceTest('@parikshahub/notifications');
}

console.log('PASS scenario runner');
}

main().catch((error) => {
  console.error(`FAIL scenario runner: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
