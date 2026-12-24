package publicapi

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gkstretton/dark/services/goo/types"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func do(h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	var b []byte
	if body != nil {
		b, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	if token != "" {
		req.Header.Set(tokenHeader, token)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

// fakeClock makes a's time stand still until advanced
func fakeClock(a *Api) func(time.Duration) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return now }
	return func(d time.Duration) { now = now.Add(d) }
}

func requestToken(t *testing.T, h http.Handler, name string) string {
	w := do(h, http.MethodPost, "/request", "", map[string]string{"name": name})
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var resp struct{ Token, Status string }
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	require.NotEmpty(t, resp.Token)
	assert.Equal(t, "pending", resp.Status)
	return resp.Token
}

func statusOf(t *testing.T, h http.Handler, token string) (int, string) {
	w := do(h, http.MethodPut, "/session", token, nil)
	var resp struct{ Status string }
	_ = json.Unmarshal(w.Body.Bytes(), &resp)
	return w.Code, resp.Status
}

// idOf finds the request id the operator sees for a name
func idOf(t *testing.T, a *Api, name string) string {
	for _, r := range a.requests() {
		if r.Name == name {
			return r.Id
		}
	}
	t.Fatalf("no request from %q", name)
	return ""
}

// approvedToken opens a session and approves it
func approvedToken(t *testing.T, a *Api) string {
	token, err := a.request("tester", "192.0.2.1", "")
	require.NoError(t, err)
	require.NoError(t, a.approve(idOf(t, a, "tester")))
	return token
}

func TestRequestApprove(t *testing.T) {
	a := New()
	h := a.handler()

	alice := requestToken(t, h, "Alice")
	code, status := statusOf(t, h, alice)
	assert.Equal(t, http.StatusOK, code)
	assert.Equal(t, "pending", status)

	// pending: nothing but status
	for _, path := range []string{"/state", "/events", "/ice-servers"} {
		assert.Equal(t, http.StatusForbidden, do(h, http.MethodGet, path, alice, nil).Code, path)
	}
	assert.Equal(t, http.StatusForbidden, do(h, http.MethodPost, "/collection", alice, map[string]int{"id": 2}).Code)

	require.NoError(t, a.approve(idOf(t, a, "Alice")))
	_, status = statusOf(t, h, alice)
	assert.Equal(t, "approved", status)
	assert.Equal(t, http.StatusOK, do(h, http.MethodGet, "/state", alice, nil).Code)

	// one at a time
	bob := requestToken(t, h, "Bob")
	assert.ErrorIs(t, a.approve(idOf(t, a, "Bob")), errAlreadyInUse)
	assert.Equal(t, http.StatusForbidden, do(h, http.MethodGet, "/state", bob, nil).Code)

	// guesses get nothing
	for _, token := range []string{"", "guess", alice[:len(alice)-1]} {
		assert.Equal(t, http.StatusForbidden, do(h, http.MethodGet, "/state", token, nil).Code)
		code, _ := statusOf(t, h, token)
		assert.Equal(t, http.StatusForbidden, code)
		assert.Equal(t, http.StatusForbidden, do(h, http.MethodPut, "/release", token, nil).Code)
	}

	// leaving frees control for the next person
	assert.Equal(t, http.StatusAccepted, do(h, http.MethodPut, "/release", alice, nil).Code)
	assert.Equal(t, http.StatusForbidden, do(h, http.MethodGet, "/state", alice, nil).Code)
	require.NoError(t, a.approve(idOf(t, a, "Bob")))
	assert.Equal(t, http.StatusOK, do(h, http.MethodGet, "/state", bob, nil).Code)
}

func TestDenyAndRevoke(t *testing.T) {
	a := New()
	h := a.handler()

	alice := requestToken(t, h, "Alice")
	require.NoError(t, a.deny(idOf(t, a, "Alice")))
	assert.Empty(t, a.requests())
	// reported once, then forgotten
	_, status := statusOf(t, h, alice)
	assert.Equal(t, "denied", status)
	code, _ := statusOf(t, h, alice)
	assert.Equal(t, http.StatusForbidden, code)

	bob := requestToken(t, h, "Bob")
	id := idOf(t, a, "Bob")
	require.NoError(t, a.approve(id))
	require.NoError(t, a.deny(id))
	assert.Equal(t, http.StatusForbidden, do(h, http.MethodGet, "/state", bob, nil).Code)
	_, status = statusOf(t, h, bob)
	assert.Equal(t, "revoked", status)

	assert.ErrorIs(t, a.deny("nope"), errNoSuchRequest)
	assert.ErrorIs(t, a.approve("nope"), errNoSuchRequest)
	// a denied request can't then be approved
	assert.ErrorIs(t, a.approve(id), errNoSuchRequest)
}

