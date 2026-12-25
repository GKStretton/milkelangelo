import { useContext, useEffect } from "react";
import { AppBar, Link, Toolbar, Typography } from "@mui/material";
import { PrecisionManufacturing, Videocam, VideocamOff, Podcasts, PausePresentation, Circle } from "@mui/icons-material";
import { useSessionStatus, useStreamStatus } from "../util/hooks";
import { useGooHealth } from "../util/goo";
import MqttContext from "../util/mqttContext";
import { TOPIC_STREAM_STATUS_GET } from "../topics_backend/topics_backend";
import { NavLink } from "react-router-dom";

// remote control page served by goo's public api
const remoteUrl =
  process.env.REACT_APP_REMOTE_URL ?? `http://${window.location.hostname}:8789`;

const nav = (
  <div style={{ flexGrow: 1, marginLeft: "3rem", color:"#ffffff"}}>
    <NavLink color="inherit" to="/" style={{marginRight:"1rem"}}>
      <Typography display="inline" variant="h6" marginRight="1rem">Dev</Typography>
    </NavLink>
    <NavLink color="inherit" to="/content" style={{marginRight:"1rem"}}>
      <Typography display="inline" variant="h6">Content</Typography>
    </NavLink>
    <NavLink color="inherit" to="/config" style={{marginRight:"1rem"}}>
      <Typography display="inline" variant="h6">Config</Typography>
    </NavLink>
    <NavLink color="inherit" to="/manual" style={{marginRight:"1rem"}}>
      <Typography display="inline" variant="h6">Manual</Typography>
    </NavLink>
    <a href={remoteUrl} target="_blank" rel="noreferrer" style={{marginRight:"1rem"}}>
      <Typography display="inline" variant="h6">Remote ↗</Typography>
    </a>
  </div>
);

// null healthy means unknown
function HealthStatus({ name, healthy }: { name: string; healthy: boolean | null }) {
  return (
    <div style={{ display: "flex", alignItems: "center", whiteSpace: "nowrap" }}>
      <Circle
        sx={{
          fontSize: "0.75rem",
          marginRight: 0.5,
          color: healthy === null ? "grey.400" : healthy ? "success.light" : "error.main",
        }}
      />
      <Typography variant="caption" lineHeight={1.4}>
        {name} {healthy === null ? "?" : healthy ? "OK" : "DOWN"}
      </Typography>
    </div>
  );
}

export default function Header() {
  const { client: c } = useContext(MqttContext);
  const streamStatus = useStreamStatus();
  const sessionStatus = useSessionStatus();
  const gooHealthy = useGooHealth();

  // request an initial status, so the header is right on every page
  useEffect(() => {
    if (!c || !c.connected) return;
    c.publish(TOPIC_STREAM_STATUS_GET, "");
  }, [c?.connected]);

  // goo reports the OBS connection, so the last status is stale if goo is down
  const obsConnected = gooHealthy && streamStatus ? streamStatus.obsConnected : null;

  const sessionId = !sessionStatus
    ? "UNKOWN"
    : sessionStatus.production
    ? sessionStatus.productionId
    : `dev.${sessionStatus.id}`;

  return (
    <AppBar position="relative">
      <Toolbar>
        <PrecisionManufacturing />
        <Typography variant="h6">Milkelangelo</Typography>

        <div style={{ margin: "20px" }}></div>

        {streamStatus?.live ? (
          <>
            <Podcasts sx={{ margin: 1 }} />
            <Typography variant="h6" flexGrow={1}>
              LIVE
            </Typography>
          </>
        ) : (
          <>
            <Podcasts sx={{ margin: 1, opacity: 0.2 }} />
            <Typography variant="h6">
              OFF
            </Typography>
          </>
        )}

        {nav}

        <div style={{ marginRight: "1.5rem" }}>
          <HealthStatus name="GOO" healthy={gooHealthy} />
          <HealthStatus name="OBS" healthy={obsConnected} />
        </div>

        {sessionStatus?.complete === false && sessionStatus?.paused === false && (
          <>
            <Typography variant="h6">RECORDING {sessionId}</Typography>
            <Videocam sx={{ margin: 1 }} />
          </>
        )}
        {sessionStatus?.complete === false && sessionStatus?.paused === true && (
          <>
            <Typography variant="h6">PAUSED {sessionId}</Typography>
            <PausePresentation sx={{ margin: 1 }} />
          </>
        )}
        {sessionStatus?.complete === true && (
          <>
            <Typography variant="h6">ENDED {sessionId}</Typography>
            <VideocamOff sx={{ margin: 1 }} />
          </>
        )}
      </Toolbar>
    </AppBar>
  );
}
