# Free Group Poster

[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Chrome Extension](https://img.shields.io/badge/Chrome-MV3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6+-blue.svg)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.3-61dafb.svg)](https://react.dev/)

A free, open-source Chrome extension for user-confirmed sharing of Facebook posts to selected groups. It uses Facebook's web interface and keeps extension data local.

## Features

- **Share to Multiple Groups** — Select Facebook groups and review a confirmation before each destination
- **Spintax Captions** — Use `{option1|option2|option3}` to choose a caption variation for each destination
- **Scheduled Sharing** — Schedule a one-time share; Chrome must be running, starts may be up to a minute late, and each group still requires confirmation
- **Pacing Controls** — Configure delays, a daily limit (20 by default), and an overnight pause
- **Local Data** — Group lists, settings, and history stay in browser storage
- **Open Source** — MIT licensed, community-driven

The current posting flow shares the original Facebook post. “Post as me” is not implemented yet, and WhatsApp/Messenger posting is not supported. First-comment support is experimental: if Facebook does not expose a compatible composer field, the destination fails before posting.

## Installation

### From Chrome Web Store (Coming Soon)

_Coming soon_

### Developer Mode (Current)

1. Clone this repository
2. Run `npm install && npm run build`
3. Open Chrome → Extensions → Enable "Developer mode"
4. Click "Load unpacked" → Select the `dist` folder

## Usage

1. **Create Group Lists** — Open the extension options page and create group lists for Facebook, WhatsApp, or Messenger
2. **Sync Groups** — Navigate to Facebook Groups, WhatsApp Web, or Messenger and click "Sync" to import your groups
3. **Share a Post** — On any Facebook post, click the "Share to Groups" button (injected next to Facebook's share button)
4. **Configure & Share** — Select groups, add a caption (with Spintax if desired), and click "Share Now"; confirm each destination in Facebook

## Spintax Syntax

Use `{option1|option2|option3}` for random selection:

```
Check out {this amazing|our new|the latest} product!
```

Weighted options (higher weight = more frequent):

```
{option1:3|option2:1}  // option1 appears 75% of the time
```

Nested spintax:

```
{Check out {our|the} new {product|feature}!}
```

## Safety Features

- **Pacing**: each group waits for the configured base delay plus safety-level jitter; a one-minute alarm checks when the next group is due
- **Daily Limit**: Maximum 20 posts per day by default (configurable up to 500), reset at local midnight
- **Overnight Pause**: Automatic pause 22:00-07:00 local time; the persisted job resumes on an alarm while Chrome is running
- **Anomaly Detection**: Detects CAPTCHA, checkpoints, rate limits, blocked actions; a CAPTCHA or checkpoint always stops the job
- **Checkpoint Recovery**: every attempt is checkpointed. After a browser or service-worker restart the job resumes at the next unattempted group and never posts the same group twice. A group that was mid-share when the worker died is marked failed ("may or may not have posted; check manually") instead of being retried.

### Notifications

Desktop notifications are created with `silent: !soundNotifications`, so the **sound setting only takes
effect while desktop notifications are enabled** (and the OS allows notification sounds). MV3 service
workers have no `window` or AudioContext, so the extension cannot play its own sounds.

## Architecture

```
src/
├── background/     # Service worker (MV3) - scheduling, sharing, storage
├── content/        # Content script - Facebook DOM injection, share sheet
├── popup/          # React popup UI - dashboard, lists, history, settings
├── options/        # React options page - lists, templates, images, settings
├── shared/         # Shared types, storage, security, logger
│   ├── types.ts       # Core interfaces
│   ├── storage.ts     # IndexedDB wrapper
│   ├── security.ts    # Sanitization, validation
│   └── logger.ts      # Structured logging
└── content/fb-adapter/ # Facebook DOM abstraction layer
    ├── strategies/    # Selector strategies (ARIA, structural, text, shadow DOM)
    ├── extract-post.ts
    ├── extract-groups.ts
    ├── perform-share.ts
    └── detect-anomaly.ts
```

## Development

### Prerequisites

- Node.js 18+
- npm 9+

### Commands

```bash
npm install          # Install dependencies
npm run dev          # Development build with file watching
npm run build        # Production build to dist/
npm run preview      # Preview production build
npm run lint         # ESLint (strict)
npm run lint:fix     # Auto-fix ESLint issues
npm run format       # Prettier format
npm run format:check # Check formatting
npm run test         # Unit tests (Vitest)
npm run test:watch   # Watch mode
npm run test:coverage # Coverage report
npm run test:e2e     # E2E tests (Playwright)
npm run e2e:login    # Open Chromium with the built extension to log in manually
```

### E2E tests with a real session

The Facebook share-sheet smoke test needs a logged-in browser. It opens the sheet and
verifies the publish button is disabled; it does not publish to any group. Use a persistent
profile once:

```bash
npm run build
npm run e2e:login    # log into Facebook, then close the window
FGP_E2E_PROFILE="$PWD/.e2e-profile" npx playwright test e2e/manual-login.spec.ts
```

Without `FGP_E2E_PROFILE`, the real-session smoke test is skipped with a reason.

The Facebook share-sheet smoke test intentionally stops before publishing. It does not validate successful posting, Facebook selector stability, or account policy compliance. Those require a deliberate manual test on an account and group where you have permission to post.

## Project Structure

| Layer     | Technology                    |
| --------- | ----------------------------- |
| Language  | TypeScript 5.6+               |
| Framework | React 18.3                    |
| Build     | Vite 5.4 + @crxjs/vite-plugin |
| Extension | Manifest V3                   |
| Storage   | IndexedDB (idb 8.0)           |
| State     | Zustand 4.5                   |
| Icons     | Lucide React 0.46             |
| Dates     | date-fns 3.6                  |
| Testing   | Vitest 2.1 + Playwright 1.46  |

## Security

- All user input sanitized via `security.ts` exports
- Message validation: Allowlist + sender ID + payload sanitization
- No external requests except Facebook domains
- No secrets in code — config via user settings only
- Local-only data — IndexedDB, no sync, no analytics (opt-in only)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

MIT License — see [LICENSE](LICENSE) for details.

## Privacy

See [PRIVACY.md](PRIVACY.md) for privacy policy.

## Disclaimer

This extension is not affiliated with, endorsed by, or connected to Facebook/Meta, WhatsApp, or Messenger. Use responsibly and in accordance with each platform's Terms of Service. The authors are not responsible for any account restrictions or bans resulting from use of this extension.
