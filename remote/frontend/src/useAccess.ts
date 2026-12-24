import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

// goo drops a session after 10s without renewal, so closing the page ends it
const RENEW_INTERVAL_MS = 3000;
// kept per tab, so a refresh doesn't lose your place
const STORAGE_KEY = "milkelangelo-session";

export type AccessPhase =
	// nothing asked yet, or the last request ended
	| "idle"
	// sending the request, or checking a stored one
	| "asking"
	| "pending"
	| "approved";

interface Stored {
	token: string;
	name: string;
}

function load(): Stored | null {
	try {
		const s = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
		return typeof s?.token === "string" ? { token: s.token, name: String(s.name ?? "") } : null;
	} catch {
		return null;
	}
}

function save(s: Stored | null) {
	try {
		if (s) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s));
		else sessionStorage.removeItem(STORAGE_KEY);
	} catch {
		// storage can be unavailable, e.g. in some private modes
	}
}

// Asks goo for control and follows the request until it's approved, denied
// or ended.
export function useAccess() {
	const [stored, setStored] = useState<Stored | null>(load);
	const [phase, setPhase] = useState<AccessPhase>(stored ? "asking" : "idle");
	// why the last request ended, or why asking failed
	const [message, setMessage] = useState<string | null>(null);
	const phaseRef = useRef(phase);
	phaseRef.current = phase;

	const end = useCallback((why: string | null) => {
		save(null);
		setStored(null);
		setPhase("idle");
		setMessage(why);
	}, []);

	// keep the session alive, and learn when it's decided
	useEffect(() => {
		if (!stored) return;
		let stopped = false;

		const renew = async () => {
			const res = await api.session(stored.token);
			if (stopped) return;
			if (res.ok) {
				switch (res.data?.status) {
					case "pending":
						setPhase("pending");
						return;
					case "approved":
						setPhase("approved");
						return;
					case "denied":
						end("Sorry, your request wasn't accepted this time.");
						return;
					case "revoked":
						end("Thank you for using Milkelangelo!");
						return;
				}
			} else if (res.status === 403) {
				end(
					phaseRef.current === "approved"
						? "You lost control of the robot."
						: "Your request expired. You can ask again.",
				);
			}
			// otherwise a network blip: try again next time
		};

		renew();
		const interval = window.setInterval(renew, RENEW_INTERVAL_MS);
		return () => {
			stopped = true;
			window.clearInterval(interval);
		};
	}, [stored, end]);

	const ask = useCallback(async (name: string) => {
		setPhase("asking");
		setMessage(null);
		const res = await api.request(name.trim());
		if (res.ok && res.data?.token) {
			const s = { token: res.data.token, name: name.trim() };
			save(s);
			setStored(s);
			setPhase("pending");
		} else {
			setPhase("idle");
			setMessage(res.message || "Couldn't send your request");
		}
	}, []);

	// cancel a request, or give up control
	const leave = useCallback(async () => {
		const token = stored?.token;
		end(null);
		if (token) await api.release(token);
	}, [stored, end]);

	return {
		phase,
		token: phase === "approved" ? (stored?.token ?? null) : null,
		name: stored?.name ?? "",
		message,
		ask,
		leave,
	};
}
