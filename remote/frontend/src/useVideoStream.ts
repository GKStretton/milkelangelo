import { useEffect, useRef, useState } from "react";
import { type ReceiverEvent, WebRTCReceiver } from "./webrtc";

// Signalling goes through goo on this page's origin (/video), so it works
// wherever the page does. VITE_WEBRTC_URL points straight at MediaMTX instead,
// for development: it knows nothing of sessions.
const DIRECT_URL: string | undefined = import.meta.env.VITE_WEBRTC_URL;
const VIDEO_BASE =
	DIRECT_URL ??
	`${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/video`;

// goo reads the token from the websocket protocols, see goo/publicapi/video.go
const protocolsFor = (token: string) => (DIRECT_URL ? [] : ["milkelangelo", `token.${token}`]);

export type VideoStatus =
	| { phase: "loading"; step: string }
	| { phase: "playing" }
	// the receiver keeps retrying; step shows how the retry is going
	| { phase: "error"; message: string; step?: string };

// Plays a MediaMTX stream into the returned video ref, with its status.
export function useVideoStream(stream: string, token: string) {
	const ref = useRef<HTMLVideoElement>(null);
	const [status, setStatus] = useState<VideoStatus>({
		phase: "loading",
		step: "Connecting to the camera",
	});

	useEffect(() => {
		const video = ref.current;
		if (!video) return;

		const onEvent = (e: ReceiverEvent) =>
			setStatus((prev) => {
				if (e.kind === "error") return { phase: "error", message: e.message };
				if (e.kind === "resumed") return { phase: "playing" };
				// while retrying after an error, keep the error visible
				if (prev.phase === "error") return { ...prev, step: e.step };
				return { phase: "loading", step: e.step };
			});
		const receiver = new WebRTCReceiver(
			`${VIDEO_BASE}/${stream}/ws`,
			token,
			protocolsFor(token),
			video,
			onEvent,
		);

		// loadeddata fires once the first frame is decoded
		const onFrame = () => {
			receiver.playing();
			setStatus({ phase: "playing" });
		};
		video.addEventListener("loadeddata", onFrame);
		return () => {
			receiver.stop();
			video.removeEventListener("loadeddata", onFrame);
		};
	}, [stream, token]);

	return { ref, status };
}
