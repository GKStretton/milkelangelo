import { useEffect, useState } from "react";
import { TOKEN_HEADER } from "./api";
import type { RemoteState } from "./types";

const RETRY_DELAY_MS = 2000;

// Follows /api/events while there's a token. It's read with fetch rather
// than EventSource, which can't send the token header. Reconnects after
// errors.
export function useRemoteState(token: string | null) {
	const [state, setState] = useState<RemoteState | null>(null);
	const [connected, setConnected] = useState(false);

	useEffect(() => {
		if (!token) {
			setState(null);
			setConnected(false);
			return;
		}
		const ctrl = new AbortController();
		let retry: number | null = null;

		const follow = async () => {
			try {
				const res = await fetch("/api/events", {
					headers: { [TOKEN_HEADER]: token },
					cache: "no-store",
					signal: ctrl.signal,
				});
				if (!res.ok || !res.body) throw new Error(`status ${res.status}`);

				const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
				let buf = "";
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					buf += value;
					// events are separated by a blank line
					let end = buf.indexOf("\n\n");
					while (end >= 0) {
						onEvent(buf.slice(0, end));
						buf = buf.slice(end + 2);
						end = buf.indexOf("\n\n");
					}
				}
			} catch {
				// aborted, or a network error
			}
			if (ctrl.signal.aborted) return;
			setConnected(false);
			retry = window.setTimeout(follow, RETRY_DELAY_MS);
		};

		const onEvent = (raw: string) => {
			let event = "";
			let data = "";
			for (const line of raw.split("\n")) {
				if (line.startsWith("event: ")) event = line.slice(7);
				else if (line.startsWith("data: ")) data += line.slice(6);
			}
			if (event !== "state") return;
			try {
				setState(JSON.parse(data));
				setConnected(true);
			} catch {
				// ignore a malformed event
			}
		};

		follow();
		return () => {
			ctrl.abort();
			if (retry !== null) window.clearTimeout(retry);
		};
	}, [token]);

	return { state, connected };
}
