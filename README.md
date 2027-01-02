# Showroom

Private watch-together rooms. One person hosts and runs the timeline; everyone else follows. Chat, reactions, and optional camera and microphone in draggable bubbles. No accounts.

## Requirements

- Node.js 18.11 or newer (20.6+ for `--env-file`)
- A current Chrome, Edge, Firefox or Safari
- HTTPS for camera and microphone anywhere other than `localhost`

## Install

```bash
npm install
```

The only dependency is `ws`. There is no build step.

## Development

```bash
npm run dev     # restarts on server changes (restarting closes all rooms)
npm test        # server tests: host authority, late join, handover, limits
```

Open http://localhost:3000. To try two people on one computer, use two windows.

## Production

```bash
npm install --omit=dev
npm start
```

## Environment variables

Every one is optional. See `.env.example`.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Listen port |
| `SSL_KEY_FILE`, `SSL_CERT_FILE` | unset | Serve HTTPS directly |
| `STUN_URLS` | Google STUN | Comma-separated STUN servers |
| `TURN_URLS` | unset | Comma-separated TURN servers |
| `TURN_SECRET` | unset | coturn shared secret, used to issue temporary credentials |
| `TURN_TTL_SECONDS` | `43200` | Lifetime of those credentials |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | unset | Fixed TURN login, if not using a secret |
| `YOUTUBE_API_KEY` | unset | Enables YouTube search inside the room |
| `DATA_DIR` | `./data` | Uploads and kept rooms |
| `UPLOAD_MAX_MB` | `500` | Largest upload |
| `UPLOAD_TOTAL_MB` | `2000` | Space for all uploads |
| `MAX_PARTICIPANTS` | `10` | People per room |
| `MAX_ROOMS` | `500` | Open rooms |
| `HOST_GRACE_MS` | `30000` | How long a dropped host keeps the role |
| `EMPTY_ROOM_TTL_MS` | `21600000` | How long an empty room is kept |
| `HEARTBEAT_MS` | `15000` | Dead connection check |

## Deployment

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/JohnK101/showroom)

Any host that runs a long-lived Node process with WebSockets will do.

- Build command: `npm install`. Start command: `npm start`. Health check: `/healthz`.
- Run **one instance**. Rooms live in that process's memory.
- Behind a reverse proxy, forward the WebSocket upgrade. For nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 120s;
}
```

### Testing with a phone on your own Wi-Fi

Playback and chat work at `http://<computer-ip>:3000`. Camera and microphone need HTTPS: create a certificate your phone trusts (for example with `mkcert`) and set `SSL_KEY_FILE` and `SSL_CERT_FILE`.

## Camera and microphone: STUN and TURN

Calls are peer to peer (WebRTC). STUN only helps two devices find each other. On many mobile networks, office Wi-Fi and strict routers a direct path is impossible and you need a **TURN relay**. Without one, video playback and chat still work but the call may not connect.

