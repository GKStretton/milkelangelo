import {
	Box,
	Button,
	ButtonGroup,
	FormControl,
	InputLabel,
	MenuItem,
	Select,
	Slider,
	Tab,
	Tabs,
	Typography,
} from "@mui/material";
import { useContext, useEffect, useState } from "react";
import RemoteRequests from "./RemoteRequests";
import {
	Node,
	SessionStatus,
	StateReport,
	Status,
	StreamStatus,
} from "../machinepb/machine";
import {
	TOPIC_ACTOR_START,
	TOPIC_ACTOR_STATUS_GET,
	TOPIC_ACTOR_STATUS_RESP,
	TOPIC_ACTOR_STOP,
	TOPIC_SESSION_BEGIN,
	TOPIC_SESSION_END,
	TOPIC_SESSION_PAUSE,
	TOPIC_SESSION_RESUME,
	TOPIC_STREAM_END,
	TOPIC_STREAM_START,
} from "../topics_backend/topics_backend";
import {
	IK_Z_LEVEL_MM,
	TOPIC_COLLECT,
	TOPIC_DEBUG_DATA,
	TOPIC_DISPENSE,
	TOPIC_GOTO_NODE,
	TOPIC_GOTO_RING_IDLE_POS,
	TOPIC_MAINTENANCE,
	TOPIC_MARK_SAFE_TO_CALIBRATE,
	TOPIC_RINSE,
	TOPIC_SET_BOWL_STEPS_PER_SEC,
	TOPIC_SET_COVER_CLOSE,
	TOPIC_SET_COVER_OPEN,
	TOPIC_SET_IK_Z,
	TOPIC_SHUTDOWN,
	TOPIC_SLEEP,
	TOPIC_TOGGLE_MANUAL,
	TOPIC_WAKE,
} from "../topics_firmware/topics_firmware";
import {
	useBoolTopic,
	useSessionStatus,
	useStateReport,
	useStreamStatus,
	useSystemVialProfiles,
} from "../util/hooks";
import MqttContext from "../util/mqttContext";
import CollectDispense from "./CollectDispense";
import { useError } from "./ErrorManager";
import Profiles from "./Profiles";

