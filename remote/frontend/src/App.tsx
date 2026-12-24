import { useEffect } from "react";
import Bowl from "./Bowl";
import BowlSpeed from "./BowlSpeed";
import FrontView from "./FrontView";
import RequestAccess from "./RequestAccess";
import type { DispenseState, GooState, RemoteState, VialProfile } from "./types";
import { useAccess } from "./useAccess";
import { useControl } from "./useControl";
import { useRemoteState } from "./useRemoteState";

interface Vial {
	position: number;
	profile: VialProfile;
}

function vialsOf(gs: GooState | undefined): Vial[] {
	return Object.entries(gs?.VialProfiles ?? {})
		.filter((e): e is [string, VialProfile] => e[1] !== null)
		.map(([pos, profile]) => ({ position: Number(pos), profile }))
		.sort((a, b) => a.position - b.position);
}

// drops left in the pipette, or µl if the vial's drop volume is unknown
function remainingText(holding: DispenseState, vial: Vial | undefined): string {
	const dropUl = vial?.profile.DropVolumeUl ?? 0;
	if (dropUl <= 0) return `${holding.VolumeRemainingUl.toFixed(0)} µl left`;
	// a part drop still counts as one; the margin absorbs float error
	const drops = Math.max(0, Math.ceil(holding.VolumeRemainingUl / dropUl - 0.01));
	return `${drops} ${drops === 1 ? "drop" : "drops"} left`;
}

export default function App() {
	const access = useAccess();
	const remote = useRemoteState(access.token);
	const live = remote.connected && !!remote.state?.GooState;

	return (
		<div className="page">
			<header className="bar">
				<h1>Milkelangelo</h1>
				{access.token && (
					<span className={`pill ${live ? "live" : ""}`}>{live ? "Live" : "Offline"}</span>
				)}
			</header>
			{access.token ? (
				<Console
					token={access.token}
					name={access.name}
					onLeave={access.leave}
					state={remote.state}
					connected={remote.connected}
				/>
			) : (
				<RequestAccess access={access} />
			)}
		</div>
	);
}

interface ConsoleProps {
	token: string;
	name: string;
	onLeave: () => void;
	state: RemoteState | null;
	connected: boolean;
}

// the controls, for the approved visitor
function Console({ token, name, onLeave, state, connected }: ConsoleProps) {
	const control = useControl(token);
	const gs = state?.GooState;

	const vials = vialsOf(gs);
	const holding =
		gs?.DispenseState && !gs.DispenseState.Completed ? gs.DispenseState : null;
	const heldVial = vials.find((v) => v.position === holding?.VialNumber);

	const live = connected && !!gs;
	const enabled = live && gs.ControlEnabled;
	const asleep = live && gs.Status === "sleeping";
	const mine = enabled;
	const canCollect = mine && gs.WaitingForCollection && !control.pending;
	const canDispense = mine && gs.WaitingForDispense && !control.pending;
	const canSpin = mine && !asleep;

	// Space drops, number keys pick a vial
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.target instanceof HTMLButtonElement && e.key === " ") return;
			if (e.key === " " && canDispense && gs) {
				e.preventDefault();
				control.dispense(gs.X, gs.Y);
			}
			const vial = vials.find((v) => String(v.position) === e.key);
			if (vial && canCollect) control.collect(vial.position, vial.profile.Name);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	let status: { tone: "off" | "wait" | "go"; text: string };
	if (!connected) status = { tone: "off", text: "Can't reach the robot. Retrying…" };
	else if (!gs) status = { tone: "wait", text: "Connecting…" };
	else if (!gs.ControlEnabled) status = { tone: "off", text: "Remote control is switched off" };
	else if (asleep) status = { tone: "off", text: "The robot is asleep" };
	else if (gs.WaitingForCollection) status = { tone: "go", text: "Pick a colour" };
	else if (gs.WaitingForDispense)
		status = { tone: "go", text: "Click the bowl to aim, then drop" };
	else status = { tone: "wait", text: "Working…" };

	return (
		<main className="layout">
				<section className="stage">
					<Bowl
						token={token}
						x={gs?.X ?? 0}
						y={gs?.Y ?? 0}
						canAim={canDispense}
						onAim={control.goTo}
					/>
					<FrontView token={token} />
				</section>

				<aside className="panel">
					<div className={`status ${status.tone}`} aria-live="polite">
						{status.text}
					</div>

					<div className="session">
						<p className="muted">You're controlling the robot</p>
						<button type="button" className="quiet" onClick={onLeave}>
							Leave
						</button>
					</div>

					<div className="group">
						<h2>Colours</h2>
						{vials.length === 0 ? (
							<p className="muted">No colours loaded</p>
						) : (
							<div className="vials">
								{vials.map((v) => (
									<button
										type="button"
										key={v.position}
										className={`vial ${heldVial === v ? "held" : ""}`}
										disabled={!canCollect}
										onClick={() => control.collect(v.position, v.profile.Name)}
									>
										<span
											className="swatch"
											style={{ background: v.profile.Colour || "currentColor" }}
										/>
										<span className="vial-name">{v.profile.Name}</span>
										<kbd>{v.position}</kbd>
									</button>
								))}
							</div>
						)}
					</div>

					<div className="group">
						<h2>Pipette</h2>
						<p className="readout">
							{holding ? (
								<>
									{heldVial?.profile.Name ?? `Vial ${holding.VialNumber}`}
									<span className="muted"> · {remainingText(holding, heldVial)}</span>
								</>
							) : (
								<span className="muted">Empty</span>
							)}
						</p>
						<button
							type="button"
							className="primary drop"
							disabled={!canDispense}
							onClick={() => gs && control.dispense(gs.X, gs.Y)}
						>
							Drop <kbd>Space</kbd>
						</button>
					</div>

					<BowlSpeed
						speed={gs?.BowlSpeed ?? 0}
						disabled={!canSpin}
						onSet={control.setBowlSpeed}
					/>

					{control.notice && (
						<div className={`notice ${control.notice.tone}`} role="status">
							{control.notice.text}
						</div>
					)}
				</aside>
		</main>
	);
}
