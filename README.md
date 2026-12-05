# Free Group Poster

Chrome extension for sharing an existing Facebook post to selected groups. The extension stores its data locally and asks you to confirm each group before posting.

## Supported features

- Share the original Facebook post to selected groups.
- Add a caption; Spintax can choose a variation per group.
- Schedule one-time shares. Chrome must be running, and each group still requires confirmation. Starts can be up to a minute late.
- Set posting delays, a daily limit, and an overnight pause.
- Sync group lists from Facebook, WhatsApp Web, and Messenger. Posting is currently supported only for Facebook original posts.

“Post as me” and cross-posting to WhatsApp or Messenger are not supported.

## Install

1. Install Node.js 20 or later.
2. Run `npm ci && npm run build`.
3. In Chrome, open `chrome://extensions`, enable Developer mode, and choose **Load unpacked**.
4. Select this repository's `dist` folder.

## Use

1. Open the extension options and sync Facebook groups.
2. Create a group list.
3. On Facebook, choose **Share to Groups** under a post.
4. Select groups, optionally add a caption, then share or schedule.
5. Confirm each destination in Facebook.

## Development

```bash
npm ci
npm run build
npm test
npx tsc --noEmit
npm run lint
npm run format:check
npm run test:e2e
```

The real Facebook smoke test opens the share sheet but does not publish. To run it, use `npm run e2e:login` to sign in to a dedicated test profile, close the browser, then run:

```bash
FGP_E2E_PROFILE="$PWD/.e2e-profile" npx playwright test e2e/manual-login.spec.ts
```

## Privacy and safety

Group lists, settings, and history are stored in browser storage. The extension does not send this data to a project server. Facebook's DOM can change, so live-site behavior requires manual validation. Use the extension only where you have permission to post and follow the platform's rules.

See [PRIVACY.md](PRIVACY.md) for privacy details. This project is not affiliated with Meta, Facebook, WhatsApp, or Messenger.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under MIT; see [LICENSE](LICENSE).
