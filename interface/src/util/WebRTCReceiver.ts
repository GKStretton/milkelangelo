
export class WebRTCReceiver {
  private terminated: boolean;
  private ws: WebSocket | null;
  private pc: RTCPeerConnection | null;
  private restartTimeout: number | null;
  private restartPause: number = 2000;
  private disconnectedTimeout: number | null;
  private disconnectedGracePeriod: number = 5000;
  private name: string;

  constructor(url: string, name: string) {
    this.terminated = false;
    this.name = name;
    this.ws = null;
    this.pc = null;
    this.restartTimeout = null;
    this.disconnectedTimeout = null;
    this.start(`${url}ws`);
  }

  // Permanently stop receiving and release the connection.
  close() {
    this.terminated = true;
    this.clearDisconnectedTimeout();
    this.clearRestartTimeout();
    this.ws?.close();
    this.ws = null;
    this.pc?.close();
    this.pc = null;
  }

  start(url: string) {
    console.log('connecting');

    const fullUrl = url;

    this.ws = new WebSocket(fullUrl);

    this.ws.onerror = (e: Event) => {
      console.log('ws error', e);
      if (this.ws === null) {
        return;
      }
      this.ws.close();
      this.ws = null;
    };

    this.ws.onclose = () => {
      console.log('ws closed');
      this.ws = null;
      this.scheduleRestart(fullUrl);
    };

    this.ws.onmessage = (msg) => this.onIceServers(msg, fullUrl);
  }

  onIceServers(msg: MessageEvent, url: string) {
    if (this.ws === null) {
      return;
    }

    const iceServers = JSON.parse(msg.data);

    this.pc = new RTCPeerConnection({
      iceServers,
    });

    this.ws.onmessage = (msg) => this.onRemoteDescription(msg);
    this.pc.onicecandidate = (evt) => this.onIceCandidate(evt);

    this.pc.oniceconnectionstatechange = () => {
      if (this.pc === null) {
        return;
      }

      console.log('peer connection state:', this.pc.iceConnectionState);

      switch (this.pc.iceConnectionState) {
        case 'disconnected':
          // 'disconnected' is often transient (a missed keepalive) and can
          // recover on its own, so give it a grace period before tearing
          // down and renegotiating the whole connection.
          if (this.disconnectedTimeout === null) {
            this.disconnectedTimeout = window.setTimeout(() => {
              this.disconnectedTimeout = null;
              this.scheduleRestart(url);
            }, this.disconnectedGracePeriod);
          }
          break;
        case 'failed':
        case 'closed':
          this.clearDisconnectedTimeout();
          this.scheduleRestart(url);
          break;
        default:
          this.clearDisconnectedTimeout();
      }
    };

    this.pc.ontrack = (evt) => {
      console.log('new track ' + evt.track.kind);
      const video = document.getElementById(this.name) as HTMLVideoElement;
      if (!video) return;
      video.srcObject = evt.streams[0];

      video.addEventListener('loadedmetadata', () => {
        console.log(`Stream dimensions: ${video.videoWidth}x${video.videoHeight}`);
      })
    };

    const direction = 'sendrecv';
    this.pc.addTransceiver('video', { direction });
    this.pc.addTransceiver('audio', { direction });

    this.pc.createOffer().then((desc) => {
      if (this.pc === null || this.ws === null) {
        return;
      }

      this.pc.setLocalDescription(desc);

      console.log('sending offer');
      this.ws.send(JSON.stringify(desc));
    });
  }

  onRemoteDescription(msg: MessageEvent) {
    if (this.pc === null || this.ws === null) {
      return;
    }

    this.pc.setRemoteDescription(
      new RTCSessionDescription(JSON.parse(msg.data))
    );
    this.ws.onmessage = (msg) => this.onRemoteCandidate(msg);
  }

  onIceCandidate(evt: RTCPeerConnectionIceEvent) {
    if (this.ws === null) {
      return;
    }

    if (evt.candidate !== null) {
      if (evt.candidate.candidate !== '') {
        this.ws.send(JSON.stringify(evt.candidate));
      }
    }
  }

  onRemoteCandidate(msg: MessageEvent) {
    if (this.pc === null) {
      return;
    }

    this.pc.addIceCandidate(JSON.parse(msg.data));
  }

  clearDisconnectedTimeout() {
    if (this.disconnectedTimeout !== null) {
      window.clearTimeout(this.disconnectedTimeout);
      this.disconnectedTimeout = null;
    }
  }

  clearRestartTimeout() {
    if (this.restartTimeout !== null) {
      window.clearTimeout(this.restartTimeout);
      this.restartTimeout = null;
    }
  }

  scheduleRestart(url: string) {
    if (this.terminated) {
      return;
    }

    this.clearDisconnectedTimeout();

    if (this.ws !== null) {
      this.ws.close();
      this.ws = null;
    }

    if (this.pc !== null) {
      this.pc.close();
      this.pc = null;
    }

    // Closing the socket above re-enters here via onclose; keep one timer only
    this.clearRestartTimeout();
    this.restartTimeout = window.setTimeout(() => {
      this.restartTimeout = null;
      this.start(url);
    }, this.restartPause);
  }
}
