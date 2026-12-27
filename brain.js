// What Tomo decides to do. No camera, page or Bluetooth code in here, so it can be tested alone.
// Every number you may want to tune is in RULES.
export const RULES = {
  near: 0.75,        // how tall you look (part of the picture) at the place where Tomo should stop
  driveBelow: 0.88,  // drive again when you look smaller than this part of `near`
  turnStart: 0.10,   // how far from the middle before Tomo turns (0.5 is the edge)
  turnEnd: 0.05,     // how close to the middle before it stops turning
  maxForward: 0.6,   // 1 = as fast as the board allows (the board itself stops at 80 percent power)
  minForward: 0.3,
  maxTurn: 0.5,
  minTurn: 0.2,
  ahead: 0.3,        // seconds it looks ahead while turning, because the camera picture is always a bit late
  calmer: 0.75,      // each time it swings past you, it turns this much gentler (down to calmest)
  calmest: 0.25,
  searchTurn: 0.3,   // turning while it looks for you, in small steps so the camera gets a clear look
  searchStep: 250, searchLook: 350, // ms of turning, then ms of standing still
  lostAfter: 600,    // ms without you before Tomo says it lost you
  waitBefore: 500,   // then it stands still this long before it starts to turn
  searchFor: 9000,   // ms of turning before it gives up and waits
  saveNeeds: 12,     // good pictures of your clothes it needs
  saveWait: 3000,    // ms to get into place after the snaps or the tap
  saveFor: 6000,     // ms it tries after that
  smooth: 0.45,      // 1 = no smoothing
  drive: true,       // false = only turn to you (step 6 of the plan)
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// One body from MediaPipe -> where it is. x: 0 is Tomo's left, 1 is its right (the picture is not mirrored).
export function measure(points) {
  if (!points || points.length < 33) return null;
  const seen = (i) => (points[i].visibility ?? 1) > 0.5;
  const body = [11, 12, 23, 24].filter(seen);
  if (body.length < 2) return null;
  const x = body.reduce((s, i) => s + points[i].x, 0) / body.length;
  const top = Math.min(...points.slice(0, 11).map((p) => p.y));
  const bottom = Math.max(points[27].y, points[28].y, points[31].y, points[32].y);
  const shoulders = (points[11].y + points[12].y) / 2;
  return { x, y: (points[0].y + shoulders) / 2, size: bottom - top };
}

// Left and right wheels, the same sums as in the ESP32 program. right is 0 until the sliding wheels are on.
export function wheels({ forward, turn }) {
  const l = forward + turn, r = forward - turn, big = Math.max(1, Math.abs(l), Math.abs(r));
  return { left: l / big, right: r / big };
}

// States: asleep, saving, following, here, blocked, edge, lost, searching, waiting, stopped
export class Brain {
  constructor(rules = {}) { this.r = { ...RULES, ...rules }; this.known = false; this.stopped = false; this.sleep(); }
  sleep() { this.state = 'asleep'; this.pos = null; this.turning = 0; this.driving = false; this.side = 1; this.lastSeen = -1e9; this.speed = 0; this.calm = 1; this.lastTurn = 0; }
  // Two snaps or a tap: Tomo wakes up and learns what you wear. A tap always works. Snaps count only
  // when it isn't with you, so a loud noise can't make it forget you.
  wake(t, clap = false) {
    if (this.stopped || this.state === 'saving' || (clap && !['asleep', 'lost', 'waiting'].includes(this.state))) return false;
    this.sleep(); this.known = false; this.state = 'saving'; this.since = t;
    return true;
  }
  saved(t) { this.known = true; this.state = 'lost'; this.since = t; this.lastSeen = t; }
  saveFailed() { this.sleep(); }
  stop() { this.stopped = true; this.turning = 0; this.driving = false; }
  go(t) { this.stopped = false; if (this.known) { this.state = 'lost'; this.since = t; this.lastSeen = t; this.pos = null; } else this.sleep(); }

  // you: measure() of the saved person, or null when that person isn't in the picture.
  // sense: {frontClose, hole, edge} from the robot, or {} in the try-out.
  step(you, sense, t) {
    const r = this.r, still = (state) => ({ state, forward: 0, right: 0, turn: 0, pos: this.pos });
    if (this.stopped) return still('stopped');
    if (!this.known) return still(this.state);

    if (you) {
      const k = this.pos && t - this.lastSeen < r.lostAfter ? r.smooth : 1, p = this.pos || you;
      this.pos = { x: p.x + (you.x - p.x) * k, y: p.y + (you.y - p.y) * k, size: p.size + (you.size - p.size) * k };
      const dt = (t - this.lastSeen) / 1000;
      this.speed = k < 1 && dt > 0 ? this.speed + ((this.pos.x - p.x) / dt - this.speed) * 0.5 : 0; // how fast you cross the picture
      this.lastSeen = t;
      this.side = this.pos.x < 0.5 ? -1 : 1; // which way to look when you disappear
    }
    if (!this.pos || t - this.lastSeen > r.lostAfter) {
      this.turning = 0; this.driving = false;
      if (!['lost', 'searching', 'waiting'].includes(this.state)) { this.state = 'lost'; this.since = t; }
      const gone = t - this.since;
      // PLACE FOR THE MAP (last step of the plan): drive to where you were last seen before searching.
      if (this.state === 'lost' && gone > r.waitBefore) { this.state = 'searching'; this.since = t; }
      else if (this.state === 'searching' && gone > r.searchFor) this.state = 'waiting';
      return this.state === 'searching' ? { ...still('searching'), turn: (t - this.since) % (r.searchStep + r.searchLook) < r.searchStep ? r.searchTurn * this.side : 0 } : still(this.state);
    }

    const off = this.pos.x - 0.5, away = Math.abs(off);
    if (away > r.turnStart) this.turning = Math.sign(off);
    else if (away < r.turnEnd || Math.sign(off) !== this.turning) this.turning = 0;
    const ratio = this.pos.size / r.near;
    if (ratio >= 1) this.driving = false;
    else if (ratio < r.driveBelow) this.driving = true;

    // Already swinging to the middle fast enough? Then let go, or it goes past you.
    const swinging = this.turning && Math.sign(off + this.speed * r.ahead) !== Math.sign(off);
    if (this.turning && this.lastTurn && this.turning !== this.lastTurn && t - this.turnedAt < 1500) this.calm = Math.max(r.calmest, this.calm * r.calmer);
    if (this.turning) { this.lastTurn = this.turning; this.turnedAt = t; }
    const turn = this.turning && !swinging ? this.turning * clamp(away * 1.4, r.minTurn, r.maxTurn) * this.calm : 0;
    let forward = this.driving && r.drive ? clamp((1 - ratio) * 1.6, r.minForward, r.maxForward) * (1 - Math.min(1, away / 0.35)) : 0;
    if ((sense?.edge || sense?.hole) && this.driving && r.drive) {
      // The board backs away and holds by itself. The phone only stops asking and says why.
      this.state = 'edge';
      return { state: 'edge', forward: 0, right: 0, turn: sense.hole ? 0 : turn, pos: this.pos };
    }
    if (sense?.frontClose && this.driving && r.drive) {
      // PLACE FOR GOING AROUND THINGS (after following works): choose a side with sense.left and sense.right here.
      this.state = 'blocked';
      return { state: 'blocked', forward: 0, right: 0, turn, pos: this.pos };
    }
    this.state = this.turning || forward ? 'following' : 'here';
    return { state: this.state, forward, right: 0, turn, pos: this.pos };
  }
}
