package publicapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"runtime/debug"
	"time"
)

const (
	maxBodyBytes = 1 << 10
	// carries the session token on api requests
	tokenHeader = "X-Session-Token"
)

type Options struct {
	Addr string
	// UiDir is the built remote control page, served at / if set.
	UiDir string
	// MediamtxURL is MediaMTX's WebRTC server. If set, signalling for the
	// cropped cameras is proxied at /video/.
	MediamtxURL string
	// CloudflareTurnKeyID and CloudflareTurnAPIToken, if both set, let
	// viewers who can't reach MediaMTX directly relay video through
	// Cloudflare's TURN service. See /api/ice-servers.
	CloudflareTurnKeyID    string
	CloudflareTurnAPIToken string
}

// Start serves the api under /api/, plus the page and video signalling when
// configured. It uses its own server and mux so that nothing registered on
// http.DefaultServeMux is exposed.
func (a *Api) Start(o Options) error {
	h, err := a.rootHandler(o)
	if err != nil {
		return err
	}

	server := &http.Server{
		Addr:              o.Addr,
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		// /events clears these for its stream; upgraded /video/ connections
		// have them cleared by net/http
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 10 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	a.startMqtt()
	go func() {
		for range time.Tick(time.Second) {
			a.sweep()
		}
	}()

	go func() {
		l.Printf("listening on %s\n", o.Addr)
		err := server.ListenAndServe()
		l.Printf("server stopped: %v\n", err)
	}()
	return nil
}

func (a *Api) rootHandler(o Options) (http.Handler, error) {
	if o.CloudflareTurnKeyID != "" && o.CloudflareTurnAPIToken != "" {
		a.turn = newCloudflareTurn(o.CloudflareTurnKeyID, o.CloudflareTurnAPIToken)
	}

	mux := http.NewServeMux()
	mux.Handle("/api/", http.StripPrefix("/api", a.handler()))
	if o.UiDir != "" {
		mux.Handle("/", http.FileServer(http.Dir(o.UiDir)))
	}
	if o.MediamtxURL != "" {
		u, err := url.Parse(o.MediamtxURL)
		if err != nil {
			return nil, fmt.Errorf("invalid mediamtx url: %w", err)
		}
		mux.Handle("/video/", a.videoAccess(videoProxy(u)))
	}
	return mux, nil
}

func (a *Api) handler() http.Handler {
	mux := http.NewServeMux()
	// open to anyone: asking for control, and following the request
	mux.Handle("/request", method(http.MethodPost, a.handleRequest))
	mux.Handle("/session", method(http.MethodPut, a.handleSession))
	mux.Handle("/release", method(http.MethodPut, a.handleRelease))

	// only for the approved session
	mux.Handle("/state", method(http.MethodGet, a.approved(a.getState)))
	mux.Handle("/events", method(http.MethodGet, a.approved(a.streamEvents)))
	mux.Handle("/ice-servers", method(http.MethodGet, a.approved(a.getIceServers)))
	// not /collect, which ad and privacy blockers block as an analytics endpoint
	mux.Handle("/collection", method(http.MethodPost, a.approved(a.handleCollect)))
	mux.Handle("/dispense", method(http.MethodPost, a.approved(a.handleDispense)))
	mux.Handle("/goto", method(http.MethodPut, a.approved(a.handleGoTo)))
	mux.Handle("/bowl", method(http.MethodPut, a.approved(a.handleBowl)))

	// No CORS headers: only the page goo serves, on the same origin, may call
	// the api from a browser.
	return recoverer(noStore(limitBody(mux)))
}

func method(m string, h http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != m {
			writeError(w, http.StatusMethodNotAllowed, fmt.Errorf("method %s not allowed", r.Method))
			return
		}
		h(w, r)
	})
}

// recoverer stops a panic in a handler from taking down goo.
func recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if err := recover(); err != nil {
				l.Printf("panic handling %s %s: %v\n%s", r.Method, r.URL.Path, err, debug.Stack())
				writeError(w, http.StatusInternalServerError, fmt.Errorf("internal error"))
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// noStore keeps responses, which can be specific to a session, out of caches
func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func limitBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
		next.ServeHTTP(w, r)
	})
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"message": err.Error()})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
