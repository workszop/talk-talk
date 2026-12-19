// The speech a view has made: its pieces on one timeline, played with Web Audio and drawn as a waveform.
// Shared by the Speak view (js/speak.js) and the Clone view (js/clone.js). It publishes on the view element:
// data-pieces, data-duration (seconds of speech), data-playing (0 | 1), data-position.

// ─── Helpers ───
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// view: the element that carries the data-* state; wave: a canvas; playBtn: the Play / Pause button;
// time: where "0:03 / 0:12" goes; onPlayhead(seconds): called whenever the position is drawn.
export function speechOut({ view, wave, playBtn, time, onPlayhead }) {
    const publish = (patch) => {
        for (const [k, v] of Object.entries(patch))
            view.dataset[k] = String(v);
    };

    // Web Audio, not an <audio> element: the first piece plays while the next ones are still being made.
    // Every piece is a source node started at its own time; the position is read off the audio clock.
    const out = {
        rate: 24000,
        pieces: [],         // {audio: Float32Array, t0: seconds}, in time order
        seconds: 0,         // the speech made so far, silences included
        busy: false,        // more pieces are on their way: at the end of the audio the player waits
        context: null, nodes: [], playing: false, from: 0, startedAt: 0, peaks: null,
        get time() {
            if (!this.playing) return this.from;
            return Math.min(this.seconds, Math.max(this.from, this.from + this.context.currentTime - this.startedAt));
        },
        unlock() { // called from a click, so the browser lets sound start later on its own
            this.context ??= new AudioContext();
            this.context.resume();
        },
        schedule(piece) {
            const now = this.time, length = piece.audio.length / this.rate;
            if (piece.t0 + length <= now)
                return;
            const buffer = this.context.createBuffer(1, piece.audio.length, this.rate);
            buffer.copyToChannel(piece.audio, 0);
            const node = this.context.createBufferSource();
            node.buffer = buffer;
            node.connect(this.context.destination);
            node.start(this.startedAt + Math.max(piece.t0, now) - this.from, Math.max(0, now - piece.t0));
            this.nodes.push(node);
        },
        play(from = this.from) {
            this.pause();
            this.unlock();
            this.from = from >= this.seconds - 0.02 && !this.busy ? 0 : from;
            this.startedAt = this.context.currentTime + 0.03;
            this.playing = true;
            for (const piece of this.pieces) this.schedule(piece);
            this.renderTransport();
            tick();
        },
        pause() {
            this.from = this.time;
            this.playing = false;
            for (const node of this.nodes) { try { node.stop(); } catch { /* never started */ } node.disconnect(); }
            this.nodes = [];
            this.renderTransport();
        },
        seek(seconds) {
            const to = Math.max(0, Math.min(this.seconds, seconds));
            if (this.playing) this.play(to);
            else { this.from = to; this.renderPlayhead(); }
        },
        // Called every frame while playing: at the end of the audio it stops, or waits there for the next piece.
        step() {
            if (this.time < this.seconds)
                return;
            if (this.busy) { this.from = this.seconds; this.startedAt = this.context.currentTime; }
            else this.pause();
        },
        // A new recording at this sample rate: the sound stops and the old pieces are forgotten.
        clear(rate) {
            this.pause();
            Object.assign(this, { rate, pieces: [], seconds: 0, from: 0, peaks: null });
            publish({ pieces: 0, duration: 0 });
            this.renderTransport();
            this.renderPlayhead();
        },
        // Puts a piece on the timeline after `gap` seconds of silence and returns it. It is not playing yet.
        append(audio, gap = 0) {
            // The playhead was waiting at the end. step() restarts the clock there on every frame, but a hidden
            // tab draws no frames: without this the wait would count as speech and cut the start of the piece.
            if (this.playing && this.time >= this.seconds) { this.from = this.seconds; this.startedAt = this.context.currentTime; }
            if (this.pieces.length)
                this.seconds += gap;
            const piece = { audio, t0: this.seconds };
            this.pieces.push(piece);
            this.seconds = piece.t0 + audio.length / this.rate;
            publish({ pieces: this.pieces.length, duration: this.seconds.toFixed(2) });
            this.renderTransport();
            return piece;
        },
        // A piece that arrived while the sound is playing joins it.
        join(piece) {
            if (this.playing) this.schedule(piece);
            this.renderPlayhead();
        },
        draw() {
            const ratio = devicePixelRatio || 1, w = wave.clientWidth, h = wave.clientHeight;
            if (!w || !h)
                return;
            if (wave.width !== Math.round(w * ratio) || wave.height !== Math.round(h * ratio)) {
                wave.width = Math.round(w * ratio);
                wave.height = Math.round(h * ratio);
                this.peaks = null;
            }
            const g = wave.getContext("2d");
            g.setTransform(ratio, 0, 0, ratio, 0, 0);
            g.clearRect(0, 0, w, h);
            if (!this.seconds)
                return;
            if (!this.peaks || this.peaks.seconds !== this.seconds) {
                // the loudest value in each pixel column
                const top = new Float32Array(w), perColumn = this.seconds * this.rate / w;
                for (const piece of this.pieces) {
                    const at = piece.t0 * this.rate;
                    for (let i = 0; i < piece.audio.length; i++) {
                        const column = Math.min(w - 1, Math.floor((at + i) / perColumn)), a = Math.abs(piece.audio[i]);
                        if (a > top[column]) top[column] = a;
                    }
                }
                this.peaks = { top, seconds: this.seconds };
            }
            const mid = h / 2, head = this.time / this.seconds * w;
            const played = css("--ink"), ahead = css("--tape");
            for (let x = 0; x < w; x++) {
                const half = Math.max(1, this.peaks.top[x] * (mid - 3));
                g.fillStyle = x < head ? played : ahead;
                g.fillRect(x, mid - half, 1, half * 2);
            }
            if (head > 0 && head < w) {
                g.fillStyle = css("--signal");
                g.fillRect(Math.round(head) - 1, 0, 2, h);
            }
        },
        renderPlayhead() {
            const t = this.time;
            time.textContent = this.seconds ? `${clock(t)} / ${clock(this.seconds)}` : "";
            onPlayhead?.(t);
            publish({ position: t.toFixed(2) });
            this.draw();
        },
        renderTransport() {
            playBtn.hidden = !this.pieces.length;
            playBtn.textContent = this.playing ? "Pause" : "Play";
            publish({ playing: this.playing ? 1 : 0 });
        },
    };

    function tick() {
        if (!out.playing)
            return;
        out.step();
        out.renderPlayhead();
        if (out.playing)
            requestAnimationFrame(tick);
    }

    // ─── Listeners ───
    playBtn.onclick = () => { if (out.playing) out.pause(); else out.play(); };
    wave.onpointerdown = (e) => {
        if (!out.seconds)
            return;
        const to = (ev) => out.seek((ev.clientX - wave.getBoundingClientRect().left) / wave.clientWidth * out.seconds);
        to(e);
        wave.setPointerCapture(e.pointerId);
        wave.onpointermove = to;
        wave.onpointerup = wave.onpointercancel = () => { wave.onpointermove = null; };
    };
    new ResizeObserver(() => out.draw()).observe(wave);

    return out;
}
