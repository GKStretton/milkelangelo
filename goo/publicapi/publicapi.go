// Package publicapi is the HTTP API remote clients use to control the machine.
//
// It's meant to be reachable from the internet. Visitors ask for control and
// the operator approves them from the interface; until then they get nothing
// but their request's status (see access.go). What the machine may do is
// decided by the control package.
package publicapi

import (
	"encoding/json"
	"log"
	"os"
	"sync"
	"time"

	"github.com/gkstretton/dark/services/goo/types"
)

var l = log.New(os.Stdout, "[publicapi] ", log.Flags())

// Api holds the state served to clients, and who may use it.
type Api struct {
	lock     sync.Mutex
	gooState types.GooState

	// by token
	sessions map[string]*session
	// recent request times by client IP, for rate limiting
	requestTimes map[string][]time.Time
	// signalled when the list of requests changes
	requestsChanged chan struct{}
	now             func() time.Time

	subs map[chan struct{}]struct{}

	// nil when no TURN relay is configured
	turn *cloudflareTurn
}

// state is sent to the approved client by /state and /events
type state struct {
	GooState *types.GooState
}

func New() *Api {
	return &Api{
		sessions:        map[string]*session{},
		requestTimes:    map[string][]time.Time{},
		requestsChanged: make(chan struct{}, 1),
		now:             time.Now,
		subs:            map[chan struct{}]struct{}{},
	}
}

// UpdateState implements types.GooStateUpdater
func (a *Api) UpdateState(f func(state *types.GooState)) {
	a.lock.Lock()
	defer a.lock.Unlock()

	f(&a.gooState)
	a.notify()
}

func (a *Api) marshalState() ([]byte, error) {
	a.lock.Lock()
	defer a.lock.Unlock()

	return json.Marshal(state{
		GooState: &a.gooState,
	})
}

// subscribe returns a channel that receives a value whenever state changes.
// Changes are coalesced, so a slow subscriber only sees the latest state.
func (a *Api) subscribe() chan struct{} {
	a.lock.Lock()
	defer a.lock.Unlock()

	c := make(chan struct{}, 1)
	a.subs[c] = struct{}{}
	return c
}

func (a *Api) unsubscribe(c chan struct{}) {
	a.lock.Lock()
	defer a.lock.Unlock()

	delete(a.subs, c)
}

// notify must be called with a.lock held
func (a *Api) notify() {
	for c := range a.subs {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}
