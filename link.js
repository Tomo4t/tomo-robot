// The Bluetooth line to the ESP32. The numbers here must match tomo_robot.ino.
export const SERVICE = '7a0e0001-5c1b-4b7e-9d3a-706d6f726f62';
const DRIVE = '7a0e0002-5c1b-4b7e-9d3a-706d6f726f62', STATUS = '7a0e0003-5c1b-4b7e-9d3a-706d6f726f62';
export const MOODS = { asleep: 0, following: 1, searching: 2, stopped: 3, blocked: 4 };

const byte = (v) => Math.round(Math.max(-1, Math.min(1, v || 0)) * 100) & 255;
// 6 bytes: start mark, forward, right, turn (each -100 to 100), mood, check
export function pack({ forward, right, turn, mood }) {
  const b = [0xa7, byte(forward), byte(right), byte(turn), MOODS[mood] ?? 0];
  return Uint8Array.from([...b, b.reduce((x, y) => x ^ y, 0)]);
}
// 6 bytes back: start mark, front, left, right (in steps of 2 cm, 255 = nothing near), flags, how often it was called with two snaps
export function unpack(view) {
  if (view.byteLength < 6 || view.getUint8(0) !== 0x7a) return null;
  const cm = (i) => (view.getUint8(i) === 255 ? null : view.getUint8(i) * 2), f = view.getUint8(4);
  return { front: cm(1), left: cm(2), right: cm(3), frontClose: !!(f & 1), quiet: !!(f & 2), frontDead: !!(f & 4), leftDead: !!(f & 8), rightDead: !!(f & 16), hole: !!(f & 96), edge: !!(f & 128), claps: view.getUint8(5) };
}
export function bluetooth() {
  if (!globalThis.navigator?.bluetooth) return 'none';
  const policy = document.permissionsPolicy || document.featurePolicy;
  try { if (policy && !policy.allowsFeature('bluetooth')) return 'frame'; } catch { /* ask the browser on connect */ }
  return 'ok';
}
export class Link {
  constructor(onStatus, onGone) { this.onStatus = onStatus; this.onGone = onGone; this.on = false; this.busy = false; }
  async connect() {
    this.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
    this.device.ongattserverdisconnected = () => { this.on = false; this.onGone(); };
    await this.open();
  }
  async open() {
    const s = await (await this.device.gatt.connect()).getPrimaryService(SERVICE);
    this.drive = await s.getCharacteristic(DRIVE);
    const st = await s.getCharacteristic(STATUS);
    st.oncharacteristicvaluechanged = (e) => { const v = unpack(e.target.value); if (v) this.onStatus(v); };
    await st.startNotifications();
    this.on = true;
  }
  // Skips a message while the last one is still going out. The next one comes 0.1 s later anyway.
  async send(cmd) {
    if (!this.on || this.busy) return false;
    this.busy = true;
    try { await this.drive.writeValueWithoutResponse(pack(cmd)); return true; } catch { return false; } finally { this.busy = false; }
  }
  close() { this.on = false; this.device?.gatt?.disconnect(); }
}
