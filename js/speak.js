// The Speak view: text to speech with Wilga (lion-ai/wilga, CC BY-NC 4.0), on this device.
// The model runs in js/speak-worker.js; this file is the view. It publishes its state on #viewSpeak:
// data-state (idle | loading | ready | speaking | done | error), data-language, data-voice,
// data-sentences, data-pieces, data-sounds, data-duration (seconds of speech), data-playing (0 | 1), data-position.

// ─── Constants ───
const LANGUAGES = { pl: "Polish", en: "English" };
const VOICES = {
    dorota: "mature woman", marta: "woman, warm", zosia: "young woman", nela: "young woman, melancholic",
    tomasz: "man, baritone", kuba: "young man", jerzy: "older man", emma: "woman", james: "man", henry: "man",
};
// The opening of Joseph Heller's "Catch-22", in the Polish translation and in the original.
const SAMPLES = {
    pl: "Była to miłość od pierwszego wejrzenia.\n\n"
        + "Kiedy Yossarian po raz pierwszy ujrzał kapelana, natychmiast zapałał do niego szalonym uczuciem.\n\n"
        + "Yossarian leżał w szpitalu z bólami wątroby, które jakoś nie mogły się przerodzić w pospolitą żółtaczkę. "
        + "Lekarzy zbijało to z tropu. Gdyby to była żółtaczka, mogliby przystąpić do leczenia. "
        + "Gdyby to nie była żółtaczka i bóle ustąpiłyby same, mogliby go wypisać ze szpitala. "
        + "Tymczasem fakt, że było to cały czas takie ni to, ni owo, wprawiał ich w zakłopotanie.",
    en: "It was love at first sight.\n\n"
        + "The first time Yossarian saw the chaplain he fell madly in love with him.\n\n"
        + "Yossarian was in the hospital with a pain in his liver that fell just short of being jaundice. "
        + "The doctors were puzzled by the fact that it wasn\u2019t quite jaundice. If it became jaundice they could treat it. "
        + "If it didn\u2019t become jaundice and went away they could discharge him. "
        + "But this just being short of jaundice all the time confused them.",
};
// The voice chosen when none is saved; a language not listed here takes Wilga's own default.
const DEFAULT_VOICE = { pl: "tomasz" };
const BYTES = { pl: { model: 24.2e6, frontend: 4.3e6 }, en: { model: 24.2e6, frontend: 16e6 } }; // download sizes, for the bar
const SENTENCE_GAP = 0.25, PIECE_GAP = 0.1; // seconds of silence between sentences, and inside a split sentence
const HOP = 256;                            // samples in one model frame
const SILENT = new Set(["<pad>", "<bos>", "<eos>"]);
const PUNCTUATION = new Set([",", ".", "?", "!", ";", ":", String.fromCharCode(8212), String.fromCharCode(8230)]); // a pause mark (the last two: long dash, ellipsis) closes its word

// ─── State ───
const state = {
    language: localStorage.getItem("speakLang") === "en" ? "en" : "pl",
    ready: {},          // language -> {voices, defaultVoice, sampleRate, seconds}
    progress: {},       // language -> {model, frontend} fractions
    asked: {},          // language -> true once its model was asked for
    edited: false,      // the text is the user's own, so a language switch keeps it
    id: 0,              // the current request; answers to older ones are dropped
    busy: false,
    rate: 24000,
    pieces: [],         // {audio: Float32Array, t0: seconds}, one per model call, in time order
    seconds: 0,         // the speech made so far, silences included
    marks: [],          // {el, block, t0, t1} for every sound, in time order
    blocks: [],         // one element per sentence
    now: null,
    peaks: null,
};

// ─── DOM refs ───
const $ = (id) => document.getElementById(id);
const view = $("viewSpeak"), text = $("spText"), speakBtn = $("spSpeak"), voice = $("spVoice"), speed = $("spSpeed");
const wave = $("spWave"), list = $("spList"), playBtn = $("spPlay");
const worker = new Worker(new URL("./speak-worker.js", import.meta.url), { type: "module" });

// ─── Helpers ───
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function publish(patch) {
    for (const [k, v] of Object.entries(patch))
        view.dataset[k] = String(v);
}

function setStatus(message, error = false) {
    $("spStatus").textContent = message;
    $("spStatus").classList.toggle("err", error);
}

function load(language) {
    if (state.asked[language])
        return;
    state.asked[language] = true;
    if (!state.busy) publish({ state: "loading" });
    worker.postMessage({ type: "load", language });
}

