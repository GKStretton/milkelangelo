#include "mqtt.h"
#include <WiFi.h>
#include <PubSubClient.h>
#include <Preferences.h>
#include <esp_system.h>
#include "../extras/nanopb/pb_encode.h"
#include "../secrets.h" // gitignored: copy from secrets.h.example

namespace Mqtt {
	namespace {
		const char *WIFI_SSID = SECRET_WIFI_SSID;
		const char *WIFI_PASSWORD = SECRET_WIFI_PASSWORD;

		const char *MQTT_BROKER = "192.168.1.102";
		const int MQTT_PORT = 1883;
		// Client IDs must be unique per board: a second board using the
		// same ID makes the broker kick the first on every connect (firing
		// its last-will), and the two then fight forever. Init() appends the
		// last 3 MAC bytes to this prefix.
		const char *MQTT_CLIENT_ID_PREFIX = "milkelangelo-outer";
		char mqttClientId[32];
		// "mega/req/#" matches the legacy topic namespace (see
		// ../extras/topics_firmware/topics_firmware.h) that the existing
		// backend/UI already expects, plus this firmware's own
		// mega/req/manual/* jog topics (main.cpp), which aren't yet part of
		// the shared asol-protos contract.
		const char *TOPIC_SUBSCRIBE_WILDCARD = "mega/req/#";

		// Diagnostics topics (firmware-local, not part of asol-protos).
		// online: retained "1" on connect; the broker publishes the retained
		//   last-will "0" if the connection drops without a clean disconnect.
		// boot: retained JSON describing the last boot (reset reason etc).
		// heartbeat: JSON health snapshot every HEARTBEAT_MS, awake or asleep.
		const char *TOPIC_ONLINE = "mega/d/online";
		const char *TOPIC_BOOT = "mega/d/boot";
		const char *TOPIC_HEARTBEAT = "mega/d/heartbeat";

		const unsigned long HEARTBEAT_MS = 5000;
		const unsigned long INIT_WIFI_WAIT_MS = 20000;
		const unsigned long MQTT_RETRY_MS = 2000;
		// While wifi is down, force a disconnect+begin this often rather than
		// relying solely on the core's auto-reconnect, which can get stuck.
		const unsigned long WIFI_KICK_MS = 15000;
		// After this long without wifi, restart the chip (if allowed). The
		// 15s kicks rarely help after the first minute; a restart does.
		const unsigned long WIFI_RESTART_MS = 60UL * 1000UL;
		// Wifi can report connected while the broker is unreachable (e.g.
		// the AP has silently dropped us, so connects fail with rc=-2). After
		// this long failing to reach the broker with wifi "up", force a fresh
		// association.
		const unsigned long BROKER_WIFI_KICK_MS = 60UL * 1000UL;
		// And after this long, restart the chip (if allowed). Longer than
		// the wifi case, since a broker that's genuinely down won't be fixed
		// by restarting us.
		const unsigned long BROKER_RESTART_MS = 5UL * 60UL * 1000UL;
		// Max queued messages published per task pass, so client.loop()
		// (keepalive/dead-connection detection) and wifi/mqtt upkeep always
		// get to run even while the main loop keeps the queue topped up.
		const int MAX_PUBLISH_PER_PASS = 8;

		const size_t TOPIC_MAX = 64;
		const size_t INBOUND_PAYLOAD_MAX = 192;
		const size_t OUTBOUND_PAYLOAD_MAX = 256;

		struct InboundMsg {
			char topic[TOPIC_MAX];
			char payload[INBOUND_PAYLOAD_MAX];
		};

		struct OutboundMsg {
			char topic[TOPIC_MAX];
			uint8_t payload[OUTBOUND_PAYLOAD_MAX];
			size_t length;
		};

		// Survives ESP.restart() (but not power loss), so the boot message
		// can say why we restarted ourselves.
		// Bump the magic whenever RtcNote's layout changes.
		const uint32_t RTC_NOTE_MAGIC = 0x6d696c6c;
		enum RestartCause : uint32_t { RESTART_WIFI = 1, RESTART_BROKER = 2 };
		struct RtcNote {
			uint32_t magic;
			uint32_t cause;
			uint32_t downMs;
			uint32_t lastDisconnectReason;
		};
		RTC_NOINIT_ATTR RtcNote rtcNote;

		WiFiClient wifiClient;
		PubSubClient client(wifiClient);

		QueueHandle_t inboundQueue;
		QueueHandle_t outboundQueue;

