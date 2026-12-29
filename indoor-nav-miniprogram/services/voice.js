/**
 * services/voice.js — pre-recorded Mandarin guidance prompts.
 *
 * WeChat has no built-in text-to-speech, so only these fixed phrases exist.
 */
const CLIPS = ["start", "left", "right", "lift", "escalator", "stairs", "floor", "offroute", "arrive", "calibrate"];

function createVoice(onError) {
  let enabled = false;
  let audio = null;
  let broken = typeof wx.createInnerAudioContext !== "function";

  function ensure() {
    if (audio || broken) return audio;
    audio = wx.createInnerAudioContext();
    audio.onError(() => {
      broken = true;
      enabled = false;
      if (onError) onError();
    });
    return audio;
  }

  return {
    available: () => !broken,
    setEnabled(on) {
      enabled = !!on && !broken;
      if (!enabled && audio) audio.stop();
      return enabled;
    },
    isEnabled: () => enabled,
    say(key) {
      if (!enabled || CLIPS.indexOf(key) < 0) return false;
      const a = ensure();
      if (!a) return false;
      a.stop();
      a.src = "/audio/" + key + ".mp3";
      a.play();
      return true;
    },
    destroy() {
      if (audio) audio.destroy();
      audio = null;
    }
  };
}

module.exports = { createVoice };
