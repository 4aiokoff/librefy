// Real Web Audio API Engine for Librefy:
// - Dual Audio decks for smooth Crossfade
// - 10-band Graphic Equalizer
// - Convolution Reverb + Playback Speed (Slowed + Reverb support!)
// - Real-time AnalyserNode for Audio Visualizer

export const EQ_BANDS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];

export const EQ_PRESETS = {
  'Flat': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [6, 5, 3, 1, 0, 0, 0, 1, 1, 2],
  'Hip-Hop / Boom-Bap': [5, 4, 2, 0, -1, 1, 2, 3, 2, 2],
  'Lo-Fi Warmth': [4, 3, 2, 1, 0, -1, -2, -3, -4, -5],
  'Smooth Chill': [4, 3, 1, 0, 1, 2, 2, 1, 2, 2],
  'Vocal Clarity': [-2, -1, 0, 2, 4, 4, 3, 1, 0, 0],
  'Electronic': [4, 3, 1, 0, -1, 2, 3, 4, 4, 3]
};

function createImpulseResponse(ctx, seconds = 2.4, decay = 2.8) {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return impulse;
}

export class LibrefyAudioEngine {
  constructor() {
    this.ctx = null;
    this.decks = [this._createDeck(), this._createDeck()];
    this.activeDeckIdx = 0;

    this.eqFilters = [];
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.masterGain = null;
    this.analyser = null;

    this.volume = 0.8;
    this.muted = false;
    this.eqEnabled = false;
    this.eqGains = [...EQ_PRESETS.Flat];
    this.playbackRate = 1.0;
    this.reverbEnabled = false;
    this.reverbAmount = 0.25;
    this.crossfadeSeconds = 0;

    this._crossfading = false;
    this._endedFired = false;

    this.onTimeUpdate = null;
    this.onEnded = null;
    this.onError = null;
    this.onPlayStateChange = null;
  }

  _createDeck() {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.crossOrigin = 'anonymous';
    return { audio, source: null, gain: null };
  }

  _ensureGraph() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();

    // Master & Analyser
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.82;

    // 10-band EQ
    this.eqFilters = EQ_BANDS.map((freq, idx) => {
      const f = this.ctx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : (idx === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking');
      f.frequency.value = freq;
      f.Q.value = 1.4;
      f.gain.value = this.eqEnabled ? (this.eqGains[idx] || 0) : 0;
      return f;
    });

    for (let i = 0; i < this.eqFilters.length - 1; i++) {
      this.eqFilters[i].connect(this.eqFilters[i + 1]);
    }

    // Dry + Reverb send
    this.dryGain = this.ctx.createGain();
    this.wetGain = this.ctx.createGain();
    this.convolver = this.ctx.createConvolver();
    this.convolver.buffer = createImpulseResponse(this.ctx, 2.5, 2.6);

    const lastEq = this.eqFilters[this.eqFilters.length - 1];
    lastEq.connect(this.dryGain);
    lastEq.connect(this.convolver);
    this.convolver.connect(this.wetGain);

    this.dryGain.connect(this.masterGain);
    this.wetGain.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this._updateReverbGains();

    // Connect both decks
    this.decks.forEach((deck, idx) => {
      deck.source = this.ctx.createMediaElementSource(deck.audio);
      deck.gain = this.ctx.createGain();
      deck.gain.gain.value = idx === this.activeDeckIdx ? 1 : 0;
      deck.source.connect(deck.gain);
      deck.gain.connect(this.eqFilters[0]);

      deck.audio.addEventListener('timeupdate', () => {
        if (idx !== this.activeDeckIdx) return;
        const cur = deck.audio.currentTime || 0;
        const dur = deck.audio.duration || 0;
        this.onTimeUpdate?.(cur, dur);

        // Crossfade trigger before track end
        if (
          this.crossfadeSeconds > 0 &&
          dur > this.crossfadeSeconds + 1 &&
          dur - cur <= this.crossfadeSeconds &&
          !this._endedFired &&
          !deck.audio.paused
        ) {
          this._endedFired = true;
          this.onEnded?.(true); // crossfade transition
        }
      });

      deck.audio.addEventListener('ended', () => {
        if (idx !== this.activeDeckIdx) return;
        if (!this._endedFired) {
          this._endedFired = true;
          this.onEnded?.(false);
        }
      });

      deck.audio.addEventListener('play', () => {
        if (idx === this.activeDeckIdx) this.onPlayStateChange?.(true);
      });
      deck.audio.addEventListener('pause', () => {
        if (idx === this.activeDeckIdx) this.onPlayStateChange?.(false);
      });
      deck.audio.addEventListener('error', (e) => {
        if (idx === this.activeDeckIdx) this.onError?.(e);
      });
    });
  }

  get activeAudio() {
    return this.decks[this.activeDeckIdx].audio;
  }

  get paused() {
    return this.activeAudio.paused;
  }

  get currentTime() {
    return this.activeAudio.currentTime || 0;
  }

  get duration() {
    return this.activeAudio.duration || 0;
  }

  _fileUrl(filePath) {
    // Properly encode local path for file:// URL on Windows (C:\...) and POSIX (/...)
    const normalized = filePath.replace(/\\/g, '/');
    const winMatch = normalized.match(/^([A-Za-z]:)\/(.*)$/);
    if (winMatch) {
      const encodedRest = winMatch[2].split('/').map(seg => encodeURIComponent(seg)).join('/');
      return `file:///${winMatch[1]}/${encodedRest}`;
    }
    return 'file://' + normalized.split('/').map(seg => encodeURIComponent(seg)).join('/').replace(/^%2F/, '/');
  }