		void (*topicHandler)(String topic, String payload) = nullptr;
		bool (*onConnectHandler)() = nullptr;

		volatile bool restartAllowed = false;
		volatile uint32_t lastMainLoopMs = 0;

		// Incremented by the network task on each successful broker connect;
		// Update() compares against handledConnectSeq to fire onConnectHandler.
		volatile uint32_t connectSeq = 0;
		uint32_t handledConnectSeq = 0;

		// Diagnostics counters. Written from various tasks, read by the
		// network task for the heartbeat; torn reads are acceptable.
		volatile uint32_t lastDisconnectReason = 0;
		volatile uint32_t wifiOutages = 0;
		volatile uint32_t wifiKicks = 0;
		volatile uint32_t brokerKicks = 0;
		volatile uint32_t mqttConnects = 0;
		volatile uint32_t inboundDropped = 0;
		volatile uint32_t outboundDropped = 0;
		volatile uint32_t publishFailed = 0;
		volatile uint32_t connAborts = 0;

		// Boot info, captured in Init(), published once on first connect.
		esp_reset_reason_t resetReason;
		uint32_t bootCount = 0;
		bool rtcNoteValid = false;
		RtcNote bootRtcNote;
		bool bootPublished = false;

		// Network task state.
		bool wifiUp = false;
		bool mqttUp = false;
		unsigned long wifiDownSince = 0;
		unsigned long lastWifiKick = 0;
		unsigned long lastMqttAttempt = 0;
		// Set while wifi is up but the broker can't be reached.
		bool brokerDown = false;
		unsigned long brokerDownSince = 0;
		unsigned long lastBrokerKick = 0;

		const char *resetReasonStr(esp_reset_reason_t r) {
			switch (r) {
				case ESP_RST_POWERON: return "POWERON";
				case ESP_RST_EXT: return "EXT";
				case ESP_RST_SW: return "SW";
				case ESP_RST_PANIC: return "PANIC";
				case ESP_RST_INT_WDT: return "INT_WDT";
				case ESP_RST_TASK_WDT: return "TASK_WDT";
				case ESP_RST_WDT: return "WDT";
				case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
				case ESP_RST_BROWNOUT: return "BROWNOUT";
				case ESP_RST_SDIO: return "SDIO";
				default: return "UNKNOWN";
			}
		}

		// Runs on the mqtt task. Only enqueues the message; state mutation
		// happens later on the main loop via Update(), so app state is never
		// touched concurrently from both cores.
		void onMessage(char *topic, byte *payload, unsigned int length) {
			InboundMsg msg;
			strncpy(msg.topic, topic, TOPIC_MAX - 1);
			msg.topic[TOPIC_MAX - 1] = '\0';

			size_t n = length < INBOUND_PAYLOAD_MAX - 1 ? length : INBOUND_PAYLOAD_MAX - 1;
			memcpy(msg.payload, payload, n);
			msg.payload[n] = '\0';

			if (xQueueSend(inboundQueue, &msg, 0) != pdTRUE) {
				inboundDropped++;
			}
		}

		// Runs on the arduino event task. Reason codes: 200 BEACON_TIMEOUT
		// and 201 NO_AP_FOUND point at signal; 2 AUTH_EXPIRE, 4 ASSOC_EXPIRE,
		// 15 4WAY_HANDSHAKE_TIMEOUT etc. point at the router/association.
		void onWifiDisconnected(arduino_event_id_t, arduino_event_info_t info) {
			uint8_t reason = info.wifi_sta_disconnected.reason;
			// 8 = ASSOC_LEAVE, which is us calling WiFi.disconnect().
			if (reason == WIFI_REASON_ASSOC_LEAVE) {
				return;
			}
			lastDisconnectReason = reason;
		}

		// A failed publish means the socket couldn't take data for ~10s
		// (WiFiClient::write retries a 1s select 10 times, then gives up
		// without closing the socket). Treat the connection as dead and drop
		// it, so the normal reconnect path takes over, rather than blocking
		// another 10s on every subsequent publish.
		void abandonConnection(const char *why) {
			connAborts++;
			Serial.println(String("abandoning MQTT connection: ") + why);
			// stop() rather than client.disconnect(): no DISCONNECT packet, so
			// the broker still fires the last-will.
			wifiClient.stop();
		}

		// Publishes directly from the network task, abandoning the connection
		// on failure.
		bool publishOrAbandon(const char *topic, const uint8_t *payload, size_t length, bool retained = false) {
			if (client.publish(topic, payload, length, retained)) {
				return true;
			}
			publishFailed++;
			abandonConnection(topic);
			return false;
		}