export default function ControlGroup() {
	const error = useError();
	const [tabValue, setTabValue] = useState(0);
	const handleChange = (event: React.SyntheticEvent, newValue: number) => {
		setTabValue(newValue);
	};

	const { client: c, messages } = useContext(MqttContext);
	const stateReport: StateReport | null = useStateReport();
	const sessionStatus: SessionStatus | null = useSessionStatus();
	const streamStatus: StreamStatus | null = useStreamStatus();
	const [systemVialProfiles] = useSystemVialProfiles();

	const [dispenseVolume, setDispenseVolume] = useState(10.0);
	const [collectionVolume, setCollectionVolume] = useState(30.0);
	const [zLevel, setZLevel] = useState(parseInt(IK_Z_LEVEL_MM));
	const [bowlSpeed, setBowlSpeed] = useState(0);
	const [bowlAcceleration, setBowlAcceleration] = useState(150); // Steps per second acceleration

	useEffect(() => {
		c?.publish(TOPIC_SET_IK_Z, zLevel.toString());
	}, [c, zLevel]);

	// Create an array of marks with a 5µl interval
	const marks = Array.from({ length: 21 }, (_, i) => {
		return { value: i * 10, label: `${i * 10}µl` };
	});
	const zMarks = Array.from({ length: 21 }, (_, i) => {
		return { value: i * 5, label: `${i * 5}mm` };
	});
	const bowlSpeedMarks = Array.from({ length: 9 }, (_, i) => {
		i = i - 4; // Adjust to have negative and positive values
		return { value: i * 500, label: `${i * 500}` };
	});
	const bowlAccelMarks = Array.from({ length: 6 }, (_, i) => {
		return { value: i * 200, label: `${i * 200}` };
	});

	const isAwake: boolean =
		!!stateReport &&
		stateReport?.status !== Status.SLEEPING &&
		stateReport?.status !== Status.E_STOP_ACTIVE;

	const vials = (systemVialProfiles ? Object.keys(systemVialProfiles.vials).map(Number) : []).sort(
		(a, b) => b - a,
	);

	const collecting: boolean =
		!!stateReport && stateReport?.collectionRequest?.completed === false;
	const collectingVial =
		collecting && stateReport?.collectionRequest?.vialNumber;

	const keyDownHandler = (event: KeyboardEvent) => {
		const key = event.key;

		switch (key) {
			case "w":
				c?.publish(TOPIC_WAKE, "");
				break;
			case "s":
				c?.publish(TOPIC_SHUTDOWN, "");
				break;
			case "k":
				c?.publish(TOPIC_SLEEP, "");
				break;
		}
	};

	useEffect(() => {
		window.addEventListener("keydown", keyDownHandler);
		return () => {
			window.removeEventListener("keydown", keyDownHandler);
		};
	}, [keyDownHandler]);

	const [selectedNode, setSelectedNode] = useState<number>(Node.UNDEFINED);

	const controlEnabled = useBoolTopic(
		TOPIC_ACTOR_STATUS_GET,
		TOPIC_ACTOR_STATUS_RESP,
	);

	return (
		<>
			{controlEnabled ? (
				<Typography variant="h6" style={{ color: "red" }}>
					Remote Control Enabled
				</Typography>
			) : (
				<Typography variant="h6" style={{ color: "purple" }}>
					Remote Control Disabled
				</Typography>
			)}
			<RemoteRequests />

			<Tabs value={tabValue} onChange={handleChange}>
				<Tab label="Core" />
				<Tab label="Overrides" />
				<Tab label="Profiles" />
				<Tab label="Socials" />
			</Tabs>

			{tabValue === 0 && (
				<>
					<ButtonGroup
						size="small"
						variant="outlined"
						aria-label="outlined button group"
						sx={{ margin: 1 }}
					>
						<Button
							disabled={controlEnabled}
							onClick={() => c?.publish(TOPIC_ACTOR_START, "")}
						>
							Enable Remote Control
						</Button>
						<Button
							disabled={!controlEnabled}
							onClick={() => c?.publish(TOPIC_ACTOR_STOP, "")}
						>
							Disable Remote Control
						</Button>
					</ButtonGroup>

					<Typography variant="h6">Session</Typography>
					<Box display="flex" flexWrap="wrap" gap={1} sx={{ margin: 1 }}>
						<ButtonGroup size="small" variant="outlined" aria-label="start stream">
							<Button
								disabled={!streamStatus || streamStatus.live}
								onClick={() => c?.publish(TOPIC_STREAM_START, "")}
							>
								Start Stream
							</Button>
						</ButtonGroup>
						<ButtonGroup size="small" variant="outlined" aria-label="begin session">
							<Button
								disabled={!sessionStatus || !sessionStatus.complete || sessionStatus.paused}
								color="warning"
								onClick={() => c?.publish(TOPIC_SESSION_BEGIN, "")}
							>
								Begin Dev Session
							</Button>
							<Button
								disabled={!sessionStatus || !sessionStatus.complete || sessionStatus.paused}
								onClick={() => c?.publish(TOPIC_SESSION_BEGIN, "PRODUCTION")}
							>
								Begin Prod Session
							</Button>
						</ButtonGroup>
						<ButtonGroup size="small" variant="outlined" aria-label="robot power">
							<Button
								disabled={isAwake}
								onClick={() => c?.publish(TOPIC_WAKE, "")}
							>
								Wake
							</Button>
							<Button
								disabled={!isAwake}
								onClick={() => c?.publish(TOPIC_SHUTDOWN, "")}
							>
								Shutdown
							</Button>
							<Button
								disabled={!isAwake}
								variant="contained"
								color="error"
								onClick={() => c?.publish(TOPIC_SLEEP, "")}
							>
								Kill
							</Button>
						</ButtonGroup>
						<ButtonGroup size="small" variant="outlined" aria-label="end session">
							<Button
								disabled={!sessionStatus || sessionStatus.complete}
								onClick={() => c?.publish(TOPIC_SESSION_END, "")}
							>
								End Session
							</Button>
						</ButtonGroup>
						<ButtonGroup size="small" variant="outlined" aria-label="end stream">
							<Button
								disabled={!streamStatus || !streamStatus.live}
								onClick={() => c?.publish(TOPIC_STREAM_END, "")}
							>
								End Stream
							</Button>
						</ButtonGroup>
					</Box>
					<Box sx={{ margin: 1 }}>
						<ButtonGroup size="small" variant="outlined" aria-label="pause session">
							<Button
								disabled={!sessionStatus || sessionStatus.complete || sessionStatus.paused}
								onClick={() => c?.publish(TOPIC_SESSION_PAUSE, "")}
							>
								Pause Session
							</Button>
							<Button
								disabled={!sessionStatus || !sessionStatus.paused}
								onClick={() => c?.publish(TOPIC_SESSION_RESUME, "")}
							>
								Resume Session
							</Button>
						</ButtonGroup>
					</Box>

					<CollectDispense />

					<Typography variant="h6">Bowl Speed</Typography>
					<Slider
						value={bowlSpeed}
						onChange={(e, value) =>
							typeof value === "number" ? setBowlSpeed(value) : null
						}
						min={-2000}
						max={2000} // Adjust the max value according to your requirements
						step={50}
						marks={bowlSpeedMarks}
						valueLabelDisplay="auto"
						valueLabelFormat={(value) => `${value}steps/s`}
						aria-label="Bowl speed"
						sx={{ margin: 2, width: "50%" }}
					/>

					<Typography variant="h6">Bowl Acceleration</Typography>
					<Slider
						value={bowlAcceleration}
						onChange={(e, value) =>
							typeof value === "number" ? setBowlAcceleration(value) : null
						}
						min={0}
						max={1000}
						step={10}
						marks={bowlAccelMarks}
						valueLabelDisplay="auto"
						valueLabelFormat={(value) => `${value}steps/s²`}
						aria-label="Bowl acceleration"
						sx={{ margin: 2, width: "50%" }}
					/>

					<ButtonGroup
						size="small"
						variant="outlined"
						aria-label="bowl control buttons"
						sx={{ margin: 2 }}
					>
						<Button
							disabled={!isAwake}
							onClick={() => {
								c?.publish(TOPIC_SET_BOWL_STEPS_PER_SEC, `${bowlSpeed}, ${bowlAcceleration}`);
							}}
						>
							Send
						</Button>
						<Button
							disabled={!isAwake}
							onClick={() => {
								setBowlSpeed(0);
								c?.publish(TOPIC_SET_BOWL_STEPS_PER_SEC, `0, ${bowlAcceleration}`);
							}}
						>
							Reset
						</Button>
					</ButtonGroup>
					<br />

					<Typography variant="h6">Z-Level</Typography>
					<Slider
						value={zLevel}
						onChange={(e, value) =>
							typeof value === "number" ? setZLevel(value) : null
						}
						min={35}
						max={55} // Adjust the max value according to your requirements
						step={1}
						marks={zMarks}
						valueLabelDisplay="auto"
						valueLabelFormat={(value) => `${value}mm`}
						aria-label="Z-Level"
						sx={{ margin: 2, width: "50%" }}
					/>
					<br />
					<Button
						disabled={!isAwake}
						onClick={() => c?.publish(TOPIC_GOTO_RING_IDLE_POS, "")}
					>
						goto ring idle
					</Button>
				</>
			)}

			{tabValue === 1 && (
				<>
					<Typography variant="h6">Collection</Typography>
					<Slider
						value={collectionVolume}
						onChange={(e, value) =>
							typeof value === "number" ? setCollectionVolume(value) : null
						}
						min={1}
						max={100} // Adjust the max value according to your requirements
						step={1}
						marks={marks}
						valueLabelDisplay="auto"
						valueLabelFormat={(value) => `${value}µl`}
						aria-label="Dispense volume"
						sx={{ margin: 2, width: "50%" }}
					/>
					<ButtonGroup
						variant="outlined"
						aria-label="outlined button group"
						sx={{ margin: 2 }}
					>
						{vials.map((vial) => (
							<Button
								key={vial}
								disabled={!isAwake || collecting}
								variant={collectingVial === vial ? "contained" : "outlined"}
								onClick={() =>
									c?.publish(
										TOPIC_COLLECT,
										`${vial.toString()},${collectionVolume}`,
									)
								}
							>
								{vial}
							</Button>
						))}
					</ButtonGroup>

					<Typography variant="h6">Dispense</Typography>
					<Slider
						value={dispenseVolume}
						onChange={(e, value) =>
							typeof value === "number" ? setDispenseVolume(value) : null
						}
						min={1}
						max={collectionVolume} // Adjust the max value according to your requirements
						step={1}
						marks={marks}
						valueLabelDisplay="auto"
						valueLabelFormat={(value) => `${value}µl`}
						aria-label="Dispense volume"
						sx={{ margin: 2, width: "50%" }}
					/>

					<Button
						disabled={!isAwake || stateReport?.pipetteState?.spent}
						onClick={() =>
							c?.publish(TOPIC_DISPENSE, dispenseVolume.toString())
						}
						sx={{ margin: 2 }}
					>
						Dispense
					</Button>

					<Typography variant="h6">Other</Typography>
					<Button
						disabled={!isAwake}
						variant="contained"
						onClick={() => c?.publish(TOPIC_MAINTENANCE, "")}
						sx={{ margin: 2 }}
					>
						Goto Maintenance Position
					</Button>
					<Button
						disabled={!isAwake}
						variant="contained"
						onClick={() => c?.publish(TOPIC_DEBUG_DATA, "")}
						sx={{ margin: 2 }}
					>
						Toggle debug data
					</Button>
					<Button
						disabled={!isAwake}
						variant="contained"
						color="error"
						onClick={() =>
							c?.publish(
								TOPIC_MARK_SAFE_TO_CALIBRATE,
								dispenseVolume.toString(),
							)
						}
						sx={{ margin: 2 }}
					>
						Mark Safe to Calibrate
					</Button>

					<FormControl margin="normal">
						<InputLabel id="node-select-label">Node</InputLabel>
						<Select
							labelId="node-select-label"
							label="Node"
							value={selectedNode}
							onChange={(event) => {
								const node = event.target.value as number;
								setSelectedNode(node);
								console.log(`selected node ${node}`);
							}}
						>
							{Object.entries(Node).map(([key, value]) => (
								<MenuItem value={value} key={key}>
									{key}
								</MenuItem>
							))}
						</Select>
					</FormControl>
					<Button
						disabled={!isAwake}
						variant="contained"
						color="error"
						onClick={() => c?.publish(TOPIC_GOTO_NODE, String(selectedNode))}
					>
						Go to node
					</Button>

					<Button
						disabled={!isAwake}
						variant="contained"
						color="error"
						onClick={() => c?.publish(TOPIC_TOGGLE_MANUAL, "")}
						sx={{ margin: 2 }}
					>
						Toggle Manual
					</Button>

					<Button
						disabled={!isAwake}
						variant="contained"
						color="error"
						onClick={() => c?.publish(TOPIC_SET_COVER_OPEN, "")}
						sx={{ margin: 2 }}
					>
						Open Cover
					</Button>

					<Button
						disabled={!isAwake}
						variant="contained"
						color="error"
						onClick={() => c?.publish(TOPIC_SET_COVER_CLOSE, "")}
						sx={{ margin: 2 }}
					>
						Close Cover
					</Button>

					<Button
						variant="contained"
						color="error"
						onClick={() => {
							error("test");
						}}
						sx={{ margin: 2 }}
					>
						Test Error
					</Button>

					<Button
						disabled={!isAwake}
						variant="contained"
						color="error"
						onClick={() => c?.publish(TOPIC_RINSE, "")}
						sx={{ margin: 2 }}
					>
						Rinse
					</Button>
				</>
			)}

			{tabValue === 2 && <Profiles />}

			{tabValue === 3 && (
				<>
					<Typography>Not implemented: post to social media</Typography>

					<Button
						onClick={() =>
							c?.publish(
								"asol/videos-generated",
								sessionStatus?.id === 0 ? "" : String(sessionStatus?.id),
							)
						}
					>
						Signal videos generated (do upload)
					</Button>
				</>
			)}
		</>
	);
}
