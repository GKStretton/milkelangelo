#pragma once

#include "state.h"
#include "../extras/machinepb/machine.pb.h"

// Called to check for updates and publish a report if anything's changed.
// Call every control update.
void StateReport_Update(State *s);
// Force a state report to be sent even if nothing has changed. Returns false
// if it couldn't be queued (it'll then be retried by StateReport_Update()).
bool StateReport_ForceSend();

/*
PUBLIC SETTERS FOR MANUAL UPDATE OF STATE REPORT
*/

void StateReport_SetMode(machine_Mode mode);
void StateReport_SetStatus(machine_Status status);
void StateReport_SetLights(bool on);
machine_Status StateReport_GetStatus();
