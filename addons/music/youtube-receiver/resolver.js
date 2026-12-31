// Looks up YouTube audio stream URLs with yt-dlp, ahead of time where possible.
//
// On a Pi 3 one lookup takes ~10 s, so the receiver prefetches the next song in the
// queue while the current one plays, reuses a lookup that's already in progress
// (senders often send play -> stop -> play), and caches results for a while.

import { execFile } from 'node:child_process';

const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // stream URLs stay valid for ~6 h
const CACHE_SIZE = 30;
const LOOKUP_TIMEOUT_MS = 90 * 1000;

// Default runner: yt-dlp at low CPU priority, so prefetching never starves playback.
export function ytdlpRunner({ ytdlpPath, jsRuntime }) {
  return (videoId) => new Promise((resolve, reject) => {
    const args = ['-n', '10', ytdlpPath, '--quiet', '--no-warnings', '--no-playlist',
      '--js-runtimes', jsRuntime, '-f', 'bestaudio/best', '--get-url',
      `https://www.youtube.com/watch?v=${videoId}`];
    execFile('nice', args, { timeout: LOOKUP_TIMEOUT_MS }, (error, stdout, stderr) => {
      const url = String(stdout).split('\n')[0].trim();
      if (!error && /^https?:\/\//.test(url)) resolve(url);
      else reject(new Error((stderr || error?.message || 'no URL').toString().trim().split('\n').pop()));
    });
  });
}

// Lookups for a song someone pressed play on start at once. Prefetches wait until no
// lookup is running: each yt-dlp run starts its own JavaScript runtime, and on a 1 GB
// Pi 3 two or three at once push it into swap, making every lookup take minutes.
export class StreamResolver {
  #run;
  #log;
  #cache = new Map(); // videoId -> { promise, pending, time }
  #waiting = []; // prefetches not started yet: { videoId, start }
  #running = 0;

  constructor({ run, log = () => {} }) {
    this.#run = run;
    this.#log = log;
  }

  // Promise of the stream URL. Concurrent and repeated requests share one lookup.
  get(videoId) {
    return this.#request(videoId, true);
  }

  // Look up in the background when nothing else is; errors are dealt with when it's played.
  prefetch(videoId) {
    if (videoId) this.#request(videoId, false).catch(() => {});
  }

  #request(videoId, urgent) {
    const hit = this.#cache.get(videoId);
    if (hit && (hit.pending || Date.now() - hit.time < CACHE_TTL_MS)) {
      if (urgent) this.#startNow(videoId); // a queued prefetch is wanted now
      return hit.promise;
    }

    const entry = { pending: true, time: Date.now() };
    entry.promise = new Promise((go) => {
      this.#waiting.push({ videoId, start: () => { this.#running++; go(); } });
    }).then(() => this.#lookup(videoId)).then((url) => {
      entry.pending = false;
      entry.time = Date.now();
      return url;
    }, (error) => {
      if (this.#cache.get(videoId) === entry) this.#cache.delete(videoId); // don't cache failures
      throw error;
    });
    this.#cache.set(videoId, entry);
    this.#trim();
    if (urgent) this.#startNow(videoId);
    else this.#startIfIdle();
    return entry.promise;
  }

  async #lookup(videoId) {
    const started = Date.now();
    try {
      const url = await this.#run(videoId);
      this.#log(`Looked up ${videoId} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      return url;
    } finally {
      this.#running--;
      this.#startIfIdle();
    }
  }

  #startNow(videoId) {
    const i = this.#waiting.findIndex((job) => job.videoId === videoId);
    if (i >= 0) this.#waiting.splice(i, 1)[0].start();
  }

  #startIfIdle() {
    if (this.#running === 0 && this.#waiting.length) this.#waiting.shift().start();
  }

  // A cached URL failed to play (e.g. expired): look it up afresh next time.
  forget(videoId) {
    this.#cache.delete(videoId);
  }

  has(videoId) {
    return this.#cache.has(videoId);
  }

  #trim() {
    while (this.#cache.size > CACHE_SIZE) {
      this.#cache.delete(this.#cache.keys().next().value); // oldest first
    }
  }
}
