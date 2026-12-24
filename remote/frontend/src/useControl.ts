import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

export interface Notice {
	tone: "info" | "error";
	text: string;
}

// Sends commands with the approved session's token, reporting rejections.
export function useControl(token: string | null) {
	const [pending, setPending] = useState(false);
	const [notice, setNotice] = useState<Notice | null>(null);
	const tokenRef = useRef(token);
	tokenRef.current = token;

	useEffect(() => {
		if (!notice) return;
		const t = window.setTimeout(() => setNotice(null), 5000);
		return () => window.clearTimeout(t);
	}, [notice]);

	const send = useCallback(
		async (command: (token: string) => ReturnType<typeof api.collect>, success?: string) => {
			const t = tokenRef.current;
			if (!t) return;
			setPending(true);
			const res = await command(t);
			setPending(false);
			if (res.ok) {
				if (success) setNotice({ tone: "info", text: success });
			} else {
				setNotice({ tone: "error", text: res.message });
			}
		},
		[],
	);

	return {
		pending,
		notice,
		collect: (id: number, name: string) => send((t) => api.collect(t, id), `Collecting ${name}`),
		dispense: (x: number, y: number) => send((t) => api.dispense(t, x, y)),
		goTo: (x: number, y: number) => send((t) => api.goTo(t, x, y)),
		setBowlSpeed: (speed: number) => send((t) => api.setBowlSpeed(t, speed)),
	};
}
