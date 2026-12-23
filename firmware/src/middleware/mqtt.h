#pragma once
#include <Arduino.h>
#include "../extras/nanopb/pb_encode.h"

namespace Mqtt {
	// Connects to wifi (waiting a bounded time) and starts the network task,
	// which owns all wifi/MQTT recovery from then on.
	void Init();

	// Registers the handler called (from the main loop, via Update()) for
	// every message received on a subscribed topic.
	void SetTopicHandler(void (*f)(String topic, String payload));

	// Registers a handler called (from the main loop, via Update()) after
	// every successful (re)connect to the broker. If it returns false (e.g.
	// the outbound queue was full) it's retried on the next Update().
	void SetOnConnectHandler(bool (*f)());

	// Whether the network task may ESP.restart() the chip after a prolonged
	// wifi outage, or after failing to reach the broker for a long time. Only allow this when a restart can't hurt (e.g. asleep),
	// since the chip comes back up with steppers de-energised.
	void SetRestartAllowed(bool allowed);

	// Drains received messages and calls the topic handler for each one.
	// Call every loop() iteration so message handling always happens
	// synchronously with the rest of the control loop. Also serves as the
	// main loop liveness signal reported in the heartbeat.
	void Update();

	// Queue a message for publishing. Returns false if it was dropped
	// (queue full or encode failure).
	bool Publish(const char *topic, const String &payload);
	bool PublishProto(const char *topic, const pb_msgdesc_t *fields, const void *src_struct);
};