func TestSessionLapses(t *testing.T) {
	a := New()
	advance := fakeClock(a)
	h := a.handler()

	alice := requestToken(t, h, "Alice")
	require.NoError(t, a.approve(idOf(t, a, "Alice")))

	// renewing keeps it
	for i := 0; i < 5; i++ {
		advance(sessionTimeout - time.Second)
		code, status := statusOf(t, h, alice)
		require.Equal(t, http.StatusOK, code)
		require.Equal(t, "approved", status)
	}

	// the page closed
	advance(sessionTimeout + time.Second)
	assert.Equal(t, http.StatusForbidden, do(h, http.MethodGet, "/state", alice, nil).Code)
	assert.Empty(t, a.requests())

	// pending requests lapse too
	requestToken(t, h, "Bob")
	assert.Len(t, a.requests(), 1)
	advance(sessionTimeout + time.Second)
	a.sweep()
	assert.Empty(t, a.requests())
}

func TestRequestLimits(t *testing.T) {
	a := New()
	advance := fakeClock(a)
	h := a.handler()

	ask := func(ip string) int {
		req := httptest.NewRequest(http.MethodPost, "/request", strings.NewReader(`{}`))
		req.Header.Set("Cf-Connecting-Ip", ip)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w.Code
	}

	for i := 0; i < requestsPerWindow; i++ {
		require.Equal(t, http.StatusCreated, ask("198.51.100.1"))
	}
	assert.Equal(t, http.StatusTooManyRequests, ask("198.51.100.1"))
	// others aren't affected
	assert.Equal(t, http.StatusCreated, ask("198.51.100.2"))

	advance(requestWindow + time.Second)
	// the earlier requests lapsed without renewal, so start again
	for i := 0; i < maxPending; i++ {
		require.Equal(t, http.StatusCreated, ask("203.0.113."+string(rune('a'+i))), i)
	}
	assert.Equal(t, http.StatusServiceUnavailable, ask("198.51.100.3"))
}

func TestRequestBody(t *testing.T) {
	a := New()
	h := a.handler()

	// no body or no name is fine
	w := do(h, http.MethodPost, "/request", "", nil)
	assert.Equal(t, http.StatusCreated, w.Code)
	assert.Equal(t, "", a.requests()[0].Name)

	assert.Equal(t, http.StatusBadRequest, do(h, http.MethodPost, "/request", "", "not an object").Code)
	assert.Equal(t, http.StatusBadRequest, do(h, http.MethodPost, "/request", "", map[string]int{"name": 1}).Code)

	// too big
	w = do(h, http.MethodPost, "/request", "", map[string]string{"name": strings.Repeat("x", 2000)})
	assert.Equal(t, http.StatusBadRequest, w.Code)
}

func TestCleanName(t *testing.T) {
	assert.Equal(t, "Alice", cleanName("  Alice \n"))
	assert.Equal(t, "Alice Bob", cleanName("Alice\x00\x1b Bob"))
	// direction overrides could disguise a name
	assert.Equal(t, "evil", cleanName("\u202eevil"))
	assert.Equal(t, "Zoë 🎨", cleanName("Zoë 🎨"))
	assert.Equal(t, maxNameRunes, len([]rune(cleanName(strings.Repeat("é", 100)))))

	assert.Equal(t, "GB", cleanCountry("GB"))
	assert.Equal(t, "", cleanCountry("<script>"))
	assert.Equal(t, "", cleanCountry("gb"))
}

