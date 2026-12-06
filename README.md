# ParikshaHub

ParikshaHub is a take-home assessment implementation for an exam platform, with Node/TypeScript services, PostgreSQL-backed invariants, React/Vite operations UI, and a live scenario runner.

## Run locally

Prerequisites: Docker with Compose and Node.js 24 or newer.

Backend images install dependencies from the lockfile with `npm ci`; services run using Node 24's built-in TypeScript stripping, avoiding partially installed runtime packages.

```powershell
npm install
docker compose up --build
```

The stack defines PostgreSQL, RabbitMQ, Redis, RustFS S3-compatible object storage, three independently runnable backend services, and the React/Vite operations UI. When startup succeeds, service health endpoints are:

- Payment: http://localhost:3001/health
- Exam: http://localhost:3002/health
- Notifications: http://localhost:3003/health
- Operations UI: http://localhost:5173

Infrastructure endpoints are PostgreSQL on `localhost:5432`, RabbitMQ management on http://localhost:15672, Redis on `localhost:6379`, and RustFS on http://localhost:9000 (console: http://localhost:9001).

Stop the stack with `Ctrl+C`, or run `docker compose down` from another terminal when it was started in detached mode. To start only one service and its dependencies, run `docker compose up --build payment` and replace `payment` with `exam` or `notifications` as needed.

## Checks

```powershell
npm run typecheck
npm run build:frontend
docker compose config --quiet
npm run test --workspace=@parikshahub/payment
npm run test --workspace=@parikshahub/exam
npm run test --workspace=@parikshahub/notifications
npm run load
npm run scenarios -- --seed=20261206 --scenarios=1,2,4,7,10
```

The scenario runner checks service health, then runs the workspace tests selected by scenario number. Default with no scenario arguments runs the implemented scenario set. These tests require the Docker stack to be running.

## Current status

- Implemented: payment, allocation, admit cards, scan upload, scoring, result publication, attendance gating, notifications, merit rebuild, React UI, scenario runner, and automated service tests.
- Live verification: Docker infrastructure and payment/exam/notifications health endpoints passed; the seeded minimum scenario runner passed; the Candidate payment action passed through the UI; the 200-request local load test completed with 0 failures at 311.53 requests/second.
- Demo roles: Candidate, Finance, Controller, and Department. These are local role selectors, not authentication.
- Submission links: live URL, public repository, and walkthrough video will be added before submission.
- The role selector is demo navigation, not production authentication.

## Submission checklist

- [ ] Public GitHub repository link
- [ ] Live URL or honest local-only run link
- [ ] 3-minute walkthrough video link
- [ ] Demo role logins documented
- [ ] Final scenario runner run recorded
- [x] Load test result recorded
- [ ] OpenAPI and event catalogue reviewed
- [ ] Solution and operations documents reviewed
- [ ] Secrets and real personal data excluded
- [ ] Repository links tested in a private browser

See [docs/solution.md](docs/solution.md), [docs/openapi.yaml](docs/openapi.yaml), [docs/events.md](docs/events.md), and [docs/operations.md](docs/operations.md) for the initial requirements analysis, architecture choices, and build order. That document is a planning draft and must be updated as features and tests are completed.