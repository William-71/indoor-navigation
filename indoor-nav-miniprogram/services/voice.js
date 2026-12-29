/**
 * services/voice.js — pre-recorded Mandarin guidance prompts.
 *
 * WeChat has no built-in text-to-speech, so only these fixed phrases exist.
 */
const CLIPS = ["start", "left", "right", "lift", "escalator", "stairs", "floor", "offroute", "rerouted", "arrive", "calibrate"];

function createVoice(onError) {
  let enabled = false;
  let audio = null;
  let broken = typeof wx.createInnerAudioContext !== "function";
  let playing = false;
  let queued = null;
  let startedAt = 0;

  function play(key) {
    playing = true;
    startedAt = Date.now();
    audio.src = "/audio/" + key + ".mp3";
    audio.play();
  }

  function ensure() {
    if (audio || broken) return audio;
    audio = wx.createInnerAudioContext();
    if (typeof audio.onEnded === "function") {
      audio.onEnded(() => {
        playing = false;
        const next = queued;
        queued = null;
        if (next && enabled) play(next);
      });
    }
    audio.onError(() => {
      broken = true;
      enabled = false;
      playing = false;
      queued = null;
      if (onError) onError();
    });
    return audio;
  }

  return {
    available: () => !broken,
    setEnabled(on) {
      enabled = !!on && !broken;
      if (!enabled && audio) {
        queued = null;
        playing = false;
        audio.stop();
      }
      return enabled;
    },
    isEnabled: () => enabled,
    say(key) {
      if (!enabled || CLIPS.indexOf(key) < 0) return false;
      const a = ensure();
      if (!a) return false;
      // Let the current prompt finish and keep only the latest one waiting.
      if (playing && typeof a.onEnded === "function" && Date.now() - startedAt < 4000 && key !== "arrive" && key !== "offroute") {
        queued = key;
        return true;
      }
      queued = null;
      a.stop();
      play(key);
      return true;
    },
    destroy() {
      if (audio) audio.destroy();
      audio = null;
    }
  };
}

module.exports = { createVoice };