		bool publishOrAbandon(const char *topic, const char *payload, bool retained = false) {
			return publishOrAbandon(topic, (const uint8_t *) payload, strlen(payload), retained);
		}

		void publishBoot() {
			char buf[384];
			char note[128] = "";
			if (rtcNoteValid) {
				snprintf(note, sizeof(note),
					",\"restart_cause\":\"%s\",\"restart_down_ms\":%lu,\"restart_wifi_reason\":%lu",
					bootRtcNote.cause == RESTART_BROKER ? "broker" : "wifi",
					(unsigned long) bootRtcNote.downMs, (unsigned long) bootRtcNote.lastDisconnectReason);
			}
			snprintf(buf, sizeof(buf),
				"{\"reset_reason\":\"%s\",\"boots\":%lu,\"client_id\":\"%s\",\"ip\":\"%s\",\"gw\":\"%s\",\"mac\":\"%s\",\"built\":\"%s %s\"%s}",
				resetReasonStr(resetReason), (unsigned long) bootCount, mqttClientId,
				WiFi.localIP().toString().c_str(), WiFi.gatewayIP().toString().c_str(),
				WiFi.macAddress().c_str(), __DATE__, __TIME__, note);
			bootPublished = publishOrAbandon(TOPIC_BOOT, buf, true);
		}

		void publishHeartbeat() {
			uint32_t last = lastMainLoopMs;
			unsigned long now = millis();
			unsigned long loopAge = now >= last ? now - last : 0;

			char buf[384];
			snprintf(buf, sizeof(buf),
				"{\"ip\":\"%s\",\"up_s\":%lu,\"rssi\":%d,\"heap\":%lu,\"min_heap\":%lu,\"loop_age_ms\":%lu,"
				"\"wifi_outages\":%lu,\"wifi_kicks\":%lu,\"broker_kicks\":%lu,\"last_disc_reason\":%lu,\"mqtt_connects\":%lu,"
				"\"drop_in\":%lu,\"drop_out\":%lu,\"pub_fail\":%lu,\"conn_aborts\":%lu}",
				WiFi.localIP().toString().c_str(), now / 1000, (int) WiFi.RSSI(),
				(unsigned long) ESP.getFreeHeap(), (unsigned long) ESP.getMinFreeHeap(), loopAge,
				(unsigned long) wifiOutages, (unsigned long) wifiKicks, (unsigned long) brokerKicks,
				(unsigned long) lastDisconnectReason, (unsigned long) mqttConnects,
				(unsigned long) inboundDropped, (unsigned long) outboundDropped,
				(unsigned long) publishFailed, (unsigned long) connAborts);
			publishOrAbandon(TOPIC_HEARTBEAT, buf);
		}

		// Records why we're restarting (it survives ESP.restart(), and is
		// reported in the next boot message), then restarts.
		void restartChip(RestartCause cause, unsigned long downMs) {
			rtcNote.magic = RTC_NOTE_MAGIC;
			rtcNote.cause = cause;
			rtcNote.downMs = downMs;
			rtcNote.lastDisconnectReason = lastDisconnectReason;
			delay(100);
			ESP.restart();
		}

		// Forces a fresh association; maintainWifi() takes over from the
		// resulting disconnect.
		void kickWifi() {
			WiFi.disconnect();
			WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
		}

		// Returns true if wifi is connected. Otherwise drives recovery:
		// periodically forces a fresh association, and restarts the chip
		// (when allowed) after a prolonged outage.
		bool maintainWifi(unsigned long now) {
			if (WiFi.status() == WL_CONNECTED) {
				if (!wifiUp) {
					wifiUp = true;
					Serial.println("wifi up after " + String(now - wifiDownSince) + "ms, rssi=" +
						String(WiFi.RSSI()) + ", ip=" + WiFi.localIP().toString());
				}
				return true;
			}

			if (wifiUp) {
				wifiUp = false;
				wifiOutages++;
				wifiDownSince = now;
				lastWifiKick = now;
				// Drop the dead socket without sending DISCONNECT, so the
				// broker still fires the last-will if it hasn't already.
				wifiClient.stop();
				Serial.println("wifi down, status=" + String(WiFi.status()) +
					", last reason=" + String(lastDisconnectReason));
			}

			if (now - wifiDownSince >= WIFI_RESTART_MS && restartAllowed) {
				Serial.println("wifi down for " + String(now - wifiDownSince) + "ms, restarting");
				restartChip(RESTART_WIFI, now - wifiDownSince);
			}

			if (now - lastWifiKick >= WIFI_KICK_MS) {
				lastWifiKick = now;
				wifiKicks++;
				Serial.println("wifi still down after " + String(now - wifiDownSince) +
					"ms, forcing reconnect");
				kickWifi();
			}
			return false;
		}

