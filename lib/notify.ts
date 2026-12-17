// Browser-only: chat sounds (synthesized, no audio files) and "reply ready" notifications.

let audio: AudioContext | null = null;
const MUTE_KEY = "pitch-persona:muted";

export const isMuted = () => typeof localStorage !== "undefined" && localStorage.getItem(MUTE_KEY) === "1";
export const setMuted = (muted: boolean) => localStorage.setItem(MUTE_KEY, muted ? "1" : "0");

/** "sent": one soft click. "received": a two-note pop, like a chat app. */
export function playTone(kind: "sent" | "received") {
  if (isMuted()) return;
  try {
    audio ??= new AudioContext(); // first call happens on a click, so browsers allow it
    const notes = kind === "received" ? [880, 1320] : [520];
    notes.forEach((freq, i) => {
      const t = audio!.currentTime + i * 0.09;
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t);
      osc.stop(t + 0.15);
    });
  } catch {
    // No audio support: stay silent.
  }
}

/** Ask once, on a user action (browsers ignore requests that aren't). */
export function askNotificationPermission() {
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
}

/** Only when the tab is in the background: if you're looking at the chat, the sound is enough. */
export function notifyReply(title: string, body: string, icon?: string) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || !document.hidden) return;
  try {
    const n = new Notification(title, { body: body.slice(0, 140), icon, tag: "pitch-persona-reply" });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Android Chrome only allows notifications from a service worker; the sound still plays.
  }
}
