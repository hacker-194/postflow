# Contributing

## Setup

Requirements: Node.js 20+ and npm.

```bash
git clone https://github.com/hacker-194/postflow.git
cd postflow
npm ci
```

## Before opening a pull request

Run the relevant checks:

```bash
npm test
npx tsc --noEmit
npm run lint
npm run format:check
npm run build
```

Add focused tests for behavior changes. Do not include browser profiles, credentials, generated build output, or test-result artifacts.

## Scope

Facebook's page structure changes over time. Changes to selectors should include tests and should fail safely when the expected control is missing. Do not claim a post succeeded unless the result is verified.

Use Conventional Commits for commit messages. Contributions are licensed under the MIT license.