		// Returns true if connected to the broker; otherwise attempts a
		// connect at most every MQTT_RETRY_MS. Never blocks for long, so wifi
		// recovery and diagnostics keep running during a broker outage.
		bool maintainMqtt(unsigned long now) {
			if (client.connected()) {
				brokerDown = false;
				return true;
			}

			if (!brokerDown) {
				brokerDown = true;
				brokerDownSince = now;
				lastBrokerKick = now;
			}

			if (mqttUp) {
				mqttUp = false;
				Serial.println("MQTT disconnected, rc=" + String(client.state()) +
					", rssi=" + String(WiFi.RSSI()));
			}

			if (now - lastMqttAttempt < MQTT_RETRY_MS) {
				return false;
			}
			lastMqttAttempt = now;

			Serial.print("connecting to MQTT broker...");
			if (!client.connect(mqttClientId, TOPIC_ONLINE, 1, true, "0")) {
				Serial.println("failed, rc=" + String(client.state()));
				// brokerDownSince is deliberately not reset by kicks, so the
				// restart fires on total time without the broker.
				unsigned long downFor = millis() - brokerDownSince;
				if (downFor >= BROKER_RESTART_MS && restartAllowed) {
					Serial.println("broker unreachable for " + String(downFor) + "ms, restarting");
					restartChip(RESTART_BROKER, downFor);
				}
				if (millis() - lastBrokerKick >= BROKER_WIFI_KICK_MS) {
					lastBrokerKick = millis();
					brokerKicks++;
					Serial.println("broker unreachable for " + String(downFor) +
						"ms with wifi up, forcing wifi reconnect");
					kickWifi();
				}
				return false;
			}
			Serial.println("connected as " + String(mqttClientId));
			brokerDown = false;
			mqttUp = true;
			mqttConnects++;
			// Disable Nagle so small publishes go out immediately rather than
			// being batched into bursts. Must be set on the live socket, so
			// it's redone on every reconnect.
			wifiClient.setNoDelay(true);
			client.subscribe(TOPIC_SUBSCRIBE_WILDCARD);
			if (!publishOrAbandon(TOPIC_ONLINE, "1", true)) {
				return false;
			}
			if (!bootPublished) {
				publishBoot();
			}
			connectSeq++;
			return true;
		}

		// All PubSubClient socket I/O (connect/loop/publish) happens
		// exclusively from this task, pinned to core 0, so it's never touched
		// concurrently from the stepper control loop on core 1.
		void task(void *) {
			unsigned long lastHeartbeat = 0;
			for (;;) {
				unsigned long now = millis();
				if (!maintainWifi(now) || !maintainMqtt(now)) {
					vTaskDelay(pdMS_TO_TICKS(100));
					continue;
				}

				client.loop();

				// Bounded, and stops at the first failure. Previously this drained
				// until empty: with a stalled link each publish blocked ~10s while
				// the main loop enqueued >=1 msg/s, so it never exited, never ran
				// client.loop() or reconnect, and the robot stayed offline.
				OutboundMsg out;
				bool ok = true;
				for (int i = 0; ok && i < MAX_PUBLISH_PER_PASS &&
						xQueueReceive(outboundQueue, &out, 0) == pdTRUE; i++) {
					ok = publishOrAbandon(out.topic, out.payload, out.length);
				}

				if (ok && now - lastHeartbeat >= HEARTBEAT_MS) {
					lastHeartbeat = now;
					publishHeartbeat();
				}

				vTaskDelay(1);  // yield so WiFi/idle tasks on this core get scheduled
			}
		}

		bool enqueue(const OutboundMsg &out) {
			if (xQueueSend(outboundQueue, &out, 0) != pdTRUE) {
				outboundDropped++;
				return false;
			}
			return true;
		}
	}

