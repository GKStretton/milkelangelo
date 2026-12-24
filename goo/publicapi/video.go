package publicapi

import (
	"context"
	"net/http"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
)

// videoStreams are the MediaMTX streams whose WebRTC signalling is exposed:
// the cropped bowl (top) and front cameras. The uncropped ones stay on the LAN.
var videoStreams = []string{"top-cam-crop", "front-cam-crop"}

// videoProxy forwards WebRTC signalling websockets at /video/<stream>/ws to
// MediaMTX, so the page can reach it on its own origin. The media itself
// doesn't pass through here: it goes between the browser and MediaMTX
// directly, using the ICE servers MediaMTX is configured with.
//
// The websocket stays open for the whole viewing session. net/http clears
// the server's timeouts when the proxy hijacks the connection to upgrade it.
func videoProxy(mediamtx *url.URL) http.Handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(mediamtx)
			pr.Out.Host = mediamtx.Host
			// it carries the session token, which is for goo only
			pr.Out.Header.Del(wsProtocolHeader)
		},
		ModifyResponse: func(resp *http.Response) error {
			// the browser drops the websocket unless one of the protocols it
			// offered is accepted
			if resp.StatusCode == http.StatusSwitchingProtocols {
				resp.Header.Set(wsProtocolHeader, wsProtocol)
			}
			return nil
		},
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stream, ok := strings.CutSuffix(strings.TrimPrefix(r.URL.Path, "/video/"), "/ws")
		if !ok || !slices.Contains(videoStreams, stream) {
			http.NotFound(w, r)
			return
		}

		r.URL.Path = "/" + stream + "/ws"
		r.URL.RawPath = ""
		proxy.ServeHTTP(w, r)
	})
}

const (
	wsProtocolHeader = "Sec-Websocket-Protocol"
	// The page offers two websocket protocols, since a browser can't add
	// headers to a websocket: wsProtocol, and wsTokenPrefix + its token.
	wsProtocol    = "milkelangelo"
	wsTokenPrefix = "token."
)

// videoAccess lets only the approved session open video signalling, and
// closes it when the session loses control. The token comes in the websocket
// protocol header.
//
// Closing the websocket makes MediaMTX end the WebRTC session, so the video
// stops too.
func (a *Api) videoAccess(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := a.controller(wsToken(r))
		if err != nil {
			writeError(w, http.StatusForbidden, err)
			return
		}

		// the proxy closes the upgraded connection when this is cancelled
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		stop := context.AfterFunc(s.ctx, cancel)
		defer stop()

		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func wsToken(r *http.Request) string {
	for _, v := range r.Header.Values(wsProtocolHeader) {
		for _, p := range strings.Split(v, ",") {
			if t, ok := strings.CutPrefix(strings.TrimSpace(p), wsTokenPrefix); ok {
				return t
			}
		}
	}
	return ""
}
