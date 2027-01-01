# Our Movie Room

A private two-person watch room with host-led playback, chat, reactions and optional peer-to-peer camera/microphone.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`. For camera and microphone, use HTTPS when deployed (or localhost for local testing).

## Deploy

Deploy as a Node Web Service. Build command: `npm install`. Start command: `npm start`. The app listens on `process.env.PORT`.

## Important behaviour and limits

- The host is authoritative for loading, playing, pausing and seeking the shared movie timeline.
- Guests see the shared position and cannot change playback.
- The client estimates server clock offset and continuously corrects guest playback drift. Internet latency and player buffering mean mathematically zero-delay synchronization cannot be guaranteed.
- Direct video URLs and YouTube use player controls/synchronization. Arbitrary embedded websites do not expose a standard player API, so exact automatic sync is unavailable for those embeds.
- Camera and microphone use WebRTC with public STUN servers. Some mobile carriers, Wi-Fi networks and restrictive NATs require a TURN relay; the app reports connection failure when direct peer connectivity is unavailable.
- Local video files are not uploaded. Each participant must select the same local file.
- Room state and recent chat are kept in server memory and reset when the service restarts.
