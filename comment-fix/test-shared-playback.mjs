import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { watchPrivateToEnd } from './shared-reading.mjs';

// Synthetic media timeline only. Run the actual in-page monitor in isolation,
// including the browser's seek event on a native loop.
function fixture({ duration = 24, loop = false, rate = 1, beforeCapture, afterCapture } = {}) {
  const videoId = '123', document = {}, origin = 42;
  const state = { video: { id: videoId, duration } };
  const signal = new AbortController(), signed = new WeakSet(), audio = {};
  const stats = { captured: 0, checks: 0, starts: 0, rewinds: 0, disposed: 0, speech: 0, loops: 0 };
  let now = 0, time = duration * 0.8, end = false, paused = false, played = 0, decoded = 3;
  class Media extends EventTarget {
    isConnected = true;
    ownerDocument = document;
    src = 'blob:synthetic-video';
    get currentSrc() { return this.src; }
    get currentTime() { return time; }
    set currentTime(value) {
      assert.equal(value, 0);
      time = value;
      stats.rewinds++;
      this.dispatchEvent(new Event('seeking'));
    }
    get readyState() { return 4; }
    get paused() { return paused; }
    get ended() { return end; }
    get seeking() { return false; }
    get duration() { return duration; }
    get loop() { return loop; }
    get playbackRate() { return rate; }
    get played() { return { length: 1, start: () => 0, end: () => played }; }
    getVideoPlaybackQuality() { return { totalVideoFrames: decoded }; }
    pause() { if (!paused) { paused = true; this.dispatchEvent(new Event('pause')); } }
    async play() { assert.equal(time, 0); stats.starts++; paused = false; }
    advance(seconds) {
      now += seconds;
      if (paused || this.stalled) return;
      decoded += Math.round(seconds * 30);
      time += seconds * rate;
      played = Math.max(played, Math.min(time, duration));
      if (time < duration) return;
      if (loop) {
        stats.loops++;
        time %= duration;
        this.dispatchEvent(new Event('seeking'));
      } else {
        time = duration;
        end = true;
        this.pause();
        this.dispatchEvent(new Event('ended'));
      }
    }
    skip() { time = duration - 0.01; this.dispatchEvent(new Event('seeking')); this.advance(0.1); }
  }
  const video = new Media();
  const handle = {
    async evaluateHandle(install) {
      const player = runInNewContext('(' + install.toString() + ')(video)', {
        video, document, HTMLMediaElement: Media, HTMLVideoElement: Media,
        performance: { timeOrigin: origin, now: () => now * 1000 },
      });
      return {
        async evaluate(fn, action) {
          if (action === 'status' && stats.captured) video.advance(0.19);
          return fn(player, action);
        },
        async dispose() { stats.disposed++; },
      };
    },
    async dispose() { stats.disposed++; },
  };
  const inspector = {
    async state({ record }) { assert.equal(record, false); return state; },
    async currentVideo() { return { async elementHandle() { return handle; } }; },
  };
  const context = { video, stats, signal, state, allowed: true };
  const boundary = () => ({
    time, videoId, duration, loop, playbackRate: rate, documentTimeOrigin: origin,
    sourceHash: createHash('sha256').update(video.currentSrc).digest('hex'),
  });
  let releaseSpeech;
  const args = {
    inspector, videoId, signal: signal.signal,
    check() {
      stats.checks++;
      if (!context.allowed) throw Error('revoked');
    },
    onFirst() {
      stats.speech++;
      return new Promise(resolve => { releaseSpeech = () => resolve(audio); });
    },
    async capture(seconds, active) {
      active.throwIfAborted();
      assert.ok(seconds >= 0.2 && seconds <= 30);
      stats.captured++;
      await beforeCapture?.(context);
      const frames = Array.from({ length: 3 }, (_, index) => {
        if (index) video.advance(seconds / 2);
        return Object.freeze({ time, videoId, data: String(time),
          captureInterval: { before: boundary(), after: boundary() } });
      });
      if (paused || video.stalled) throw Error('decoder paused');
      const raw = Object.freeze({ frames, observation: { playbackProgressSeconds: seconds * rate } });
      signed.add(raw);
      if (stats.captured === 1) {
        context.first = raw;
        releaseSpeech?.();
      }
      context.last = raw;
      afterCapture?.(context, raw);
      return raw;
    },
    verify(raw) { return signed.has(raw); },
  };
  return { ...context, args, audio, run: () => watchPrivateToEnd(args), context };
}