// ─── Player ───
// Web Audio, not an <audio> element: the first sentence plays while the next ones are still being made.
// Every piece is a source node started at its own time; the position is read off the audio clock.
const player = {
    context: null, nodes: [], playing: false, from: 0, startedAt: 0,
    get time() {
        if (!this.playing) return this.from;
        return Math.min(state.seconds, Math.max(this.from, this.from + this.context.currentTime - this.startedAt));
    },
    unlock() { // called from a click, so the browser lets sound start later on its own
        this.context ??= new AudioContext();
        this.context.resume();
    },
    schedule(piece) {
        const now = this.time, length = piece.audio.length / state.rate;
        if (piece.t0 + length <= now)
            return;
        const buffer = this.context.createBuffer(1, piece.audio.length, state.rate);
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
        this.from = from >= state.seconds - 0.02 && !state.busy ? 0 : from;
        this.startedAt = this.context.currentTime + 0.03;
        this.playing = true;
        for (const piece of state.pieces) this.schedule(piece);
        renderTransport();
        tick();
    },
    pause() {
        this.from = this.time;
        this.playing = false;
        for (const node of this.nodes) { try { node.stop(); } catch { /* never started */ } node.disconnect(); }
        this.nodes = [];
        renderTransport();
    },
    seek(seconds) {
        const to = Math.max(0, Math.min(state.seconds, seconds));
        if (this.playing) this.play(to);
        else { this.from = to; renderPlayhead(); }
    },
    // Called every frame while playing: at the end of the audio it stops, or waits there for the next piece.
    step() {
        if (this.time < state.seconds)
            return;
        if (state.busy) { this.from = state.seconds; this.startedAt = this.context.currentTime; }
        else this.pause();
    },
};

// ─── Render ───
function renderModel() {
    const l = state.language, name = `Wilga (${LANGUAGES[l]})`, ready = state.ready[l], p = state.progress[l];
    const bar = $("spBarWrap");
    if (ready) {
        bar.classList.add("done");
        $("spModelStatus").textContent = `${name} is ready on the CPU, loaded in ${ready.seconds.toFixed(1)} s.`;
    }
    else {
        const total = BYTES[l].model + BYTES[l].frontend;
        const got = p ? (p.model ?? 0) * BYTES[l].model + (p.frontend ?? 0) * BYTES[l].frontend : 0;
        bar.classList.remove("done");
        $("spBar").style.width = `${Math.round(100 * got / total)}%`;
        $("spModelStatus").textContent = p ? `Downloading ${name}: ${Math.round(got / 1e6)} of ${Math.round(total / 1e6)} MB`
            : `Loading ${name}…`;
    }
    speakBtn.disabled = !ready || state.busy || !text.value.trim();
    voice.disabled = !ready;
}

function renderVoices() {
    const ready = state.ready[state.language];
    voice.replaceChildren();
    if (!ready)
        return;
    const saved = localStorage.getItem(`speakVoice.${state.language}`);
    const preferred = DEFAULT_VOICE[state.language];
    const chosen = ready.voices.includes(saved) ? saved : ready.voices.includes(preferred) ? preferred : ready.defaultVoice;
    for (const v of ready.voices)
        voice.add(new Option(VOICES[v] ? `${cap(v)} (${VOICES[v]})` : cap(v), v, false, v === chosen));
    publish({ voice: voice.value });
}

function renderLanguage() {
    for (const r of document.querySelectorAll("input[name=spLang]"))
        r.checked = r.value === state.language;
    text.lang = state.language;
    if (!state.edited)
        text.value = SAMPLES[state.language];
    publish({ language: state.language });
    renderVoices();
    renderModel();
}

function renderSpeed() {
    $("spSpeedOut").textContent = `${Number(speed.value).toFixed(2)}×`;
}

