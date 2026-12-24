import React, { useContext } from 'react'
import './CleaningPage.css';
import MqttContext from '../util/mqttContext';
import { TOPIC_MAINTENANCE, TOPIC_RINSE, TOPIC_SHUTDOWN, TOPIC_WAKE } from '../topics_firmware/topics_firmware';
import { Button, Typography } from '@mui/material';
import Profiles from './Profiles';
import { PAYLOAD_SMART_SWITCH_OFF, PAYLOAD_SMART_SWITCH_ON, TOPIC_FRIDGE_SWITCH } from '../topics_backend/topics_backend';

function CleaningPage() {
  const { client: c } = useContext(MqttContext);
  return (
    <div style={{padding: "1rem"}}>
      <br/>
      <Typography variant="h5">Cleaning Page</Typography>
      <ol>
        <li><input type="checkbox"/>Fill a jug with 650ml of cleaning solution (currently just water)</li>
        <li><input type="checkbox"/>
          <Button variant="contained" onClick={() => {
            c?.publish(TOPIC_WAKE, "")
            setTimeout(()=>{
              c?.publish(TOPIC_MAINTENANCE, "")
            }, 8000)
          }}>Turn on for maintenance</Button>
        </li>
        <li><input type="checkbox"/>To ensure pipette is unblocked, {' '}
          <Button variant="contained" onClick={() => {
            c?.publish(TOPIC_RINSE, "")
          }}>Rinse</Button>
          {' . Then, '}
          <Button variant="contained" color="secondary" onClick={() => {
            c?.publish(TOPIC_MAINTENANCE, "")
          }}>Free glass</Button>
        </li>
        <li><input type="checkbox"/>Empty the rinse glass water into the waste bucket, and refill with ~100ml of cleaning solution</li>
        <li><input type="checkbox"/>Ensure vials are topped up with the correct fluids. See "profiles" section below for information.</li>
        <li><input type="checkbox"/>Wipe bowl clean. Careful to not rotate bowl. {' '}
          <Button variant="contained" onClick={() => {
            c?.publish(TOPIC_RINSE, "")
          }}>Rinse</Button>
          {' '}To give room for wiping.
        </li>
        <li><input type="checkbox"/>Empty bucket and rinse/clean it</li>
        <li><input type="checkbox"/>Replace bucket, <strong>with tube in it</strong></li>
        <li><input type="checkbox"/>
          <Button variant="contained" onClick={() => {
            c?.publish(TOPIC_SHUTDOWN, "")
          }}>Turn off</Button>
        </li>
      </ol>
      <br/>
      <hr/>
      <br/>
      <Button variant="contained" onClick={() => {
        c?.publish(TOPIC_FRIDGE_SWITCH, PAYLOAD_SMART_SWITCH_ON)
      }}>Fridge On</Button>
      {" "}
      <Button variant="contained" onClick={() => {
        c?.publish(TOPIC_FRIDGE_SWITCH, PAYLOAD_SMART_SWITCH_OFF)
      }}>Fridge Off</Button>
      <hr/>
      <br/>
      <Typography variant="h5">Vial locations from RIGHT to LEFT are 2, 3, 4, 5, 6, vials have an id, mapped to the location</Typography>
      <br/>
      <Profiles/>
    </div>
  )
}

export default CleaningPage;