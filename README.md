# Our Movie Room

A small Node.js + WebSocket watch room with a host-controlled movie timeline, chat, reactions and optional two-person camera/microphone call.

## Run locally

```bash
npm install
npm start
```

Open http://localhost:3000. For camera/microphone access on another device, use an HTTPS deployment (localhost is also treated as secure by browsers).

## Deploy on Render

Create a **Web Service** connected to this repository:
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Instance: Free or another plan

No port environment variable is required; the server uses Render's `PORT` automatically.

## How the room works

- The first person to enter is the host. The host loads the movie and controls play, pause and seeking from the timeline below the player.
- If the host leaves, the next connected person becomes host.
- Chat and reactions are available to everyone.
- Camera and microphone are opt-in. Each person taps Camera on or Mic on and grants browser permission. The circular video windows can be dragged around the player.
- For local files, both people must select their own copy of the same video file.

## Compatibility notes

- YouTube and direct video files have the best synchronization support. Some embedded third-party pages do not expose player controls, so they cannot be precisely synchronized; the room retains the manual countdown for those pages.
- WebRTC uses public STUN servers for direct connectivity. Some restrictive networks require a TURN relay; on those networks the camera call may fail even though movie playback and chat work. A TURN service can be added later with credentials stored as environment variables.
- Browser camera/microphone permissions require HTTPS outside localhost.
- Room state is held in server memory and is lost when the service restarts. Free hosting may sleep when idle.