function drawWave() {
    const ratio = devicePixelRatio || 1, w = wave.clientWidth, h = wave.clientHeight;
    if (!w || !h)
        return;
    if (wave.width !== Math.round(w * ratio) || wave.height !== Math.round(h * ratio)) {
        wave.width = Math.round(w * ratio);
        wave.height = Math.round(h * ratio);
        state.peaks = null;
    }
    const g = wave.getContext("2d");
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!state.seconds)
        return;
    if (!state.peaks || state.peaks.seconds !== state.seconds) {
        // the loudest value in each pixel column
        const top = new Float32Array(w), perColumn = state.seconds * state.rate / w;
        for (const piece of state.pieces) {
            const at = piece.t0 * state.rate;
            for (let i = 0; i < piece.audio.length; i++) {
                const column = Math.min(w - 1, Math.floor((at + i) / perColumn)), a = Math.abs(piece.audio[i]);
                if (a > top[column]) top[column] = a;
            }
        }
        state.peaks = { top, seconds: state.seconds };
    }
    const mid = h / 2, head = player.time / state.seconds * w;
    const played = css("--ink"), ahead = css("--tape");
    for (let x = 0; x < w; x++) {
        const half = Math.max(1, state.peaks.top[x] * (mid - 3));
        g.fillStyle = x < head ? played : ahead;
        g.fillRect(x, mid - half, 1, half * 2);
    }
    if (head > 0 && head < w) {
        g.fillStyle = css("--signal");
        g.fillRect(Math.round(head) - 1, 0, 2, h);
    }
}

function renderPlan(sentences) {
    state.blocks = sentences.map((s) => {
        const block = document.createElement("div"), said = document.createElement("p"), sounds = document.createElement("p");
        block.className = "sp-sent";
        said.className = "sp-said";
        said.textContent = s;
        sounds.className = "sp-sounds";
        sounds.lang = "und-fonipa";
        block.append(said, sounds);
        return block;
    });
    list.replaceChildren(...state.blocks);
    list.hidden = false;
    $("spEmpty").hidden = true;
    publish({ sentences: sentences.length });
}

// One model call: its audio joins the recording and its sounds join the sentence's line, each with its time.
function renderPiece(m) {
    if (state.pieces.length)
        state.seconds += m.first ? SENTENCE_GAP : PIECE_GAP;
    const piece = { audio: m.audio, t0: state.seconds };
    const frames = m.tokens.reduce((a, t) => a + t.n, 0);
    const perFrame = frames ? m.audio.length / frames / state.rate : HOP / state.rate; // the audio is frames x 256 samples
    const block = state.blocks[m.sentence], line = block?.querySelector(".sp-sounds");
    let at = piece.t0, word = null;
    for (const t of m.tokens) {
        const t0 = at;
        at += t.n * perFrame;
        if (SILENT.has(t.s) || !line)
            continue;
        if (t.s === "<sp>") { word = null; continue; }
        if (!word) {
            if (line.childNodes.length)
                line.append(" ");
            word = document.createElement("span");
            word.className = "sp-word";
            line.append(word);
        }
        const el = document.createElement("span");
        el.className = t.stress === 1 ? "sp-sound stressed" : "sp-sound";
        el.textContent = t.s;
        el.title = `${t.s}: ${Math.round((at - t0) * 1000)} ms${t.stress === 1 ? ", stressed" : ""}`;
        word.append(el);
        state.marks.push({ el, block, t0, t1: at });
        if (PUNCTUATION.has(t.s)) word = null;
    }
    state.pieces.push(piece);
    state.seconds = piece.t0 + m.audio.length / state.rate;
    publish({ pieces: state.pieces.length, sounds: state.marks.length, duration: state.seconds.toFixed(2) });
    if (state.blocks.length > 1)
        setStatus(`Speaking: sentence ${m.sentence + 1} of ${state.blocks.length}`);
    if (state.pieces.length === 1) player.play(0);      // start with the first sentence
    else if (player.playing) player.schedule(piece);
    renderPlayhead();
}

function renderPlayhead() {
    const t = player.time;
    $("spTime").textContent = state.seconds ? `${clock(t)} / ${clock(state.seconds)}` : "";
    // the sound under the playhead: marks are in time order, with gaps (pauses) between some
    let lo = 0, hi = state.marks.length - 1, hit = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1, m = state.marks[mid];
        if (t < m.t0) hi = mid - 1;
        else if (t >= m.t1) lo = mid + 1;
        else { hit = m; break; }
    }
    if (hit !== state.now) {
        state.now?.el.classList.remove("now");
        if (state.now?.block !== hit?.block) {
            state.now?.block.classList.remove("now");
            hit?.block.classList.add("now");
            hit?.block.scrollIntoView({ block: "nearest" });
        }
        hit?.el.classList.add("now");
        state.now = hit;
    }
    publish({ position: t.toFixed(2) });
    drawWave();
}

function renderTransport() {
    playBtn.hidden = !state.pieces.length;
    playBtn.textContent = player.playing ? "Pause" : "Play";
    publish({ playing: player.playing ? 1 : 0 });
}

