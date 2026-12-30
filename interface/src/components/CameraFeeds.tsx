import React, { useState } from "react";
import { FormControlLabel, Switch, Typography } from "@mui/material";

const STORAGE_KEY = "cameraFeedsEnabled";

// Wraps camera feeds with a switch controlling whether they load. Feeds are
// unmounted when off, which closes their connections. The choice is shared by
// all pages and remembered by the browser.
export default function CameraFeeds({ children }: { children: React.ReactNode }) {
	const [enabled, setEnabled] = useState(
		() => localStorage.getItem(STORAGE_KEY) !== "false",
	);

	const handleChange = (_: React.ChangeEvent, checked: boolean) => {
		localStorage.setItem(STORAGE_KEY, String(checked));
		setEnabled(checked);
	};

	return (
		<>
			<FormControlLabel
				control={<Switch checked={enabled} onChange={handleChange} />}
				label="Camera feeds"
			/>
			{enabled ? (
				children
			) : (
				<Typography variant="body2" color="textSecondary">
					Camera feeds are off
				</Typography>
			)}
		</>
	);
}