Run [coturn](https://github.com/coturn/coturn) on a server with a public address, or use a hosted TURN service. Minimal coturn settings for the secret method:

```
listening-port=3478
use-auth-secret
static-auth-secret=<same value as TURN_SECRET>
realm=turn.example.com
```

Open UDP/TCP 3478 and coturn's relay port range. Credentials are sent to anyone who joins a room, which is why temporary ones (`TURN_SECRET`) are preferable.

Each person sends their own stream to every other person, so calls are meant for small groups.

## Room features

Playlists (in order, shuffle, voting, autoplay), personal playlists kept in the browser, watch history, search, suggestions in chat, room name and colour, permissions, moderators, remove and ban, uploads, and an in-app **How to use** guide. Vimeo, SoundCloud, Twitch and audio or radio streams are synchronised alongside YouTube and video files.

Kept rooms and uploads are written to `DATA_DIR`. On hosts with a temporary disk (most free plans) they are lost when the service restarts or redeploys. Attach a persistent disk and point `DATA_DIR` at it to keep them. Uploads can be watched by anyone who has the file's link, and use your host's bandwidth.

Not included from Watch2Gether: accounts, W2G Builder, the slide and map apps, GIF search, and synchronised Dailymotion (it is embedded only).

## Using it

- **Host:** the person who creates the room. If the host leaves, control passes on; if the creator comes back on the same browser, they get it back.
- **YouTube and direct video files** (MP4, WebM, Ogg, MOV, HLS, subject to browser codec support) are synchronised. Dropbox share links are converted to direct links.
- **Other pages** (including Vimeo, Google Drive, Dailymotion and Internet Archive pages) are embedded when the site allows it, but pasting them as a link does **not synchronise** them. See *Watching on other streaming sites*.
- **Local files** are never uploaded. Each person selects their own copy. Showroom warns if the length or size differs.
- **Sound** for the movie is set per device. Headphones prevent the movie echoing through your microphone.

## Watching on other streaming sites (moviebox and the like)

A web page cannot control a video on another website. These two tools get around that. They work best together.

### 1. Share your tab (phones, no install)

On your computer in Chrome or Edge: **Choose movie → Share that tab with the room**, pick the movie's tab and tick **Share tab audio**. Everyone sees your copy, so you cannot drift apart. Pause, play and seek on the movie tab.

### 2. Showroom Sync extension (control from the Showroom timeline)

Install once per computer browser. Showroom offers it to a host who does not have it: download, unzip, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `showroom-sync` folder. A website cannot install an extension itself. Publishing to the Chrome Web Store would make it a single click.

After changing anything in `extension/`, rebuild the download: `rm public/showroom-sync.zip && cp -r extension showroom-sync && zip -r public/showroom-sync.zip showroom-sync && rm -r showroom-sync`

1. Open your room, then **Choose movie → Copy my sync key**.
2. Open the movie in another tab and press play.
3. Click the Showroom Sync icon, paste the key, press **Sync this tab**.

As host, your Showroom timeline now controls that video, and play, pause and seek on the site move the room too. Add tab sharing and a phone sees the result.

A friend on a computer can instead install the extension, open the same movie and paste **their own** key. Their player then follows yours, and each of you streams from the site directly, which looks better than screen sharing. Use the same version of the film, or scenes will not line up.

The extension asks for access to all sites because the video player is often served from a different domain than the page. It only runs in the tab you choose. It controls the first good match: the longest video on the page, at least one minute long.

Limits: phones cannot run the extension. Sites using copy protection (DRM) usually appear black when shared. Screen sharing quality depends on the host's upload speed, and across different networks it often needs a TURN server. Some sites reload or swap players for adverts; click into the video, or press **Sync this tab** again. Share only what you have the right to share.

## Known limitations

- A server restart closes all rooms. Chat history and playback position are not saved. Open tabs reconnect and rebuild an empty room, and the first to reconnect becomes host.
- Synchronisation is close, not instantaneous. Network delay and buffering vary between devices. Drift is corrected by small speed changes (direct video) or seeking (YouTube).
- Phones often require one tap before they will play with sound. Showroom shows a button for this.
- YouTube: some videos cannot be embedded, and ads can play for one person and not another. Guests cannot tap inside the YouTube frame. YouTube's API terms restrict covering its player, so consider moving or hiding bubbles during YouTube videos.
- HLS in browsers without native support loads `hls.js` from jsDelivr.
- iPhone browsers have no true full screen for web pages, so Showroom enlarges the player within the page. iOS also ignores in-page volume; use the side buttons or mute.
- A room link is the only lock. Anyone with it can join.

## What has and has not been tested

Tested in automated desktop Chrome, including emulated phone screens and touch: room creation and joining, host-led play, pause and seek, late join, reconnection, local files, chat, reactions, a three-person call with fake cameras, bubble dragging and layouts.

The extension and tab sharing were tested in Chromium against a stand-in streaming site (a video in a frame from another origin, with no player API).

**Not tested:** moviebox itself or any other real streaming site, sharing with real tab audio, real phones, Safari or Firefox, the real YouTube player (a stand-in for its API was used), the `hls.js` fallback, a TURN relay, calls across different networks, and deployment behind a proxy.
