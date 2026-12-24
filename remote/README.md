# Milkelangelo remote control

A web page for controlling the robot remotely, served by goo along with its
API (`goo/publicapi`, spec in `openapi/openapi.yaml`).

- `frontend/` - the control page (React + Vite)
- `openapi/` - the API spec

## Access

The page is meant to be open to the internet, with no login in front of it.
Visitors ask to take control, optionally giving a name, and you approve them
from the interface (Core tab, "Remote access"). Until they're approved they
get nothing but their request's status: no state, no video, no commands.
One person has control at a time; revoke them to let the next one in.

- The page asks with `POST /api/request` and gets a secret session token,
  then renews it with `PUT /api/session` every few seconds, which is also how
  it learns it's been approved. Closing the page lets the session lapse
  within 10 seconds. The token is kept in `sessionStorage`, so a refresh
  keeps your place.
- goo publishes the list of requests over MQTT
  (`asol/remote/requests-resp`), and the interface approves or denies with
  `asol/remote/approve` / `asol/remote/deny`. Deciding is deliberately not
  part of the http api, so it can't be reached from the internet. That relies
  on the MQTT broker staying LAN-only.
- Revoking cuts the approved visitor off at once: their event stream and
  video signalling are closed.
- Names are unverified and cleaned of non-printable characters. The
  interface shows the country Cloudflare reports (`Cf-Ipcountry`), if any.
- Requests are limited to 5 a minute per IP (`Cf-Connecting-Ip` through the
  tunnel) and 20 waiting at once.
- The api sends no CORS headers, so only the page goo serves can use it from
  a browser.

Commands are checked by `goo/control`, so the page only shows what's
allowed; the robot enforces it. Run locally, goo only listens on
`127.0.0.1:8789`; deployed with docker-compose it listens on all interfaces,
like the interface. Expose only port 8789 through the tunnel: MediaMTX
(8889) has no access control of its own.

## Video

Video is for the approved visitor only. A browser can't add headers to a
websocket, so the page sends its token as a websocket protocol
(`token.<token>`, alongside `milkelangelo`), which goo checks and strips
before passing the connection on.

The page plays the cropped top camera (`top-cam-crop`) as the bowl view, and
the cropped front camera (`front-cam-crop`) beside it, from MediaMTX over
WebRTC. Each WebRTC handshake (a websocket) goes through goo at
`/video/<stream>/ws` on the page's own origin, so it works wherever the page
is reachable, including over https. goo proxies only those two streams, to
`MEDIAMTX_URL`. Set `VITE_WEBRTC_URL` at build time to bypass goo and talk to
MediaMTX directly.

The video itself doesn't go through goo. Browser and MediaMTX connect
directly where they can: on the LAN or tailscale, or through the internet with
the help of STUN. milkelangelo is behind a second router, so viewers elsewhere
usually can't, and need a TURN relay to carry the video.

goo provides relay credentials from Cloudflare's TURN service. Create a TURN
key in the Cloudflare dashboard and set it in `.env` on milkelangelo:

```bash
CLOUDFLARE_TURN_KEY_ID=...
CLOUDFLARE_TURN_API_TOKEN=...
```

Before each video connection the page asks goo for `/api/ice-servers`. goo
generates credentials valid for 24 hours with the key, caches them and renews
them when under 2 hours are left. Only the approved visitor gets them. Without a key, or if
Cloudflare can't be reached, the page uses MediaMTX's own list
(`webrtcICEServers`, overridable with `WEBRTC_ICE_SERVERS` in `.env`).

If video can't connect, the page shows a plain bowl with the pipette position.

## Developing

0. Stop goo on milkelangelo to avoid interference
1. Run goo: `make goo` (or `cd goo && go run .`)
2. Run the page: `make remote`, then open `localhost:3000`. The dev server
   proxies `/api` to goo at `127.0.0.1:8789` (override with `GOO_API`).
3. Wake the machine and press "Enable Remote Control" in the interface.
4. Ask for control on the page, then approve yourself under "Remote access"
   in the interface (or `mosquitto_pub -h milkelangelo -t asol/remote/approve
   -m <id>`, with the id from `asol/remote/requests-resp`).

To try goo serving the built page itself:

```bash
cd remote/frontend && npm run build
cd goo && PUBLIC_UI_DIR=../remote/frontend/dist go run .
# open http://localhost:8789
```

The API can also be used directly:

```bash
api=http://localhost:8789/api
token=$(curl -s -X POST $api/request -d '{"name":"me"}' | jq -r .token)
# find the id: ask goo to publish the list
mosquitto_sub -h milkelangelo -t asol/remote/requests-resp -C 1 &
mosquitto_pub -h milkelangelo -t asol/remote/requests-get -m ""
mosquitto_pub -h milkelangelo -t asol/remote/approve -m <id>
# renew at least every 10s, e.g. in another shell:
while sleep 3; do curl -s -X PUT $api/session -H "X-Session-Token: $token"; done
curl -N $api/events -H "X-Session-Token: $token" &           # follow state
curl -X POST $api/collection -H "X-Session-Token: $token" -d '{"id":2}'
curl -X PUT $api/bowl -H "X-Session-Token: $token" -d '{"speed":250}'  # steps/sec, 0 stops
```

## Deploying

goo's Docker image builds the page and serves it from `/app/remote`, at
`http://milkelangelo:8789` from the LAN or tailscale. Set
`PUBLIC_API_ADDR=127.0.0.1:8789` in `.env` to keep it to that machine, or
`ENABLE_PUBLIC_API=false` to turn it off.

## goo configuration

| Env var | Default | |
|---|---|---|
| `ENABLE_PUBLIC_API` | `true` | serve the page and API |
| `PUBLIC_API_ADDR` | `127.0.0.1:8789` (`:8789` in docker-compose) | listen address |
| `PUBLIC_UI_DIR` | none (`/app/remote` in docker) | built page to serve at `/` |
| `MEDIAMTX_URL` | `http://milkelangelo:8889` (`http://127.0.0.1:8889` in docker) | MediaMTX WebRTC server for video. Empty disables video |
| `CLOUDFLARE_TURN_KEY_ID` | none | Cloudflare TURN key ID, for relaying video |
| `CLOUDFLARE_TURN_API_TOKEN` | none | its API token |