  async loadAndPlay(filePath, { startPosition = 0, autoplay = true, crossfade = false } = {}) {
    this._ensureGraph();
    this._endedFired = false;

    const url = this._fileUrl(filePath);

    if (crossfade && this.crossfadeSeconds > 0 && !this.activeAudio.paused) {
      const oldIdx = this.activeDeckIdx;
      const newIdx = 1 - oldIdx;
      const oldDeck = this.decks[oldIdx];
      const newDeck = this.decks[newIdx];

      this.activeDeckIdx = newIdx;
      newDeck.audio.src = url;
      newDeck.audio.playbackRate = this.playbackRate;
      newDeck.audio.preservesPitch = !this.reverbEnabled; // Slowed+Reverb sounds authentic with pitch drop!
      newDeck.audio.currentTime = startPosition || 0;

      const now = this.ctx.currentTime;
      const fadeDur = Math.max(0.5, this.crossfadeSeconds);

      oldDeck.gain.gain.cancelScheduledValues(now);
      oldDeck.gain.gain.setValueAtTime(oldDeck.gain.gain.value, now);
      oldDeck.gain.gain.linearRampToValueAtTime(0, now + fadeDur);

      newDeck.gain.gain.cancelScheduledValues(now);
      newDeck.gain.gain.setValueAtTime(0, now);
      newDeck.gain.gain.linearRampToValueAtTime(1, now + fadeDur);

      if (autoplay) {
        await newDeck.audio.play().catch(e => console.error('Play error:', e));
      }
      setTimeout(() => {
        if (this.activeDeckIdx !== oldIdx) {
          oldDeck.audio.pause();
          oldDeck.audio.currentTime = 0;
        }
      }, fadeDur * 1000 + 200);
      return;
    }

    // Immediate switch
    const otherIdx = 1 - this.activeDeckIdx;
    this.decks[otherIdx].audio.pause();
    this.decks[otherIdx].gain.gain.setValueAtTime(0, this.ctx.currentTime);

    const deck = this.decks[this.activeDeckIdx];
    deck.gain.gain.cancelScheduledValues(this.ctx.currentTime);
    deck.gain.gain.setValueAtTime(1, this.ctx.currentTime);
    deck.audio.src = url;
    deck.audio.playbackRate = this.playbackRate;
    deck.audio.preservesPitch = !this.reverbEnabled;
    if (startPosition > 0) {
      deck.audio.addEventListener('loadedmetadata', () => {
        if (startPosition < deck.audio.duration) {
          deck.audio.currentTime = startPosition;
        }
      }, { once: true });
    }
    if (autoplay) {
      await deck.audio.play().catch(e => console.error('Play error:', e));
    }
  }

  async play() {
    this._ensureGraph();
    await this.activeAudio.play().catch(() => {});
  }

  pause() {
    this.activeAudio.pause();
  }

  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    const dur = this.activeAudio.duration || 0;
    this.activeAudio.currentTime = Math.max(0, Math.min(seconds, dur));
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.015);
    }
  }

  setMuted(m) {
    this.muted = Boolean(m);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.015);
    }
  }

  setEqEnabled(enabled) {
    this.eqEnabled = Boolean(enabled);
    if (this.eqFilters.length && this.ctx) {
      this.eqFilters.forEach((f, i) => {
        f.gain.setTargetAtTime(this.eqEnabled ? (this.eqGains[i] || 0) : 0, this.ctx.currentTime, 0.02);
      });
    }
  }

  setEqGains(gains) {
    this.eqGains = [...gains];
    if (this.eqFilters.length && this.ctx) {
      this.eqFilters.forEach((f, i) => {
        f.gain.setTargetAtTime(this.eqEnabled ? (this.eqGains[i] || 0) : 0, this.ctx.currentTime, 0.02);
      });
    }
  }

  setPlaybackRate(rate) {
    this.playbackRate = Math.max(0.5, Math.min(1.5, rate));
    this.decks.forEach(d => {
      d.audio.playbackRate = this.playbackRate;
      d.audio.preservesPitch = !this.reverbEnabled;
    });
  }

  setReverb(enabled, amount = this.reverbAmount) {
    this.reverbEnabled = Boolean(enabled);
    this.reverbAmount = Math.max(0, Math.min(1, amount));
    this.decks.forEach(d => {
      d.audio.preservesPitch = !this.reverbEnabled;
    });
    this._updateReverbGains();
  }

  _updateReverbGains() {
    if (!this.dryGain || !this.wetGain || !this.ctx) return;
    if (this.reverbEnabled) {
      const wet = this.reverbAmount * 0.85;
      const dry = 1 - wet * 0.35;
      this.dryGain.gain.setTargetAtTime(dry, this.ctx.currentTime, 0.03);
      this.wetGain.gain.setTargetAtTime(wet, this.ctx.currentTime, 0.03);
    } else {
      this.dryGain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.03);
      this.wetGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    }
  }

  getFrequencyData(targetArray) {
    if (!this.analyser) return false;
    this.analyser.getByteFrequencyData(targetArray);
    return true;
  }
}
