# X for Orca

Your X (Twitter) home feed in Orca's right sidebar, to scroll while your agents work. Read and
watch: the panel never posts, replies or sends messages. The only things it changes on X are a
**like**, a **repost** and a **bookmark** (save), each on your click.

> **Unofficial, and a risk you accept.** The plugin talks to X's own web API (the GraphQL calls
> x.com makes) with your login cookies, as your browser does. X does not allow third-party
> clients like this: it can lock or suspend the account, and when X changes its site the plugin
> stops working until it is updated. The paid official API is not used.

## What it does

1. **Set-up**: **Log in with X** opens a browser window on x.com; you log in there as usual and
   the plugin takes the login from it (see below). Or paste two cookies from x.com (`auth_token`
   and `ct0`) under **Other ways**. Either way the plugin asks X who you are (one cheap call)
   before it keeps them.
2. **Feed** with the two tabs of x.com: **For you** and **Following** (newest first). Scroll down
   for more (pages of 20, up to 300 posts per tab: then "Open X for more"). Refresh with the
   button, or pull down past the top with the trackpad or wheel. When newer posts are there, a
   small blue **dot** shows on the Refresh button ("N new posts: refresh"); Refresh (or a pull)
   puts them on top. Nothing floats over the feed. The tab, the scroll position and an
   open post are kept when you switch to another panel and back, and across restarts.
3. **Posts as X draws them**: picture, name, verified mark (blue, gold for organizations, grey for
   governments), @handle, age ("5m"); the text with links (t.co already expanded), @mentions,
   #hashtags and $cashtags; 1 to 4 pictures in X's grid (a click opens them big; arrows move, Esc
   closes); videos play in the card (see **Videos and GIFs**); a quoted post as a card inside; "Name reposted"; "Replying
   to"; reply, repost, like, view and bookmark counts; long posts whole.
4. **Actions**: **like** and **save** (bookmark) toggle at once and go back if X refuses (with a
   note). **Repost** asks first (Repost or Undo repost, or Open on X). **Share**: Copy link, or
   Open on X. Every link asks where to open it: in Orca's browser or in yours ("Always" stops the
   question; Alt + click asks again).
5. **Videos and GIFs**: a click on play downloads the video (a ring with the percent), then it
   plays in the card, with sound. On hover: a thin scrubber, time and duration, speed (1×, 1.5×,
   2×), mute (remembered), and full size (the lightbox). Space or `k` plays and pauses the focused
   video. One video plays at a time, and a video scrolled out of view pauses. GIFs load by
   themselves once their card has been in view for a moment, then loop, muted, without controls.
   A video that cannot play says "Cannot play: Open on X" (over 200 MB: "Too big to play here").
