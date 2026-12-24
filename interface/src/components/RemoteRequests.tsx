import { Box, Button, Chip, Paper, Stack, Typography } from "@mui/material";
import { useContext, useEffect, useState } from "react";
import MqttContext from "../util/mqttContext";
import {
	TOPIC_REMOTE_APPROVE,
	TOPIC_REMOTE_DENY,
	TOPIC_REMOTE_REQUESTS_GET,
	TOPIC_REMOTE_REQUESTS_RESP,
} from "../topics_backend/topics_backend";

// Mirrors requestInfo in goo/publicapi/access.go
interface RemoteRequest {
	Id: string;
	// typed by the visitor, unverified
	Name: string;
	Country: string;
	RequestedAt: string;
	Status: "pending" | "approved";
}

function parse(msg: Buffer | undefined): RemoteRequest[] {
	if (!msg) return [];
	try {
		const list = JSON.parse(msg.toString())?.Requests;
		return Array.isArray(list) ? list : [];
	} catch {
		return [];
	}
}

function waited(since: string, now: number): string {
	const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

// People asking to control the robot from the remote page, and who has it.
// goo publishes the list whenever it changes.
export default function RemoteRequests() {
	const { client: c, messages } = useContext(MqttContext);
	const [now, setNow] = useState(Date.now());

	useEffect(() => {
		if (!c || !c.connected) return;
		c.subscribe(TOPIC_REMOTE_REQUESTS_RESP, () => {
			c.publish(TOPIC_REMOTE_REQUESTS_GET, "");
		});
	}, [c?.connected]);

	useEffect(() => {
		const t = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(t);
	}, []);

	const requests = parse(messages[TOPIC_REMOTE_REQUESTS_RESP]);
	const controller = requests.find((r) => r.Status === "approved");
	const pending = requests.filter((r) => r.Status === "pending");

	const label = (r: RemoteRequest) => (
		<>
			<Typography component="span" sx={{ fontWeight: 600 }}>
				{r.Name || "(no name)"}
			</Typography>
			{r.Country && <Chip label={r.Country} size="small" sx={{ ml: 1 }} />}
			<Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
				{waited(r.RequestedAt, now)}
			</Typography>
		</>
	);

	return (
		<Paper variant="outlined" sx={{ p: 1.5, m: 1 }}>
			<Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
				Remote access
			</Typography>

			<Box sx={{ my: 1 }}>
				{controller ? (
					<Stack direction="row" alignItems="center" spacing={1}>
						<Typography component="span" color="success.main">
							In control:
						</Typography>
						<Box component="span">{label(controller)}</Box>
						<Button
							size="small"
							color="error"
							variant="outlined"
							onClick={() => c?.publish(TOPIC_REMOTE_DENY, controller.Id)}
						>
							Revoke
						</Button>
					</Stack>
				) : (
					<Typography color="text.secondary">Nobody in control</Typography>
				)}
			</Box>

			{pending.length === 0 ? (
				<Typography color="text.secondary">No one waiting</Typography>
			) : (
				<Stack spacing={0.5}>
					{pending.map((r) => (
						<Stack key={r.Id} direction="row" alignItems="center" spacing={1}>
							<Box component="span" sx={{ flexGrow: 1 }}>
								{label(r)}
							</Box>
							<Button
								size="small"
								variant="contained"
								disabled={!!controller}
								title={controller ? "Revoke whoever's in control first" : undefined}
								onClick={() => c?.publish(TOPIC_REMOTE_APPROVE, r.Id)}
							>
								Approve
							</Button>
							<Button
								size="small"
								onClick={() => c?.publish(TOPIC_REMOTE_DENY, r.Id)}
							>
								Deny
							</Button>
						</Stack>
					))}
				</Stack>
			)}
		</Paper>
	);
}
