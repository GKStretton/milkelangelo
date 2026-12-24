package publicapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"github.com/gkstretton/dark/services/goo/control"
)

type collectBody struct {
	Id *int `json:"id"`
}

type positionBody struct {
	X *float32 `json:"x"`
	Y *float32 `json:"y"`
}

type bowlBody struct {
	Speed *float32 `json:"speed"`
}

type requestBody struct {
	Name string `json:"name"`
}

func (a *Api) handleRequest(w http.ResponseWriter, r *http.Request) {
	var body requestBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("invalid body: %w", err))
		return
	}

	token, err := a.request(body.Name, clientIP(r), r.Header.Get("Cf-Ipcountry"))
	switch {
	case errors.Is(err, errRateLimited):
		writeError(w, http.StatusTooManyRequests, err)
	case errors.Is(err, errTooManyPending):
		writeError(w, http.StatusServiceUnavailable, err)
	case err != nil:
		l.Printf("failed to open session: %v\n", err)
		writeError(w, http.StatusInternalServerError, errors.New("internal error"))
	default:
		writeJSON(w, http.StatusCreated, map[string]any{"token": token, "status": statusPending})
	}
}

func (a *Api) handleSession(w http.ResponseWriter, r *http.Request) {
	status, err := a.renew(r.Header.Get(tokenHeader))
	if err != nil {
		writeError(w, http.StatusForbidden, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": status})
}

func (a *Api) handleRelease(w http.ResponseWriter, r *http.Request) {
	if err := a.release(r.Header.Get(tokenHeader)); err != nil {
		writeError(w, http.StatusForbidden, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// approved wraps a handler so only the approved session can use it.
func (a *Api) approved(h func(w http.ResponseWriter, r *http.Request, s *session)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s, err := a.controller(r.Header.Get(tokenHeader))
		if err != nil {
			writeError(w, http.StatusForbidden, err)
			return
		}
		h(w, r, s)
	}
}

func (a *Api) getState(w http.ResponseWriter, r *http.Request, _ *session) {
	data, err := a.marshalState()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}

func (a *Api) handleCollect(w http.ResponseWriter, r *http.Request, _ *session) {
	var body collectBody
	if !decode(w, r, &body) {
		return
	}
	if body.Id == nil {
		writeError(w, http.StatusBadRequest, errors.New("missing id"))
		return
	}

	l.Printf("collect request: vial %d\n", *body.Id)
	respond(w, control.Collect(*body.Id))
}

func (a *Api) handleDispense(w http.ResponseWriter, r *http.Request, _ *session) {
	var body positionBody
	if !decode(w, r, &body) {
		return
	}
	if body.X == nil || body.Y == nil {
		writeError(w, http.StatusBadRequest, errors.New("missing x or y"))
		return
	}

	l.Printf("dispense request: %.3f, %.3f\n", *body.X, *body.Y)
	respond(w, control.Dispense(*body.X, *body.Y))
}

func (a *Api) handleGoTo(w http.ResponseWriter, r *http.Request, _ *session) {
	var body positionBody
	if !decode(w, r, &body) {
		return
	}
	if body.X == nil || body.Y == nil {
		writeError(w, http.StatusBadRequest, errors.New("missing x or y"))
		return
	}

	respond(w, control.GoTo(*body.X, *body.Y))
}

func (a *Api) handleBowl(w http.ResponseWriter, r *http.Request, _ *session) {
	var body bowlBody
	if !decode(w, r, &body) {
		return
	}
	if body.Speed == nil {
		writeError(w, http.StatusBadRequest, errors.New("missing speed"))
		return
	}

	l.Printf("bowl request: %.0f\n", *body.Speed)
	respond(w, control.SetBowlSpeed(*body.Speed))
}

// decode reads the body, writing the error response and returning false on
// failure.
func decode(w http.ResponseWriter, r *http.Request, body any) bool {
	if err := json.NewDecoder(r.Body).Decode(body); err != nil {
		writeError(w, http.StatusBadRequest, fmt.Errorf("invalid body: %w", err))
		return false
	}
	return true
}

// respond reports whether control accepted the command. Accepted commands
// carry on running after the response is sent.
func respond(w http.ResponseWriter, err error) {
	if err != nil {
		writeError(w, http.StatusConflict, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}