function tick() {
    if (!player.playing)
        return;
    player.step();
    renderPlayhead();
    if (player.playing)
        requestAnimationFrame(tick);
}

// ─── Actions ───
function speak() {
    const words = text.value.trim();
    if (!words || !state.ready[state.language] || state.busy)
        return;
    player.pause();
    player.unlock();
    player.from = 0;
    Object.assign(state, { id: state.id + 1, busy: true, pieces: [], seconds: 0, marks: [], blocks: [], now: null, peaks: null,
        rate: state.ready[state.language].sampleRate });
    list.replaceChildren();
    publish({ state: "speaking", sentences: 0, pieces: 0, sounds: 0, duration: 0, voice: voice.value });
    setStatus("Speaking…");
    renderTransport();
    renderModel();
    renderPlayhead();
    worker.postMessage({ type: "speak", id: state.id, language: state.language, text: words, voice: voice.value,
        speed: Number(speed.value) });
}

function finish(seconds) {
    state.busy = false;
    const pace = state.seconds / seconds;
    setStatus(`${state.seconds.toFixed(1)} s of speech made in ${seconds.toFixed(1)} s, ${pace.toFixed(pace < 10 ? 1 : 0)}× faster than real time.`);
    publish({ state: "done" });
    renderModel();
    renderTransport();
}

// ─── Listeners ───
worker.onmessage = ({ data: m }) => {
    if (m.type === "progress") {
        (state.progress[m.language] ??= {})[m.stage] = m.fraction;
        if (m.language === state.language) renderModel();
    }
    else if (m.type === "ready") {
        state.ready[m.language] = m;
        if (m.language === state.language) {
            renderVoices();
            renderModel();
            if (!state.busy) publish({ state: "ready" });
        }
    }
    else if (m.type === "error") {
        if (m.id == null) { // loading failed: let the next visit or language switch try again
            state.asked[m.language] = false;
            if (m.language === state.language) {
                $("spModelStatus").textContent = `Wilga (${LANGUAGES[m.language]}) did not load: ${m.message}`;
                publish({ state: "error" });
            }
        }
        else if (m.id === state.id) {
            state.busy = false;
            setStatus(`Could not speak this: ${m.message}`, true);
            publish({ state: "error" });
            renderModel();
        }
    }
    else if (m.id !== state.id)
        return;
    else if (m.type === "plan")
        renderPlan(m.sentences);
    else if (m.type === "piece")
        renderPiece(m);
    else if (m.type === "done")
        finish(m.seconds);
};
worker.onerror = (e) => {
    $("spModelStatus").textContent = `The speech worker failed: ${e.message || "it could not start"}`;
    publish({ state: "error" });
};

for (const r of document.querySelectorAll("input[name=spLang]")) {
    r.onchange = () => {
        state.language = r.value;
        localStorage.setItem("speakLang", state.language);
        renderLanguage();
        load(state.language);
    };
}
text.oninput = () => { state.edited = true; renderModel(); };
text.onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) speak(); };
voice.onchange = () => { localStorage.setItem(`speakVoice.${state.language}`, voice.value); publish({ voice: voice.value }); };
speed.oninput = () => { localStorage.setItem("speakSpeed", speed.value); renderSpeed(); };
speakBtn.onclick = speak;
playBtn.onclick = () => { if (player.playing) player.pause(); else player.play(); };

wave.onpointerdown = (e) => {
    if (!state.seconds)
        return;
    const to = (ev) => player.seek((ev.clientX - wave.getBoundingClientRect().left) / wave.clientWidth * state.seconds);
    to(e);
    wave.setPointerCapture(e.pointerId);
    wave.onpointermove = to;
    wave.onpointerup = wave.onpointercancel = () => { wave.onpointermove = null; };
};
list.onclick = (e) => {
    const mark = state.marks.find((m) => m.el === e.target);
    if (mark) player.play(mark.t0);
};
new ResizeObserver(drawWave).observe(wave);

// The model is fetched the first time the view is shown, not with the page. Leaving the view stops the sound.
const shown = () => {
    if (document.body.dataset.view === "speak") { load(state.language); drawWave(); }
    else if (player.playing) player.pause();
};
new MutationObserver(shown).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });

// ─── Init ───
const savedSpeed = Number(localStorage.getItem("speakSpeed"));
if (savedSpeed >= Number(speed.min) && savedSpeed <= Number(speed.max))
    speed.value = String(savedSpeed);
renderSpeed();
renderLanguage();
renderTransport();
publish({ state: "idle" });
shown();
