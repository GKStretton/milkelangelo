// vialprofiles handles saving a snapshot of the system vial profile config
// when a session starts.
package vialprofiles

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gkstretton/asol-protos/go/machinepb"
	"github.com/gkstretton/asol-protos/go/topics_backend"
	"github.com/gkstretton/dark/services/goo/filesystem"
	"github.com/gkstretton/dark/services/goo/keyvalue"
	"github.com/gkstretton/dark/services/goo/mqtt"
	"github.com/gkstretton/dark/services/goo/session"
	"github.com/gkstretton/dark/services/goo/types"
	"google.golang.org/protobuf/encoding/protojson"
)

func Start(sm *session.SessionManager, stateUpdater types.GooStateUpdater) {
	// debug topic, session number as payload
	mqtt.Subscribe("asol/testing/save-profile-snapshot", func(topic string, payload []byte) {
		id, err := strconv.Atoi(string(payload))
		if err != nil {
			fmt.Printf("cannot convert id '%s' to int for profile snapshot: %v\n", payload, err)
		}
		go saveSnapshot(uint64(id))
	})

	go func() {
		c := sm.SubscribeToEvents()

		for {
			e := <-c
			if e.Type == session.SESSION_STARTED {
				// save system vial configuration snapshot for this session
				saveSnapshot(uint64(e.SessionID))
			}

			// update public api copy of profiles on any session change
			updatePublicProfiles(stateUpdater)
		}
	}()

	// update public api copy of profiles on startup
	updatePublicProfiles(stateUpdater)

	// keep public api copy in sync with kv edits (via mqtt or direct file edits)
	go watchProfileKeys(stateUpdater)
}

// polls the vial profile kv keys and refreshes the public api copy when either
// changes. Polling (rather than hooking kv set) also catches files edited on disk.
func watchProfileKeys(stateUpdater types.GooStateUpdater) {
	var lastAll, lastSystem []byte
	// read files directly: keyvalue.Get logs on every missing key
	readKey := func(key string) []byte {
		b, _ := os.ReadFile(filepath.Join(filesystem.GetKeyValueStorePath(), key))
		return b
	}
	read := func() ([]byte, []byte) {
		return readKey(topics_backend.KV_KEY_ALL_VIAL_PROFILES),
			readKey(topics_backend.KV_KEY_SYSTEM_VIAL_PROFILES)
	}
	lastAll, lastSystem = read()

	for range time.Tick(2 * time.Second) {
		all, system := read()
		if bytes.Equal(all, lastAll) && bytes.Equal(system, lastSystem) {
			continue
		}
		lastAll, lastSystem = all, system
		fmt.Println("vial profiles changed in kv, updating public state")
		updatePublicProfiles(stateUpdater)
	}
}

func updatePublicProfiles(stateUpdater types.GooStateUpdater) {
	if stateUpdater == nil {
		return
	}

	snapshot := GetSystemVialConfigurationSnapshot()
	stateUpdater.UpdateState(func(state *types.GooState) {
		profiles := map[int]*types.VialProfile{}
		for pos, profile := range snapshot.Profiles {
			// nil when the position's profile id isn't in the collection,
			// e.g. if the collection failed to parse
			if profile == nil {
				profiles[int(pos)] = nil
				continue
			}
			profiles[int(pos)] = &types.VialProfile{
				ID:           int(profile.Id),
				Name:         profile.Name,
				Colour:       profile.Colour,
				DropVolumeUl: profile.DispenseVolumeUl,
			}
		}
		state.VialProfiles = profiles
	})
}

func saveSnapshot(sessionId uint64) {
	snapshot := GetSystemVialConfigurationSnapshot()

	path := filesystem.GetVialProfileSnapshotPath(sessionId)
	err := filesystem.WriteProtoYaml(path, snapshot)
	if err != nil {
		fmt.Printf("failed to save vial profile snapshot at start of session: %v\n", err)
	}
}

// returns the map of vial position -> profile
// probably for saving at the start of a session
func GetSystemVialConfigurationSnapshot() *machinepb.SystemVialConfigurationSnapshot {
	all := getAllProfiles()
	positionConfig := getSystemProfileConfiguration()

	snapshot := &machinepb.SystemVialConfigurationSnapshot{
		Profiles: map[uint64]*machinepb.VialProfile{},
	}

	for pos, profileId := range positionConfig.Vials {
		snapshot.Profiles[pos] = all.Profiles[profileId]
	}

	return snapshot
}

func getAllProfiles() *machinepb.VialProfileCollection {
	allProfiles := &machinepb.VialProfileCollection{}
	raw := keyvalue.Get(topics_backend.KV_KEY_ALL_VIAL_PROFILES)
	err := protojson.Unmarshal(raw, allProfiles)
	if err != nil {
		fmt.Printf("failed to unmarshal vial profiles from kv: %v", err)
		return &machinepb.VialProfileCollection{}
	}

	return allProfiles
}

func getSystemProfileConfiguration() *machinepb.SystemVialConfiguration {
	raw := keyvalue.Get(topics_backend.KV_KEY_SYSTEM_VIAL_PROFILES)
	systemConf := &machinepb.SystemVialConfiguration{}
	err := protojson.Unmarshal(raw, systemConf)
	if err != nil {
		fmt.Printf("failed to unmarshal system vial conf from kv: %v", err)
		return &machinepb.SystemVialConfiguration{}
	}

	return systemConf
}

// for a given robot vial position, get the vial profile
// does a lookup against the system configuration
// returns nil if can't find
func GetSystemVialProfile(vialPosition int) *machinepb.VialProfile {
	snapshot := GetSystemVialConfigurationSnapshot()
	return snapshot.Profiles[uint64(vialPosition)]
}

func GetVialOptionsAndMap() ([]string, map[uint64]string) {
	vialConfig := GetSystemVialConfigurationSnapshot()

	options := []string{}
	vialPosToName := map[uint64]string{}
	for posNo, profile := range vialConfig.GetProfiles() {
		if profile == nil {
			continue
		}
		vialPosToName[posNo] = profile.Name
		options = append(options, strings.ToLower(profile.Name))
	}
	return options, vialPosToName
}
