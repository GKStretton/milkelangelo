package publicapi

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeMediamtx accepts a websocket-style upgrade at /<stream>/ws and echoes
// whatever it receives.
func fakeMediamtx(t *testing.T) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/ws") || r.Header.Get("Upgrade") != "websocket" {
			http.Error(w, "unexpected "+r.URL.Path, http.StatusBadRequest)
			return
		}
		// the session token must not leak to MediaMTX
		if r.Header.Get(wsProtocolHeader) != "" {
			http.Error(w, "unexpected protocol header", http.StatusBadRequest)
			return
		}
		conn, buf, err := http.NewResponseController(w).Hijack()
		require.NoError(t, err)
		defer conn.Close()
		fmt.Fprint(buf, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
		buf.Flush()
		io.Copy(conn, buf)
	}))
}

// serve runs the root handler with short timeouts, standing in for the
// real server's 10s ones. It returns its address, the api and an approved
// session's token.
func serve(t *testing.T, o Options) (string, *Api, string) {
	a := New()
	h, err := a.rootHandler(o)
	require.NoError(t, err)
	srv := httptest.NewUnstartedServer(h)
	srv.Config.ReadTimeout = 200 * time.Millisecond
	srv.Config.WriteTimeout = 200 * time.Millisecond
	srv.Start()
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().String(), a, approvedToken(t, a)
}

// upgrade opens a websocket-style connection, offering the protocols the
// page does
func upgrade(t *testing.T, addr, path, token string) (net.Conn, *bufio.Reader, *http.Response) {
	conn, err := net.Dial("tcp", addr)
	require.NoError(t, err)
	t.Cleanup(func() { conn.Close() })

	fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n", path)
	if token != "" {
		fmt.Fprintf(conn, "Sec-WebSocket-Protocol: %s, %s%s\r\n", wsProtocol, wsTokenPrefix, token)
	}
	fmt.Fprint(conn, "\r\n")
	r := bufio.NewReader(conn)
	resp, err := http.ReadResponse(r, nil)
	require.NoError(t, err)
	return conn, r, resp
}

func TestVideoProxyOutlivesTimeouts(t *testing.T) {
	mediamtx := fakeMediamtx(t)
	defer mediamtx.Close()
	addr, _, token := serve(t, Options{MediamtxURL: mediamtx.URL})

	conn, r, resp := upgrade(t, addr, "/video/top-cam-crop/ws", token)
	require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)
	// the browser needs one of its offered protocols accepted
	assert.Equal(t, wsProtocol, resp.Header.Get(wsProtocolHeader))

	// well past the server's read and write timeouts
	time.Sleep(500 * time.Millisecond)

	_, err := conn.Write([]byte("ping\n"))
	require.NoError(t, err)
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	line, err := r.ReadString('\n')
	require.NoError(t, err)
	assert.Equal(t, "ping\n", line)
}

func TestVideoProxyOnlyCroppedCameras(t *testing.T) {
	mediamtx := fakeMediamtx(t)
	defer mediamtx.Close()
	addr, _, token := serve(t, Options{MediamtxURL: mediamtx.URL})

	for _, path := range []string{"/video/top-cam-crop/ws", "/video/front-cam-crop/ws"} {
		_, _, resp := upgrade(t, addr, path, token)
		assert.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode, path)
	}

	for _, path := range []string{
		"/video/top-cam/ws",
		"/video/front-cam/ws",
		"/video/top-cam-crop/",
		"/video/../top-cam/ws",
	} {
		_, _, resp := upgrade(t, addr, path, token)
		assert.NotEqual(t, http.StatusSwitchingProtocols, resp.StatusCode, path)
	}
}

func TestVideoOnlyForApproved(t *testing.T) {
	mediamtx := fakeMediamtx(t)
	defer mediamtx.Close()
	addr, a, token := serve(t, Options{MediamtxURL: mediamtx.URL})

	for _, bad := range []string{"", "guess"} {
		_, _, resp := upgrade(t, addr, "/video/top-cam-crop/ws", bad)
		assert.Equal(t, http.StatusForbidden, resp.StatusCode)
	}
	pending, err := a.request("someone", "192.0.2.2", "")
	require.NoError(t, err)
	_, _, resp := upgrade(t, addr, "/video/top-cam-crop/ws", pending)
	assert.Equal(t, http.StatusForbidden, resp.StatusCode)

	// revoking closes video that's already open
	conn, r, resp := upgrade(t, addr, "/video/top-cam-crop/ws", token)
	require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)
	require.NoError(t, a.deny(idOf(t, a, "tester")))
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, err = r.ReadByte()
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "timeout")
}