	void Init() {
		resetReason = esp_reset_reason();
		rtcNoteValid = resetReason == ESP_RST_SW && rtcNote.magic == RTC_NOTE_MAGIC;
		bootRtcNote = rtcNote;
		rtcNote.magic = 0;

		Preferences preferences;
		preferences.begin("outer", false);
		bootCount = preferences.getUInt("boots", 0) + 1;
		preferences.putUInt("boots", bootCount);
		preferences.end();
		Serial.println("boot " + String(bootCount) + ", reset reason " + resetReasonStr(resetReason));

		inboundQueue = xQueueCreate(16, sizeof(InboundMsg));
		// Deep enough to absorb log bursts (wake-up, IK debug) from the ~60kHz
		// main loop, and to buffer a few seconds of output across a reconnect.
		outboundQueue = xQueueCreate(64, sizeof(OutboundMsg));

		WiFi.onEvent(onWifiDisconnected, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
		WiFi.mode(WIFI_STA);
		// Disable modem power save. By default the radio sleeps between AP
		// beacons, which adds latency and drops packets with some routers.
		WiFi.setSleep(false);
		WiFi.setHostname("milkelangelo-outer");
		uint8_t mac[6];
		WiFi.macAddress(mac);
		snprintf(mqttClientId, sizeof(mqttClientId), "%s-%02x%02x%02x",
			MQTT_CLIENT_ID_PREFIX, mac[3], mac[4], mac[5]);
		WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
		Serial.print("connecting to " + String(WIFI_SSID));
		unsigned long start = millis();
		while (WiFi.status() != WL_CONNECTED && millis() - start < INIT_WIFI_WAIT_MS) {
			delay(500);
			Serial.print(".");
		}
		Serial.println();
		if (WiFi.status() == WL_CONNECTED) {
			wifiUp = true;
			Serial.print("connected, IP address: ");
			Serial.println(WiFi.localIP());
		} else {
			// The network task takes over recovery from here.
			wifiUp = false;
			wifiDownSince = millis();
			lastWifiKick = wifiDownSince;
			Serial.println("wifi not connected yet, continuing; network task will keep trying");
		}
		Serial.print("MAC address: ");
		Serial.println(WiFi.macAddress());

		client.setBufferSize(512);
		client.setServer(MQTT_BROKER, MQTT_PORT);
		client.setCallback(onMessage);
		// PubSubClient busy-waits (without yielding) for the CONNACK and for
		// the rest of partially received packets, for up to this many seconds.
		// It must stay below the 5s task watchdog, or a slow/dropped broker
		// connection starves IDLE0 and the watchdog aborts the whole chip.
		client.setSocketTimeout(2);

		lastMainLoopMs = millis();
		lastMqttAttempt = millis() - MQTT_RETRY_MS;  // attempt immediately

		xTaskCreatePinnedToCore(task, "mqtt", 8192, nullptr, 1, nullptr, 0);
	}

	void SetTopicHandler(void (*f)(String topic, String payload)) {
		topicHandler = f;
	}

	void SetOnConnectHandler(bool (*f)()) {
		onConnectHandler = f;
	}

	void SetRestartAllowed(bool allowed) {
		restartAllowed = allowed;
	}

	void Update() {
		lastMainLoopMs = millis();

		uint32_t seq = connectSeq;
		if (seq != handledConnectSeq) {
			if (onConnectHandler == nullptr || onConnectHandler()) {
				handledConnectSeq = seq;
			}
		}

		if (topicHandler == nullptr) {
			return;
		}
		InboundMsg msg;
		while (xQueueReceive(inboundQueue, &msg, 0) == pdTRUE) {
			topicHandler(String(msg.topic), String(msg.payload));
		}
	}

	bool Publish(const char *topic, const String &payload) {
		OutboundMsg out;
		strncpy(out.topic, topic, TOPIC_MAX - 1);
		out.topic[TOPIC_MAX - 1] = '\0';

		size_t n = payload.length() < OUTBOUND_PAYLOAD_MAX ? payload.length() : OUTBOUND_PAYLOAD_MAX;
		memcpy(out.payload, payload.c_str(), n);
		out.length = n;

		return enqueue(out);
	}

	bool PublishProto(const char *topic, const pb_msgdesc_t *fields, const void *src_struct) {
		OutboundMsg out;
		strncpy(out.topic, topic, TOPIC_MAX - 1);
		out.topic[TOPIC_MAX - 1] = '\0';

		pb_ostream_t stream = pb_ostream_from_buffer(out.payload, OUTBOUND_PAYLOAD_MAX);
		if (!pb_encode(&stream, fields, src_struct)) {
			Serial.println("pb_encode failed in Mqtt::PublishProto");
			return false;
		}
		out.length = stream.bytes_written;

		return enqueue(out);
	}
}
