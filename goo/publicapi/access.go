package publicapi

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode"
)

// Access works like this: a visitor asks for control, optionally giving a
// name, and gets a secret token for their session. The operator approves or
// denies the request from the interface (over MQTT, see mqtt.go). Once
// approved, the token works for everything: state, video and commands. One
// session is approved at a time.
//
// A session lasts while its page keeps renewing it. Closing the page lets it
// lapse after sessionTimeout.
const (
	sessionTimeout = 10 * time.Second
	// requests waiting for a decision, beyond which new ones are refused
	maxPending   = 20
	maxNameRunes = 64
	// new requests allowed from one IP per requestWindow
	requestsPerWindow = 5
	requestWindow     = time.Minute
)

type sessionStatus string

const (
	statusPending  sessionStatus = "pending"
	statusApproved sessionStatus = "approved"
	// turned down while pending
	statusDenied sessionStatus = "denied"
	// approved, then control taken back
	statusRevoked sessionStatus = "revoked"
)

var (
	errNoControl      = errors.New("you don't have control")
	errNoSession      = errors.New("your request has expired, please ask again")
	errTooManyPending = errors.New("too many people are waiting, please try again later")
	errRateLimited    = errors.New("too many requests, please wait a minute")
	errNoSuchRequest  = errors.New("no such request")
	errAlreadyInUse   = errors.New("someone else has control, revoke them first")
)

type session struct {
	// id is public: it names the request to the operator. token is the secret
	// the visitor's page holds.
	id      string
	token   string
	name    string
	country string

	requested time.Time
	expires   time.Time
	status    sessionStatus

	// ctx is cancelled when the session stops being approved or pending,
	// closing its event stream and video.
	ctx    context.Context
	cancel context.CancelFunc
}

func (s *session) live() bool {
	return s.status == statusPending || s.status == statusApproved
}

// requestInfo describes a request to the operator, published over MQTT.
type requestInfo struct {
	Id string
	// as given by the visitor, unverified. Empty if they gave none.
	Name string
	// two-letter country code from Cloudflare, empty if unknown
	Country     string
	RequestedAt time.Time
	// pending or approved
	Status sessionStatus
}

// request opens a pending session, returning its token.
func (a *Api) request(name, ip, country string) (string, error) {
	a.lock.Lock()
	defer a.lock.Unlock()

	now := a.now()
	a.expireLocked(now)

	if !a.allowRequestLocked(ip, now) {
		return "", errRateLimited
	}
	pending := 0
	for _, s := range a.sessions {
		if s.status == statusPending {
			pending++
		}
	}
	if pending >= maxPending {
		return "", errTooManyPending
	}

	token, err := randomHex(32)
	if err != nil {
		return "", err
	}
	id, err := randomHex(8)
	if err != nil {
		return "", err
	}

	ctx, cancel := context.WithCancel(context.Background())
	s := &session{
		id:        id,
		token:     token,
		name:      cleanName(name),
		country:   cleanCountry(country),
		requested: now,
		expires:   now.Add(sessionTimeout),
		status:    statusPending,
		ctx:       ctx,
		cancel:    cancel,
	}
	a.sessions[token] = s
	l.Printf("control requested by %q (%s, %s)\n", s.name, s.id, ip)
	a.requestsChangedLocked()

	return token, nil
}

// renew keeps a session alive and reports its status. A denied or revoked
// session is reported once, then forgotten.
func (a *Api) renew(token string) (sessionStatus, error) {
	a.lock.Lock()
	defer a.lock.Unlock()

	now := a.now()
	a.expireLocked(now)

	s := a.lookupLocked(token)
	if s == nil {
		return "", errNoSession
	}
	if !s.live() {
		delete(a.sessions, s.token)
		return s.status, nil
	}
	s.expires = now.Add(sessionTimeout)
	return s.status, nil
}

// release ends a session at its owner's request.
func (a *Api) release(token string) error {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.expireLocked(a.now())

	s := a.lookupLocked(token)
	if s == nil {
		return errNoSession
	}
	l.Printf("%s %q (%s) left\n", s.status, s.name, s.id)
	a.endLocked(s, "")
	return nil
}

// approve gives control to a pending request.
func (a *Api) approve(id string) error {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.expireLocked(a.now())

	var target *session
	for _, s := range a.sessions {
		if s.status == statusApproved {
			return errAlreadyInUse
		}
		if s.id == id && s.status == statusPending {
			target = s
		}
	}
	if target == nil {
		return errNoSuchRequest
	}

	l.Printf("approved %q (%s)\n", target.name, target.id)
	target.status = statusApproved
	a.requestsChangedLocked()
	return nil
}

