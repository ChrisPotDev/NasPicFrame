# Patches to yt-cast-receiver

`install-music.sh` applies every `*.patch` here to `node_modules` after `npm ci`
(`patch -p1 -d node_modules`). They change the published build (`dist/`) of the exact
version pinned in `package.json`. When upgrading yt-cast-receiver, drop any patch the
new release already includes.

## yt-cast-receiver-screen-id-secret.patch

Since mid-December 2026 YouTube's Lounge API rejects `bind` requests without a screen
Id secret (HTTP 403: "Invalid or missing screen id secret"). 2.1.0 then fails to start:

    (YouTube) Query string test failed ... missing: [ 'SID', 'gsessionid' ]

The patch ports upstream PR #12 (https://github.com/patrickkfkan/yt-cast-receiver/pull/12)
to 2.1.0's `dist` files. It requests the screen Id with
`enable_screen_id_secret_generation=true`, keeps the secret, and sends it with every
bind and pairing request. A screen Id stored by an unpatched version has no secret, so a
new one is generated: phones paired before see the frame as a new device once.
Secrets older than 7 days are replaced too (YouTube stops honouring them).

## yt-cast-receiver-no-player-script.patch

Upstream PR #15 (https://github.com/patrickkfkan/yt-cast-receiver/pull/15). The playlist
handler (up next / autoplay) created its YouTube.js client with the player script, which
it never uses. Fetching and analysing it on the first play cost ~5 s of CPU and ~400 MB of
memory, and logged "Failed to extract signature decipher function". On a 1 GB Pi 3, at
the same moment as the yt-dlp lookups, that pushed the Pi into swap.
