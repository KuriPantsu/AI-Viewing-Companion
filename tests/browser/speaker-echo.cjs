// Simulate the acoustic path from the *audible* graph to getUserMedia, without
// involving the OS mixer, hardware permissions, or a real microphone.
module.exports = function installSpeakerEcho() {
  const resume = AudioContext.prototype.resume;
  AudioContext.prototype.resume = function() {
    window.callAudioContext = this;
    return resume.call(this);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(destination, ...args) {
    if (destination === this.context.destination &&
        (this instanceof GainNode || this instanceof MediaElementAudioSourceNode)) {
      const ctx = this.context;
      if (this instanceof GainNode) window.replyOutputGain = this;
      const delay = ctx.createDelay(), gain = ctx.createGain(), filter = ctx.createBiquadFilter();
      delay.delayTime.value = .087;
      gain.gain.value = .48;
      filter.type = 'lowpass';
      filter.frequency.value = 2200;
      connect.call(this, delay);
      delay.connect(filter).connect(gain).connect(ctx.roomEcho ??= ctx.createGain());
    }
    return connect.call(this, destination, ...args);
  };
};