func TestRequestsList(t *testing.T) {
	a := New()
	advance := fakeClock(a)
	h := a.handler()

	req := httptest.NewRequest(http.MethodPost, "/request", strings.NewReader(`{"name":"Alice"}`))
	req.Header.Set("Cf-Ipcountry", "GB")
	h.ServeHTTP(httptest.NewRecorder(), req)
	advance(time.Second)
	requestToken(t, h, "Bob")

	list := a.requests()
	require.Len(t, list, 2)
	assert.Equal(t, "Alice", list[0].Name)
	assert.Equal(t, "GB", list[0].Country)
	assert.Equal(t, statusPending, list[0].Status)
	assert.Equal(t, "Bob", list[1].Name)
	assert.NotEqual(t, list[0].Id, list[1].Id)

	// the list never carries tokens
	b, err := json.Marshal(list)
	require.NoError(t, err)
	for _, s := range a.sessions {
		assert.NotContains(t, string(b), s.token)
	}
}

func TestCommandRejectedByControl(t *testing.T) {
	a := New()
	h := a.handler()
	token := approvedToken(t, a)

	assert.Equal(t, http.StatusBadRequest, do(h, http.MethodPost, "/collection", token, map[string]int{}).Code)

	// control is disabled by default, so the command is rejected with a reason
	w := do(h, http.MethodPost, "/collection", token, map[string]int{"id": 2})
	assert.Equal(t, http.StatusConflict, w.Code)
	assert.Contains(t, w.Body.String(), "disabled")

	assert.Equal(t, http.StatusBadRequest, do(h, http.MethodPut, "/bowl", token, map[string]int{}).Code)
	w = do(h, http.MethodPut, "/bowl", token, map[string]int{"speed": 200})
	assert.Equal(t, http.StatusConflict, w.Code)
	assert.Contains(t, w.Body.String(), "disabled")
}

func TestMethodNotAllowed(t *testing.T) {
	h := New().handler()
	assert.Equal(t, http.StatusMethodNotAllowed, do(h, http.MethodGet, "/request", "", nil).Code)
	// no CORS: preflights fail, so other sites' pages can't call the api
	w := do(h, http.MethodOptions, "/request", "", nil)
	assert.Equal(t, http.StatusMethodNotAllowed, w.Code)
	assert.Empty(t, w.Header().Get("Access-Control-Allow-Origin"))
}

func TestEvents(t *testing.T) {
	a := New()
	srv := httptest.NewServer(a.handler())
	defer srv.Close()
	token := approvedToken(t, a)

	get := func(token string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/events", nil)
		req.Header.Set(tokenHeader, token)
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		return resp
	}

	denied := get("guess")
	denied.Body.Close()
	assert.Equal(t, http.StatusForbidden, denied.StatusCode)

	resp := get(token)
	defer resp.Body.Close()
	assert.Equal(t, "text/event-stream", resp.Header.Get("Content-Type"))

	events := make(chan state)
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			if data, ok := strings.CutPrefix(scanner.Text(), "data: "); ok {
				var s state
				if json.Unmarshal([]byte(data), &s) == nil {
					events <- s
				}
			}
		}
	}()

	next := func() state {
		select {
		case s := <-events:
			return s
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for event")
			return state{}
		}
	}

	// initial state on connect
	assert.Equal(t, float32(0), next().GooState.X)

	a.UpdateState(func(s *types.GooState) { s.X = 0.5 })
	assert.Equal(t, float32(0.5), next().GooState.X)

	// revoking ends the stream
	require.NoError(t, a.deny(idOf(t, a, "tester")))
	select {
	case <-ended:
	case <-time.After(2 * time.Second):
		t.Fatal("stream still open after revoking")
	}
}

func TestRootHandler(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "index.html"), []byte("page"), 0o644))
	a := New()
	h, err := a.rootHandler(Options{UiDir: dir})
	require.NoError(t, err)
	token := approvedToken(t, a)

	assert.Equal(t, http.StatusOK, do(h, http.MethodGet, "/api/state", token, nil).Code)
	assert.Equal(t, http.StatusNotFound, do(h, http.MethodGet, "/state", token, nil).Code)

	// the page itself is public
	w := do(h, http.MethodGet, "/", "", nil)
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "page", w.Body.String())

	// without a ui dir, only the api is served
	apiOnly, err := New().rootHandler(Options{})
	require.NoError(t, err)
	assert.Equal(t, http.StatusNotFound, do(apiOnly, http.MethodGet, "/", "", nil).Code)
	assert.Equal(t, http.StatusNotFound, do(apiOnly, http.MethodGet, "/video/top-cam-crop/ws", "", nil).Code)
}