6. **A post**: a click on a post opens its thread above it and its replies below (X's order),
   with "Show more replies". Read only: replying is done on X.
7. **Account**: your picture at the top left: open your profile on X, or **Sign out** (forgets the
   cookies and every kept post on this computer; it does not sign you out of x.com).

## Set up: Log in with X

**Log in with X** (the set-up screen) does this:

1. The worker looks for Google Chrome, Brave, Microsoft Edge, Chromium or Arc in `/Applications`
   (then `~/Applications`), in that order. None found: the panel says so and opens the paste form.
   (On Linux: `/usr/bin`; a snap Chromium does not work, use Other ways.)
2. It starts that browser on a **new, empty, temporary profile** (a folder only you can read,
   `0700`, in the plugin's cache folder), with its DevTools port on `127.0.0.1` only, at `https://x.com/i/flow/login`. Your normal
   browser profile is not touched, and you are not logged in there by this.
3. You log in as usual (password, Google, Apple, a code). In a fresh profile X often asks for a
   **captcha or an "unusual login" check**: that is normal, finish it in that window.
4. The worker looks only at x.com tabs, and asks the browser only for the cookies a request to
   `https://x.com/` would carry. Once `auth_token` is there it waits a moment (X replaces the guest
   `ct0` just after a login), reads `auth_token` and `ct0`, and asks X who you are with them. A pair
   X refuses is not asked about again until it changes.
5. The browser is closed and the temporary profile deleted: after the login, on **Cancel**, when you
   close the window, after 5 minutes without a login, and when Orca stops the plugin. A profile left
   behind (Orca killed mid-cleanup) is deleted at the next start. One login at a time.

The cookies then go the same way as pasted ones (below). The plugin never logs them.

## Set up: Other ways (paste the two cookies)

Under **Other ways: paste the cookies** (folded; it opens by itself when no browser is found):

1. Open **x.com** in your browser and sign in.
2. Open the site's cookies:
   - **Chrome, Edge, Arc**: View → Developer → Developer Tools → **Application** → Storage →
     Cookies → `https://x.com`.
   - **Safari**: Develop → Show Web Inspector → **Storage** → Cookies → `x.com` (no Develop menu?
     Settings → Advanced → Show features for web developers).
   - **Firefox**: Tools → Browser Tools → Web Developer Tools → **Storage** → Cookies →
     `https://x.com`.
3. Copy the **Value** of `auth_token` and of `ct0` into the panel, then **Connect**.

The cookies are kept in Orca's encrypted secrets (the OS keychain), never in the plugin's plain
storage and never in its log, and they go only to `x.com`. Without a keychain (some Linux set-ups)
the plugin refuses to keep them. They last until you sign out of x.com in that browser (or X ends
the session): then the panel shows the set-up again with the reason.

## Being gentle with X

To lower the risk of a block, the plugin asks X for as little as it can:

- One request at a time, at least 1.5 s apart, with x.com's own page size (20). The transaction
  key is read from x.com's public app page once an hour (given up after 15 s: the request then
  goes without it).
- No polling in the background. While the panel is **visible**, it asks for "new posts" at most
  every 3 minutes (the worker refuses closer than 2 minutes), from X's top cursor so only newer
  posts come. A refresh of the same tab is allowed once every 20 s.
- The feeds are kept (in memory, and the first 60 posts per tab in the plugin's storage), so
  switching panels or restarting Orca reads nothing.
- **429** (too many requests): nothing at all goes to X until the reset time X gives; a banner
  says until when.
- **401 / 403** (cookies expired, signed out, account locked): the plugin stops, forgets the
  cookies, and shows the set-up with the reason. It does not retry. Only a like, repost or
  bookmark that X refuses for that one post (with its own error code, for example an author who
  blocked you) is just a failed action: a note, and the session stays.
- Pictures come from `pbs.twimg.com` (X's picture server, no cookies sent), only when they come
  near the view.
- Videos come from `video.twimg.com` (X's public video server, no cookie and no X header sent),
  only on a click (GIFs: after a moment in view). X streams its videos (HLS); the plugin takes the
  plain MP4 that X also lists, the best one (1080p when X has it) whose size for the video's length
  fits 200 MB, or the smallest when none fits. They are kept on disk in the OS's
  cache folder (macOS `~/Library/Caches/x-orca/videos`, Linux `~/.cache/x-orca/videos`), at most
  2 GB, the least recently played deleted first, and any video not played for 12 hours (checked
  at start, after each download and every hour), so a second play reads nothing from X.

## Update (keeps your account)

Orca has no Update button for a plugin installed from a Git URL. Do **not** use Remove: it
deletes the plugin's storage and secrets (the cookies and the kept feeds). In a terminal on the
machine that runs Orca:

```sh
orca plugin update souhaibothmani.x-orca
```

If it asks for approval, run it again with `--approve ap1-…` and the code it prints. If it says the
plugin is pinned to a commit, install it once from the branch, then `update` works from then on:

```sh
orca plugin install souhaibothmani/x-orca --ref main
```

Then close and open the panel.

## When X changes its site

X's web app calls GraphQL addresses with a **query id** in them
(`https://x.com/i/api/graphql/<queryId>/HomeTimeline`) and a list of **feature flags**. X changes
them from time to time; the old ones then answer 404 or 400, and the panel says "X changed its
site: the plugin needs an update".

The query ids and flags come from [rettiwt-api](https://github.com/Rishikant181/twitter-api)'s
request builders, a maintained library that follows these changes. So, first:

```sh
npm install --ignore-scripts rettiwt-api@latest
npm run build && npm test
```

then commit `package.json`, `package-lock.json` and `dist/`. If the library has not caught up yet,
fix it by hand in `src/endpoints.ts`, `OVERRIDES` (the only file that knows X's addresses):

1. On x.com, open the dev tools, Network tab, filter `graphql`, and reload the home page.
2. Find the operation that fails (`HomeTimeline`, `HomeLatestTimeline`, `TweetDetail`,
   `FavoriteTweet`, `UnfavoriteTweet`, `CreateRetweet`, `DeleteRetweet`, `CreateBookmark`,
   `DeleteBookmark`); its address holds the new query id. Its `features` parameter holds the
   flags X expects.
3. Add `HomeTimeline: { queryId: 'theNewId' }` (and `features: { some_flag: true }` when X
   complained about one) to `OVERRIDES`, then `npm run build` and commit `dist/`.

When the answer's shape changes, the fix is in `src/parse.ts` (with a new fixture in
`test/fixtures`). The `x-client-transaction-id` header X asks for is made by the
[x-client-transaction-id](https://github.com/Lqm1/x-client-transaction-id) library from x.com's
public app page, read once an hour; when that breaks, update that library the same way.

## How it works

- `src/worker.ts`: the plugin's worker, the only part that talks to X. It answers the panel's
  requests (Orca caps a request at 66,560 bytes, an answer at 1 MiB, an event at 256 KiB: answers
  stay under 900 KB, pictures over 700 KB come in X's smaller size).
- `src/login.ts`: Log in with X: finds a Chromium browser, runs it on a temporary profile and reads
  x.com's two cookies over the DevTools protocol (Node's own WebSocket, no dependency). Adapted from
  slack-orca's `src/session.ts`.
- `src/video.ts`: videos and GIFs: the MP4 picked, the download from `video.twimg.com` (one per
  video, even when asked twice), the disk cache, and the pieces (600 KiB, base64) the panel reads
  into a Blob it plays from a `blob:` URL (Orca's panel CSP allows `media-src blob:`).
- `src/xclient.ts`: the one door to X: the headers x.com sends, one request at a time, the
  transaction id, and X's refusals as clear errors (stop, wait, or "X changed its site").
- `src/endpoints.ts`: every X address; query ids and flags from rettiwt-api, `OVERRIDES` on top.
- `src/parse.ts`: X's answers (HomeTimeline, HomeLatestTimeline, TweetDetail, verify_credentials)
  to the panel's shapes (`src/protocol.ts`).
- `src/notify.ts`: shared by the Orca plugins and copied as it is; here only for "Open in Orca"
  (Orca's `orca open-url` command).
- `panel/`: the screens, plain DOM in Orca's sandboxed frame (no network: everything comes from
  the worker), coloured from the `--orca-*` theme variables, light and dark. `keep.js` (state
  kept across panel switches) and `links.js` (the "Orca or your browser" menu) are shared by the
  Orca plugins and copied as they are.

Orca installs a plugin from Git and never runs npm, so the worker and its libraries are bundled
into `dist/worker.mjs`, which is committed. After changing `src/`:

```sh
npm install --ignore-scripts
npm run build
```

## Develop

```sh
npm test                                                     # parsing, worker over a fake X, panel logic
npx tsc -p .                                                 # types, against .orca/types
python3 -m http.server 8795 --bind 127.0.0.1 --directory .
CHROME=/path/to/chrome-headless-shell node dev/check.mjs out/   # the real panel, headless, against dev/mock.js
```

`dev/check.mjs` needs `playwright-core` next to it (`npm i --no-save playwright-core`). The test
answers in `test/fixtures` are written by hand in the shape of X's GraphQL answers; every person,
handle, post and picture in `test/` and `dev/` is invented. The two clips in `dev/media` are ffmpeg's
test patterns (`testsrc2` with a sine tone, and `testsrc`), a few seconds each.

## Licence

MIT (see `LICENSE`). `dist/worker.mjs` bundles rettiwt-api (ISC), x-client-transaction-id (MIT),
linkedom (ISC) and their dependencies (MIT, ISC, BSD-2-Clause, Apache-2.0); their licences are in
`dist/THIRD-PARTY-LICENSES.txt`. The panel icons are from [Lucide](https://lucide.dev) (ISC); the
X mark of the panel is two plain strokes, not X's logo.

"X" and "Twitter" are trademarks of X Corp. This plugin is not made, approved or supported by X.
