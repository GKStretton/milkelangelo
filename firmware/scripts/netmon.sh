#!/bin/bash
# netmon.sh: long-running, timestamped network diagnostics for the robot.
# Leave it running until the robot next stops responding, then line up the
# logs around that time.
#
# usage: scripts/netmon.sh <esp32-ip> [router-ip] [broker-host]
#   esp32-ip:    the "ip" field of the retained mega/d/boot message
#   router-ip:   the "gw" field of mega/d/boot (default: skip)
#   broker-host: default 192.168.1.102
#
# Writes to $NETMON_DIR (default ~/milkelangelo-netmon/<timestamp>/):
#   mqtt.log         diagnostics + log topics (mega/d/#, mega/l/#)
#   ping-esp.log     pings to the ESP32 (-O prints missed replies)
#   ping-router.log  pings to the mini router
#
# Broker-side connect/disconnect/timeout events are in the mosquitto
# container's stdout:  docker compose logs -t mqtt

set -euo pipefail

ESP_IP="${1:?usage: $0 <esp32-ip> [router-ip] [broker-host]}"
ROUTER_IP="${2:-}"
BROKER="${3:-192.168.1.102}"
DIR="${NETMON_DIR:-$HOME/milkelangelo-netmon/$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$DIR"

trap 'kill $(jobs -p) 2>/dev/null' EXIT

# %I = ISO-8601 receive time, %r = retained flag, %t = topic, %p = payload
mosquitto_sub -h "$BROKER" -v -F '%I %r %t %p' \
	-t 'mega/d/#' -t 'mega/l/#' >>"$DIR/mqtt.log" 2>&1 &

ping -D -O -i 1 "$ESP_IP" >>"$DIR/ping-esp.log" 2>&1 &

if [ -n "$ROUTER_IP" ]; then
	ping -D -O -i 1 "$ROUTER_IP" >>"$DIR/ping-router.log" 2>&1 &
fi

echo "logging to $DIR (ctrl-c to stop)"
wait
