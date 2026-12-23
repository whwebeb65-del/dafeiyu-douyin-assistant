import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Runs on the existing dedicated work page. The handle keeps the same element
// and event history across the short, independently verified captures.
function trackPlayback(video) {
  const get = key => Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, key).get.call(video);
  const source = get('currentSrc'), duration = get('duration'), rate = get('playbackRate'), loop = get('loop');
  const valid = () => video.isConnected && video.ownerDocument === document && source && source === get('currentSrc')
    && Math.abs(get('duration') - duration) < 0.05 && rate === get('playbackRate') && loop === get('loop');
  const time = () => get('currentTime');
  const decoded = () => HTMLVideoElement.prototype.getVideoPlaybackQuality.call(video).totalVideoFrames;
  const playedTo = () => {
    const ranges = get('played');
    let end = 0;
    for (let i = 0; i < ranges.length && ranges.start(i) <= end + 0.06; i++) end = ranges.end(i);
    return end;
  };
  let started, initialFrames, end = false, interrupted = false, closed = false;
  const elapsed = () => (performance.now() - started) / 1000;
  const complete = () => {
    const tolerance = Math.min(0.15, duration * 0.04);
    return playedTo() >= duration - tolerance && elapsed() * rate >= duration - tolerance
      && decoded() > initialFrames;
  };
  function onSeek() {
    if (end || closed) return;
    if (loop && time() < Math.min(0.6, duration / 3) && complete()) {
      end = true;
      video.pause();
    }
    else interrupted = true;
  }
  function onEnd() { if (!interrupted && get('ended') && complete()) end = true; }
  function onPause() { if (!end && get('paused') && !get('ended')) interrupted = true; }
  const listeners = [['seeking', onSeek], ['ended', onEnd], ['pause', onPause]];
  return {
    rewind() {
      if (!valid()) return null;
      video.pause();
      if (time() > 0 || get('ended')) video.currentTime = 0;
      return { source, duration, rate, loop, origin: performance.timeOrigin };
    },
    ready() { return valid() && !get('seeking') && get('readyState') >= 2 && time() <= 0.06; },
    async start() {
      if (closed || !this.ready()) return false;
      started = performance.now();
      initialFrames = decoded();
      for (const [event, fn] of listeners) video.addEventListener(event, fn);
      await video.play();
      return true;
    },
    status() {
      if (!valid()) return null;
      if (get('ended')) onEnd();
      return { time: time(), elapsed: elapsed(), end, interrupted,
        paused: get('paused'), seeking: get('seeking'), decoded: decoded() - initialFrames };
    },
    close() {
      closed = true;
      for (const [event, fn] of listeners) video.removeEventListener(event, fn);
      if (valid()) video.pause();
    },
  };
}

const failed = (message, code = 'CHAT_VIDEO_INCOMPLETE') => Object.assign(new Error(message), { code });
const changed = () => failed('分享作品或播放器身份已变化，未沿用先前画面。', 'CHAT_MEDIA_MESSAGE_CHANGED');

async function bounded(task, ms, signal) {
  signal?.throwIfAborted();
  let timer, abort;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(failed('视频播放器操作未及时完成。', 'CHAT_VIDEO_TIMEOUT')), ms);
      abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
    })]);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