for (const options of [{}, { duration: 2.2 }, { duration: 3.1, loop: true },
    { duration: 70, loop: true, rate: 1.5 }, { duration: 612 }, { duration: 8.5, rate: 0.75 }]) {
  const demo = fixture(options);
  const result = await demo.run();
  const { frames, watchOutcome: outcome } = result, { duration } = demo.video;
  assert.equal(outcome.stopReason, 'video-ended');
  assert.equal(outcome.reachedEnd, true);
  assert.equal(outcome.fullVideoObserved, true);
  assert.equal(outcome.playbackProgressSeconds, duration);
  assert.equal(outcome.durationSeconds, duration);
  assert.equal(outcome.frames, 3 * demo.stats.captured);
  assert.equal(outcome.segments, demo.stats.captured);
  assert.equal(result.audio, demo.audio);
  assert.equal(result.first, demo.context.first);
  assert.equal(result.last, demo.context.last);
  assert.equal(demo.stats.loops, options.loop ? 1 : 0);
  assert.equal(demo.stats.starts, 1);
  assert.equal(demo.stats.rewinds, 1);
  assert.equal(demo.stats.disposed, 2);
  assert.equal(demo.video.paused, true);
  assert.ok(frames.length >= 2 && frames.length <= 4);
  assert.equal(frames[0].time, 0);
  assert.ok(frames.at(-1).time >= duration - 1);
  assert.ok(frames.every((f, i) => i === 0 || f.time > frames[i - 1].time));
  assert.ok(frames.some(f => f.time >= duration / 5 && f.time <= duration * 0.8));
}

for (const interrupt of [
  ({ video }) => video.pause(),
  ({ video }) => video.skip(),
  ({ video }) => { video.stalled = true; },
]) {
  const demo = fixture({ afterCapture: interrupt });
  const { watchOutcome, first, last } = await demo.run();
  assert.equal(watchOutcome.reachedEnd, false);
  assert.equal(watchOutcome.fullVideoObserved, false);
  assert.equal(watchOutcome.playbackProgressSeconds, 3);
  assert.equal(first, last);
  assert.equal(demo.video.paused, true);
}
{
  const demo = fixture({ beforeCapture({ stats }) {
    if (stats.captured === 2) throw Error('one failed batch');
  } });
  const { watchOutcome: outcome } = await demo.run();
  assert.equal(outcome.reachedEnd, true);
  assert.equal(outcome.fullVideoObserved, false);
  assert.equal(outcome.segments, demo.stats.captured - 1);
}
{
  const demo = fixture({ beforeCapture({ stats }) {
    if (stats.captured === 2) throw Object.assign(Error('timeout'), { code: 'CHAT_VIDEO_TIMEOUT' });
  } });
  const { watchOutcome, frames } = await demo.run();
  assert.equal(watchOutcome.stopReason, 'capture-timeout');
  assert.equal(watchOutcome.reachedEnd, false);
  assert.equal(watchOutcome.fullVideoObserved, false);
  assert.equal(watchOutcome.playbackProgressSeconds, 3);
  assert.ok(frames.length >= 2);
}
{
  const demo = fixture({ beforeCapture({ stats, video }) {
    if (stats.captured === 2) { video.stalled = true; video.advance(25); }
  } });
  const { watchOutcome } = await demo.run();
  assert.equal(watchOutcome.stopReason, 'playback-stalled');
  assert.equal(watchOutcome.fullVideoObserved, false);
}
for (const [action, expected] of [
  [({ state }) => { state.video.id = '987'; }, /身份/],
  [({ state }) => { state.privateChatVisible = true; }, /身份/],
  [({ state }) => { state.verificationRequired = true; }, /验证/],
  [({ video }) => { video.src = 'blob:another'; }, /身份/],
  [({ video }) => { video.isConnected = false; }, /身份/],
  [ctx => { ctx.allowed = false; }, /revoked/],
  [({ signal }) => signal.abort(new Error('cancelled')), /cancelled/],
  [(_, raw) => { raw.frames[0].captureInterval.before.sourceHash = 'wrong'; }, /身份/],
]) {
  const demo = fixture({ afterCapture: action });
  await assert.rejects(demo.run(), expected);
  assert.equal(demo.stats.disposed, 2);
}
{
  const demo = fixture();
  demo.args.verify = () => false;
  await assert.rejects(demo.run(), /身份/);
}
{
  const demo = fixture();
  demo.args.capture = () => { demo.signal.abort(Error('cancel pending')); return new Promise(() => {}); };
  await assert.rejects(demo.run(), /cancel pending/);
}
{
  const demo = fixture();
  demo.args.onFirst = async () => { throw Error('no audio'); };
  const result = await demo.run();
  assert.equal(result.audio, undefined);
  assert.equal(result.watchOutcome.reachedEnd, true);
}
console.log('PASS · 私信原生播放从头到尾、长片、循环、变速、分时取帧、同源、撤权与异常中断');
