import { useState } from "react";
import type { useAccess } from "./useAccess";

const MAX_NAME = 64;

// What visitors see until they're let in: ask, then wait.
export default function RequestAccess({ access }: { access: ReturnType<typeof useAccess> }) {
	const [name, setName] = useState(access.name);

	if (access.phase === "pending") {
		return (
			<main className="gate">
				<div className="gate-card" aria-live="polite">
					<h2>Waiting to be let in…</h2>
					<p className="muted">
						Your request has been sent{access.name ? ` as ${access.name}` : ""}. Keep this page
						open: it'll switch to the controls as soon as you're approved.
					</p>
					<div className="spinner" aria-hidden="true" />
					<button type="button" className="quiet" onClick={access.leave}>
						Cancel request
					</button>
				</div>
			</main>
		);
	}

	const busy = access.phase === "asking";
	return (
		<main className="gate">
			<form
				className="gate-card"
				onSubmit={(e) => {
					e.preventDefault();
					if (!busy) access.ask(name);
				}}
			>
				<h2>Milkelangelo</h2>
				<p className="muted">
					Remote control interface.
				</p>
				<label className="field">
					<span>Your name (optional)</span>
					<input
						type="text"
						value={name}
						maxLength={MAX_NAME}
						autoComplete="nickname"
						onChange={(e) => setName(e.target.value)}
						disabled={busy}
					/>
				</label>
				<button type="submit" className="primary" disabled={busy}>
					{busy ? "Sending…" : "Request access"}
				</button>
				{access.message && (
					<p className="notice info" role="status">
						{access.message}
					</p>
				)}
			</form>
		</main>
	);
}