// One request to the chat model can carry at most four images. Keep a bounded
// selection of the original frames. Never mutate or clone a signed sample.
export async function watchPrivateToEnd({ inspector, videoId, check, signal, capture, verify, onFirst }) {
  const guard = new AbortController();
  const active = signal ? AbortSignal.any([signal, guard.signal]) : guard.signal;
  const authorize = () => { active.throwIfAborted(); check(); };
  const poll = setInterval(() => {
    try { authorize(); } catch (error) { guard.abort(error); }
  }, 1000);
  const run = (task, ms = 5000) => bounded(task, ms, active);
  let handle, tracker, first, last, speech, segments = 0, frameCount = 0, closed = false;
  const inspect = async () => {
    authorize();
    const state = await run(inspector.state({ record: false }));
    if (state?.loginRequired || state?.verificationRequired) {
      throw failed('观看分享作品时需要重新登录或验证。', 'CHAT_ACCOUNT_ACTION_REQUIRED');
    }
    if (state?.video?.id !== videoId || state.privateChatVisible || state.unsupportedPage ||
        state.livePreview?.recognized || state.videoSelection?.identityConflict) throw changed();
    return state.video;
  };
  try {
    const initial = await inspect();
    const locator = await run(inspector.currentVideo());
    handle = await run(locator.elementHandle({ timeout: 4000 }));
    if (!handle) throw changed();
    tracker = await run(handle.evaluateHandle(trackPlayback));
    const control = (name, ms) => run(tracker.evaluate((player, action) => player[action](), name), ms);
    await inspect();
    const meta = await control('rewind');
    if (!meta || !Number.isFinite(meta.duration) || meta.duration <= 0 ||
        !Number.isFinite(meta.rate) || meta.rate < 0.25 || meta.rate > 4 ||
        !Number.isFinite(initial.duration) || Math.abs(initial.duration - meta.duration) > 0.05 ||
        !Number.isFinite(meta.origin) || typeof meta.source !== 'string' || !meta.source) throw changed();
    const { duration, rate, loop, origin } = meta;
    const sourceHash = createHash('sha256').update(meta.source).digest('hex');
    const targets = [0, duration / 3, 2 * duration / 3, duration];
    const selected = Array(4);
    for (let attempt = 0; !(await control('ready')); attempt++) {
      if (attempt >= 80) throw failed('播放器未能回到片头。');
      await delay(100, undefined, { signal: active });
    }
    await inspect();
    authorize();
    if (!await control('start', 10000)) throw failed('分享作品没有从头开始播放。');
    if (onFirst) speech = Promise.resolve().then(onFirst).catch(() => undefined);

    const hostDeadline = performance.now() + (duration / rate * 1.5 + 20) * 1000;
    let through = 0, tailStarted, reason = 'playback-interrupted', failures = 0;
    let continuous = true, reachedEnd = false;
    for (;;) {
      authorize();
      const status = await control('status');
      if (!status || !Number.isFinite(status.time) || !Number.isFinite(status.elapsed) || status.elapsed < 0) throw changed();
      if (status.interrupted) break;
      if (status.end) {
        if (last && status.decoded > 0) {
          reachedEnd = true;
          continuous &&= through >= duration - Math.min(1.5 * rate, duration * 0.4);
          reason = 'video-ended';
          through = duration;
        }
        break;
      }
      if (status.paused || status.seeking || status.time + 0.05 < through) break;
      if (performance.now() > hostDeadline || status.elapsed - status.time / rate > 20) {
        reason = 'playback-stalled';
        break;
      }
      const left = (duration - status.time) / rate;
      // The native proof requires an unpaused decoder immediately after the
      // last screenshot. Let the final fraction play out under the same handle.
      const margin = Math.min(0.5, Math.max(0.1, left * 0.18));
      if (last && left < 0.65) {
        tailStarted ??= status.elapsed;
        if (status.elapsed - tailStarted > 5) { reason = 'playback-stalled'; break; }
        await delay(70, undefined, { signal: active });
        continue;
      }
      const seconds = Math.min(first ? 10 : 3, Math.max(0.2, left - margin));
      let sample;
      const attempt = new AbortController();
      const captureSignal = AbortSignal.any([active, attempt.signal]);
      try {
        sample = await run(capture(seconds, captureSignal), (seconds + 12) * 1000);
      } catch (error) {
        authorize();
        if (error?.needsUserAction ||
            ['CHAT_MEDIA_MESSAGE_CHANGED', 'CHAT_ACCOUNT_ACTION_REQUIRED', 'CHAT_CONVERSATION_IDENTITY_MISMATCH'].includes(error?.code)) throw error;
        continuous = false;
        if (error?.code === 'CHAT_VIDEO_TIMEOUT') {
          attempt.abort(error);
          reason = 'capture-timeout';
          break;
        }
        await inspect();
        if (++failures > 1) { reason = 'capture-interrupted'; break; }
        continue;
      }
      authorize();
      if (verify(sample) !== true) throw changed();
      const before = sample.frames[0].captureInterval.before;
      const after = sample.frames.at(-1).captureInterval.after;
      if (before.videoId !== videoId || before.sourceHash !== sourceHash || before.documentTimeOrigin !== origin ||
          before.loop !== loop || before.playbackRate !== rate || Math.abs(before.duration - duration) > 0.05) throw changed();
      if (before.time + 0.05 < through) break;
      continuous &&= before.time - through <= Math.min(1.5 * rate, duration * 0.4);
      failures = 0;
      first ??= sample;
      last = sample;
      segments++;
      frameCount += sample.frames.length;
      through = Math.min(duration, before.time + sample.observation.playbackProgressSeconds);
      for (const frame of sample.frames) {
        if (frame.time + 0.001 < before.time) break;
        targets.forEach((target, i) => {
          if (!selected[i] || Math.abs(frame.time - target) < Math.abs(selected[i].time - target)) selected[i] = frame;
        });
      }
      if (after.time + 0.05 < before.time && !loop) throw changed();
    }
    await inspect();
    await control('close');
    closed = true;
    if (!last) throw failed('未取得同一分享作品的有效播放画面。');
    const audio = speech ? await bounded(speech, 4000, active).catch(() => undefined) : undefined;
    authorize();
    if (verify(last) !== true) throw changed();
    return { first, last, audio, frames: [...new Set(selected.filter(Boolean))],
      watchOutcome: { reachedEnd, fullVideoObserved: reachedEnd && continuous, stopReason: reason,
        durationSeconds: duration, playbackProgressSeconds: through, segments, frames: frameCount } };
  } finally {
    clearInterval(poll);
    if (tracker && !closed) await bounded(tracker.evaluate(player => player.close()), 1500).catch(() => {});
    await bounded(Promise.allSettled([tracker?.dispose(), handle?.dispose()]), 1500).catch(() => {});
  }
}