// deny turns down a pending request, or takes control back from an approved
// one.
func (a *Api) deny(id string) error {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.expireLocked(a.now())

	for _, s := range a.sessions {
		if s.id != id || !s.live() {
			continue
		}
		if s.status == statusApproved {
			l.Printf("revoked %q (%s)\n", s.name, s.id)
			a.endLocked(s, statusRevoked)
		} else {
			l.Printf("denied %q (%s)\n", s.name, s.id)
			a.endLocked(s, statusDenied)
		}
		return nil
	}
	return errNoSuchRequest
}

// controller returns the session for token if it's the approved one.
func (a *Api) controller(token string) (*session, error) {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.expireLocked(a.now())

	s := a.lookupLocked(token)
	if s == nil || s.status != statusApproved {
		return nil, errNoControl
	}
	return s, nil
}

// requests lists pending and approved requests, oldest first.
func (a *Api) requests() []requestInfo {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.expireLocked(a.now())

	list := []requestInfo{}
	for _, s := range a.sessions {
		if s.live() {
			list = append(list, requestInfo{
				Id:          s.id,
				Name:        s.name,
				Country:     s.country,
				RequestedAt: s.requested,
				Status:      s.status,
			})
		}
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].RequestedAt.Before(list[j].RequestedAt)
	})
	return list
}

// sweep drops sessions that have lapsed. Lookups do this too; calling it
// regularly keeps the operator's list current.
func (a *Api) sweep() {
	a.lock.Lock()
	defer a.lock.Unlock()

	a.expireLocked(a.now())
}

func (a *Api) lookupLocked(token string) *session {
	if token == "" {
		return nil
	}
	// map lookup isn't constant time, so compare again to be safe from timing
	s, ok := a.sessions[token]
	if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(s.token)) != 1 {
		return nil
	}
	return s
}

// endLocked stops a session. With a status, it's kept so its page learns why
// at its next renewal; without one, it's forgotten.
func (a *Api) endLocked(s *session, status sessionStatus) {
	s.cancel()
	if status == "" {
		delete(a.sessions, s.token)
	} else {
		s.status = status
	}
	a.requestsChangedLocked()
}

func (a *Api) expireLocked(now time.Time) {
	for token, s := range a.sessions {
		if now.After(s.expires) {
			if s.live() {
				l.Printf("%s %q (%s) lapsed\n", s.status, s.name, s.id)
				a.requestsChangedLocked()
			}
			s.cancel()
			delete(a.sessions, token)
		}
	}
	for ip, times := range a.requestTimes {
		if len(times) == 0 || now.Sub(times[len(times)-1]) > requestWindow {
			delete(a.requestTimes, ip)
		}
	}
}

func (a *Api) allowRequestLocked(ip string, now time.Time) bool {
	recent := a.requestTimes[ip][:0]
	for _, t := range a.requestTimes[ip] {
		if now.Sub(t) <= requestWindow {
			recent = append(recent, t)
		}
	}
	if len(recent) >= requestsPerWindow {
		a.requestTimes[ip] = recent
		return false
	}
	a.requestTimes[ip] = append(recent, now)
	return true
}

// requestsChangedLocked wakes the MQTT publisher, without blocking.
func (a *Api) requestsChangedLocked() {
	select {
	case a.requestsChanged <- struct{}{}:
	default:
	}
}

// cleanName keeps printable characters, which drops control and
// direction-changing ones, and trims it to maxNameRunes.
func cleanName(name string) string {
	var b strings.Builder
	n := 0
	for _, r := range strings.TrimSpace(name) {
		if n >= maxNameRunes {
			break
		}
		if unicode.IsPrint(r) {
			b.WriteRune(r)
			n++
		}
	}
	return strings.TrimSpace(b.String())
}

func cleanCountry(c string) string {
	if len(c) != 2 {
		return ""
	}
	for _, r := range c {
		if r < 'A' || r > 'Z' {
			return ""
		}
	}
	return c
}

// clientIP is the visitor's address, for rate limiting. Through the
// Cloudflare tunnel every request comes from cloudflared, so Cloudflare's
// header is used when present. Anyone who reaches goo directly could set it,
// but that's only the LAN and tailscale.
func clientIP(r *http.Request) string {
	if ip := r.Header.Get("Cf-Connecting-Ip"); ip != "" {
		return ip
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func randomHex(bytes int) (string, error) {
	b := make([]byte, bytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
