package publicapi

import (
	"encoding/json"
	"strings"

	"github.com/gkstretton/asol-protos/go/topics_backend"
	"github.com/gkstretton/dark/services/goo/mqtt"
)

// startMqtt lets the operator see and decide on requests from the interface.
// The broker is only reachable on the LAN, unlike the http api, so deciding
// can't be done from the internet.
func (a *Api) startMqtt() {
	mqtt.Subscribe(topics_backend.TOPIC_REMOTE_REQUESTS_GET, func(topic string, payload []byte) {
		a.lock.Lock()
		defer a.lock.Unlock()
		a.requestsChangedLocked()
	})
	mqtt.Subscribe(topics_backend.TOPIC_REMOTE_APPROVE, func(topic string, payload []byte) {
		if err := a.approve(strings.TrimSpace(string(payload))); err != nil {
			l.Printf("can't approve %q: %v\n", payload, err)
		}
	})
	mqtt.Subscribe(topics_backend.TOPIC_REMOTE_DENY, func(topic string, payload []byte) {
		if err := a.deny(strings.TrimSpace(string(payload))); err != nil {
			l.Printf("can't deny %q: %v\n", payload, err)
		}
	})

	go func() {
		for range a.requestsChanged {
			a.publishRequests()
		}
	}()
	// so the interface has the list after goo restarts
	a.lock.Lock()
	a.requestsChangedLocked()
	a.lock.Unlock()
}

// publishRequests sends {"Requests": [...]}, see requestInfo.
func (a *Api) publishRequests() {
	b, err := json.Marshal(map[string]any{"Requests": a.requests()})
	if err != nil {
		l.Printf("failed to marshal requests: %v\n", err)
		return
	}
	_ = mqtt.Publish(topics_backend.TOPIC_REMOTE_REQUESTS_RESP, b)
}
