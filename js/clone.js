// The Clone view: text to speech in a copied voice with Reverb-TTS (software-mansion/Reverb-TTS, CC BY-NC 4.0).
// The model runs on this device's GPU through ruNNtime (js/reverb/runntime.js); js/speech-out.js plays and draws
// the speech. A voice is a few seconds of someone speaking, as codec codes with their transcript: a preset from
// the model's repository, or the user's own, recorded here and kept in this browser.
// It publishes its state on #viewClone: data-state (idle | unsupported | loading | ready | speaking | done | error),
// data-language, data-voice, data-own (0 | 1: a recorded voice is kept), data-rec (idle | recording | encoding |
// done | error), data-planned (pieces the text was cut into), and from speech-out.js data-pieces, data-duration,
// data-playing, data-position.
import { speechOut } from "./speech-out.js";
import { SAMPLES } from "./samples.js";

// ─── Constants ───
const LANGUAGES = { pl: "Polish", en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian", pt: "Portuguese" };
const HUB = "https://huggingface.co/software-mansion/Reverb-TTS/resolve/main";
// The preset voices in the model's repository (voices/<name>.json): [language, what the speaker sounds like].
const PRESETS = {
    pl_male_standard: ["pl", "man"],
    en_female_narrator: ["en", "woman, narrator"], en_female_whisper: ["en", "woman, whispering"],
    en_male_narrator_1: ["en", "man, narrator 1"], en_male_narrator_2: ["en", "man, narrator 2"], en_male_angry: ["en", "man, angry"],
    de_female_standard: ["de", "woman"], de_male_standard: ["de", "man"],
    fr_female_standard: ["fr", "woman"], fr_male_standard: ["fr", "man"],
    es_male_standard_1: ["es", "man 1"], es_male_standard_2: ["es", "man 2"],
    it_male_standard: ["it", "man"], it_male_expressive: ["it", "man, expressive"],
    pt_female_standard: ["pt", "woman"], pt_male_standard: ["pt", "man"],
};
// What the user reads aloud to record a voice: its words are the recording's transcript.
const READ = {
    pl: "Dzień dobry, to jest mój głos. Czytam to zdanie spokojnie i wyraźnie, żeby model mógł go dobrze naśladować.",
    en: "Hello, this is my voice. I am reading this sentence calmly and clearly, so that the model can learn to copy it.",
    de: "Guten Tag, das ist meine Stimme. Ich lese diesen Satz ruhig und deutlich vor, damit das Modell sie nachahmen kann.",
    fr: "Bonjour, voici ma voix. Je lis cette phrase calmement et clairement, pour que le modèle puisse l\u2019imiter.",
    es: "Hola, esta es mi voz. Leo esta frase con calma y claridad, para que el modelo pueda imitarla.",
    it: "Buongiorno, questa è la mia voce. Leggo questa frase con calma e chiarezza, perché il modello possa imitarla.",
    pt: "Olá, esta é a minha voz. Leio esta frase com calma e clareza, para que o modelo a possa imitar.",
};
const OWN = "own";                          // the value of the recorded voice in the voice list
const MODEL_MB = 240, ENCODER_MB = 170;     // download sizes, for the labels
const FRAMES_PER_SECOND = 25;               // codec frames in a second of a voice
// The longest speech asked of the model in one call. Every call also pays for the voice it copies, and long
// calls slow down more than in proportion: on an integrated GPU pieces of 5 s were made at 0.4 of real time,
// of 8 s at 0.6 and of 17 s at 0.45.
const PIECE_SECONDS = 10;
const PIECE_GAP = 0.2;                      // seconds of silence between two pieces
const RECORD_MIN = 3, RECORD_MAX = 12;      // seconds of a recorded voice
const RECORD_RATE = 24000;                  // the sample rate the voice encoder takes
const RECORD_PEAK = 0.9, RECORD_GAIN = 40;  // a quiet recording is turned up to this peak, by this much at most
const RECORD_SILENT = 0.001;                // a recording that never gets louder than this is a muted microphone
// Where a text may be cut, best first: after a sentence or at a line break, after a comma, between words.
const CUTS = [/(?<=[.!?]["\u201d\u00bb')\]]*)\s+|\n+/u, /(?<=[,;:])\s+/u, /\s+/u];

// ─── State ───
const state = {
    language: LANGUAGES[localStorage.getItem("cloneLang")] ? localStorage.getItem("cloneLang") : "pl",
    edited: false,      // the text is the user's own, so a language switch keeps it
    tts: null,          // the loaded model
    loading: false,
    progress: 0,        // fraction of the model on the GPU
    loadSeconds: 0,
    failed: "",         // why the model did not load
    id: 0,              // the current request; a newer one or Stop ends the older
    voices: {},         // preset name -> voice, once fetched
    own: null,          // the recorded voice
    blocks: [],         // {el, t0, t1} for every piece of the plan; t0 is null until it is made
    now: null,
    autoplay: false,    // the speech still has to start by itself
};
const rec = { opening: false, on: false, stream: null, recorder: null, context: null, startedAt: 0, frame: 0, encoding: false };
let engine = null;      // a promise of {lib, verbalize, cache, model}: the library and the GPU device, set up once

// ─── DOM refs ───
const $ = (id) => document.getElementById(id);
const view = $("viewClone"), text = $("clText"), speakBtn = $("clSpeak"), voice = $("clVoice"), language = $("clLang");
const list = $("clList"), playBtn = $("clPlay"), ownBtn = $("clOwn");
const dlg = $("cloneDlg"), ownLanguage = $("clOwnLang"), recordBtn = $("clRecord");

// ─── Helpers ───
const supported = "gpu" in navigator;
const letters = (s) => s.replace(/[^\p{L}\p{N}]/gu, "").length;
const message = (error) => String((error && error.message) || error);

function publish(patch) {
    for (const [k, v] of Object.entries(patch))
        view.dataset[k] = String(v);
}

function setStatus(words, error = false) {
    $("clStatus").textContent = words;
    $("clStatus").classList.toggle("err", error);
}

function setOwnStatus(words, error = false) {
    $("clOwnStatus").textContent = words;
    $("clOwnStatus").classList.toggle("err", error);
}

// The library, the text front end and the GPU device. The model's weights are kept in the browser's own
// storage (OPFS) once downloaded.
function boot() {
    engine ??= (async () => {
        const [lib, verbalis] = await Promise.all([import("./reverb/runntime.js"), import("./reverb/verbalis.js")]);
        const root = await lib.tgpu.init({ device: { optionalFeatures: ["subgroups", "shader-f16"] } });
        lib.initRunntime(root);
        root.device.lost.then((info) => lost(info.message));
        const cache = await lib.createOpfsCache("talk-talk-reverb").catch(() => undefined);
        const made = {};
        // numbers, dates and symbols written out in words, the way the model has to read them
        const verbalize = (words, l) => (made[l] ??= new verbalis.Verbalizer(verbalis[l]())).process(words);
        return { lib, verbalize, cache, model: lib.models.textToSpeech.REVERB.DEFAULT };
    })();
    engine.catch(() => { engine = null; });
    return engine;
}

async function voiceOf(name) {
    if (name === OWN)
        return state.own;
    if (!state.voices[name]) {
        const answer = await fetch(`${HUB}/voices/${name}.json`);
        if (!answer.ok)
            throw new Error(`the voice ${name} did not download (${answer.status})`);
        const v = await answer.json();
        state.voices[name] = { codes: Int32Array.from(v.codes), frames: v.frames, transcript: v.transcript, language: v.language };
    }
    return state.voices[name];
}

const voiceSeconds = (v) => (v.speechFrames ?? v.frames) / FRAMES_PER_SECOND;

// Cuts a text into pieces that pass `fits`, at the best places it can: CUTS, in order.
function cut(words, fits, level = 0) {
    if (fits(words) || level >= CUTS.length)
        return [words];
    const done = [];
    let run = "";
    for (const part of words.split(CUTS[level]).map((s) => s.trim()).filter(Boolean)) {
        const joined = run ? `${run} ${part}` : part;
        if (fits(joined)) { run = joined; continue; }
        if (run) done.push(run);
        if (fits(part)) run = part;
        else { done.push(...cut(part, fits, level + 1)); run = ""; }
    }
    if (run) done.push(run);
    return done;
}

function saveOwn() {
    try {
        if (state.own) localStorage.setItem("cloneOwnVoice", JSON.stringify({ ...state.own, codes: Array.from(state.own.codes) }));
        else localStorage.removeItem("cloneOwnVoice");
    }
    catch { /* no room: the voice lasts until the page is closed */ }
}

function readOwn() {
    try {
        const v = JSON.parse(localStorage.getItem("cloneOwnVoice"));
        if (v && Array.isArray(v.codes) && v.frames > 0 && LANGUAGES[v.language])
            return { ...v, codes: Int32Array.from(v.codes) };
    }
    catch { /* not a voice */ }
    return null;
}

// ─── Player ───
const out = speechOut({ view, wave: $("clWave"), playBtn, time: $("clTime"), onPlayhead: renderNow });

// ─── Render ───
function renderModel() {
    const bar = $("clBarWrap"), status = $("clModelStatus");
    bar.classList.toggle("done", !state.loading);
    $("clBar").style.width = `${Math.round(100 * state.progress)}%`;
    if (!supported) {
        speakBtn.textContent = "Speak";
        speakBtn.disabled = true;
        status.textContent = "Reverb runs on the GPU: it needs a browser with WebGPU, such as Chrome or Edge on a desktop.";
    }
    else if (state.tts) {
        speakBtn.textContent = out.busy ? "Stop" : "Speak";
        speakBtn.disabled = !out.busy && !text.value.trim();
        status.textContent = `Reverb is ready on the GPU, loaded in ${state.loadSeconds.toFixed(1)} s.`;
    }
    else if (state.loading) {
        speakBtn.textContent = "Speak";
        speakBtn.disabled = true;
        status.textContent = `Loading Reverb onto the GPU: ${Math.round(100 * state.progress)}%`;
    }
    else {
        speakBtn.textContent = `Download Reverb (about ${MODEL_MB} MB)`;
        speakBtn.disabled = false;
        status.textContent = state.failed ? `Reverb did not load: ${state.failed}`
            : "The model is downloaded once from the Hugging Face Hub and kept in this browser.";
    }
    status.classList.toggle("err", Boolean(state.failed) && !state.tts && !state.loading);
    ownBtn.disabled = !supported;
}

function renderVoices() {
    voice.replaceChildren();
    if (state.own) {
        const group = document.createElement("optgroup");
        group.label = "Yours";
        group.append(new Option(`Your voice (recorded in ${LANGUAGES[state.own.language]})`, OWN));
        voice.append(group);
    }
    const groups = {};
    for (const [name, [l, sounds]] of Object.entries(PRESETS)) {
        if (!groups[l]) {
            groups[l] = document.createElement("optgroup");
            groups[l].label = LANGUAGES[l];
        }
        groups[l].append(new Option(`${LANGUAGES[l]}: ${sounds}`, name));
    }
    // the language of the text first: its voices have no accent in it
    voice.append(groups[state.language], ...Object.keys(groups).filter((l) => l !== state.language).map((l) => groups[l]));
    const saved = localStorage.getItem(`cloneVoice.${state.language}`);
    const first = Object.keys(PRESETS).find((name) => PRESETS[name][0] === state.language);
    voice.value = (saved === OWN ? state.own : PRESETS[saved]) ? saved : first;
    ownBtn.querySelector("span").textContent = state.own ? "Record your voice again" : "Record your voice";
    publish({ voice: voice.value, own: state.own ? 1 : 0 });
    renderReference();
}

// The few seconds the chosen voice is copied from. A preset's file is fetched once the view is on screen.
async function renderReference() {
    const note = $("clRef"), name = voice.value;
    if (document.body.dataset.view !== "clone" && name !== OWN && !state.voices[name])
        return;
    try {
        const v = await voiceOf(name);
        if (voice.value !== name)
            return;
        note.textContent = `Copied from ${voiceSeconds(v).toFixed(1)} s of speech in ${LANGUAGES[v.language]}: \u201c${v.transcript}\u201d`;
        note.classList.remove("err");
    }
    catch (error) {
        if (voice.value !== name)
            return;
        note.textContent = `Could not read this voice: ${message(error)}`;
        note.classList.add("err");
    }
}

function renderLanguage() {
    language.value = state.language;
    text.lang = state.language;
    if (!state.edited)
        text.value = SAMPLES[state.language];
    publish({ language: state.language });
    renderVoices();
    renderModel();
}

// The pieces the text was cut into. The first `made` of them already have their speech and keep their blocks.
function renderPlan(pieces, made = 0) {
    state.blocks = pieces.map((piece, i) => {
        if (i < made)
            return state.blocks[i];
        const el = document.createElement("div"), said = document.createElement("p");
        el.className = "sp-sent cl-piece pending";
        said.className = "sp-said";
        said.textContent = piece;
        el.append(said);
        return { el, t0: null, t1: null };
    });
    if (!state.blocks.includes(state.now))
        state.now = null;
    list.replaceChildren(...state.blocks.map((b) => b.el));
    list.hidden = false;
    $("clEmpty").hidden = true;
    publish({ planned: pieces.length });
}

function renderNow(t) {
    const hit = state.blocks.find((b) => b.t0 !== null && t >= b.t0 && t < b.t1) ?? null;
    if (hit === state.now)
        return;
    state.now?.el.classList.remove("now");
    hit?.el.classList.add("now");
    hit?.el.scrollIntoView({ block: "nearest" });
    state.now = hit;
}

function renderRecorder() {
    const sentence = $("clSentence");
    sentence.textContent = READ[ownLanguage.value];
    sentence.lang = ownLanguage.value;
    recordBtn.textContent = rec.on ? "Stop" : "Record";
    recordBtn.classList.toggle("on", rec.on);
    recordBtn.disabled = rec.encoding;
    ownLanguage.disabled = rec.on || rec.encoding;
    $("clForget").hidden = !state.own;
}

// ─── Actions ───
function load() {
    if (!supported || state.tts || state.loading)
        return;
    const started = performance.now();
    Object.assign(state, { loading: true, progress: 0, failed: "" });
    publish({ state: "loading" });
    renderModel();
    boot().then(async (e) => {
        state.tts = await e.lib.createTextToSpeech(e.model, {
            cache: e.cache,
            onProgress: (name, done, total) => { state.progress = total ? done / total : 0; renderModel(); },
        });
        state.loadSeconds = (performance.now() - started) / 1000;
        // the weights are in this browser now: the next visit loads them unasked. Without the browser's storage
        // nothing was kept, and a next visit would download them again, so it asks again.
        if (e.cache) localStorage.setItem("cloneModel", "1");
        publish({ state: "ready" });
    }).catch((error) => {
        state.failed = message(error);
        publish({ state: "error" });
    }).finally(() => {
        state.loading = false;
        renderModel();
    });
}

async function speak() {
    const words = text.value.trim();
    if (!words || !state.tts || out.busy)
        return;
    out.unlock();
    const id = ++state.id, l = state.language, name = voice.value, started = performance.now();
    out.busy = true;
    out.clear(state.tts.sampleRate);
    state.autoplay = true;
    renderPlan([]);
    publish({ state: "speaking", voice: name });
    setStatus("Reading the text…");
    renderModel();
    try {
        const e = await boot(), from = await voiceOf(name);
        if (id !== state.id)    // stopped while the voice was downloading
            return;
        // The voice says the text's language, whatever language it was recorded in.
        const reference = { ...from, transcript: e.verbalize(from.transcript, from.language), language: l };
        const pace = letters(reference.transcript) / voiceSeconds(reference);   // letters this voice says in a second
        let limit = PIECE_SECONDS;
        const plan = (some) => cut(some, (piece) => letters(piece) / pace <= limit);
        let pieces = plan(e.verbalize(words, l));
        const total = pieces.reduce((a, piece) => a + letters(piece), 0), seed = Math.floor(Math.random() * 2 ** 31);
        renderPlan(pieces);
        let said = 0;
        for (let i = 0; i < pieces.length; i++) {
            setStatus(pieces.length > 1 ? `Making the speech: piece ${i + 1} of ${pieces.length}` : "Making the speech…");
            let audio;
            try {
                audio = await state.tts.synthesize(pieces[i], reference, { seed: seed + i });
            }
            catch (error) {
                // This GPU takes less speech at once than was asked: the rest of the text is cut into smaller pieces.
                const most = /more than the (\d+) this device/.exec(message(error));
                if (!most || limit < 2 || id !== state.id)
                    throw error;
                limit = Math.min(limit / 2, 0.8 * most[1] / FRAMES_PER_SECOND);
                pieces = [...pieces.slice(0, i), ...pieces.slice(i).flatMap(plan)];
                renderPlan(pieces, i);
                i--;
                continue;
            }
            if (id !== state.id)
                return;
            const made = out.append(audio, PIECE_GAP), block = state.blocks[i];
            Object.assign(block, { t0: made.t0, t1: out.seconds });
            block.el.classList.remove("pending");
            said += letters(pieces[i]);
            // The speech starts by itself once the last piece can be made before the playhead gets to it: at once
            // on a GPU faster than real time, after some buffering on a slower one.
            const speed = out.seconds / ((performance.now() - started) / 1000), whole = out.seconds * total / Math.max(1, said);
            const lastAt = whole * (1 - letters(pieces.at(-1)) / total);
            if (state.autoplay && !out.playing && (i === pieces.length - 1 || (whole - out.seconds) / speed <= lastAt)) {
                state.autoplay = false;
                out.play(0);
            }
            else out.join(made);
        }
        const seconds = (performance.now() - started) / 1000, speed = out.seconds / seconds;
        setStatus(`${out.seconds.toFixed(1)} s of speech made in ${seconds.toFixed(1)} s, `
            + (speed >= 1 ? `${speed.toFixed(1)}× faster than real time.` : `${(1 / speed).toFixed(1)}× slower than real time.`));
        publish({ state: "done" });
    }
    catch (error) {
        if (id === state.id) {
            setStatus(`Could not speak this: ${message(error)}`, true);
            publish({ state: "error" });
        }
    }
    finally {
        if (id === state.id) {
            out.busy = false;
            renderModel();
        }
    }
}

// Stop: the piece on the GPU cannot be taken back, so the model finishes it and its sound is dropped.
function stop() {
    state.id++;
    state.autoplay = false;
    out.busy = false;
    for (const b of state.blocks) if (b.t0 === null) b.el.remove();
    state.blocks = state.blocks.filter((b) => b.t0 !== null);
    setStatus(out.pieces.length ? "Stopped. The pieces already made are kept." : "Stopped.");
    publish({ state: state.tts ? "ready" : "idle", planned: state.blocks.length });
    renderModel();
}

// The GPU went away (a driver reset, the browser's GPU process starting again) and took the model with it.
// The button offers the model again: that makes a new device and loads the weights kept in this browser.
function lost(why) {
    engine = null;
    state.tts = null;
    if (out.busy) stop();
    state.failed = `the GPU stopped${why ? ` (${why})` : ""}. Load the model again.`;
    publish({ state: "error" });
    renderModel();
}

// Recording a voice: the microphone goes to a MediaRecorder; a level meter shows it is heard.
async function record() {
    if (rec.opening)    // a second press while the microphone opens: one recording, not two microphones
        return;
    rec.opening = true;
    setOwnStatus("");
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    catch (error) {
        setOwnStatus(`The microphone did not open: ${message(error)}`, true);
        publish({ rec: "error" });
        return;
    }
    finally {
        rec.opening = false;
    }
    if (!dlg.open) { stream.getTracks().forEach((t) => t.stop()); return; }
    rec.stream = stream;
    const chunks = [];
    rec.recorder = new MediaRecorder(rec.stream);
    rec.recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.recorder.onstop = () => recorded(new Blob(chunks, { type: rec.recorder.mimeType }), (performance.now() - rec.startedAt) / 1000);
    rec.context = new AudioContext();
    const meter = rec.context.createAnalyser(), samples = new Float32Array(1024);
    meter.fftSize = 1024;
    rec.context.createMediaStreamSource(rec.stream).connect(meter);
    rec.startedAt = performance.now();
    rec.on = true;
    rec.recorder.start();
    publish({ rec: "recording" });
    renderRecorder();
    const frame = () => {
        if (!rec.on)
            return;
        const seconds = (performance.now() - rec.startedAt) / 1000;
        meter.getFloatTimeDomainData(samples);
        const level = Math.sqrt(samples.reduce((a, x) => a + x * x, 0) / samples.length);
        $("clMeter").style.width = `${Math.min(100, Math.round(level * 600))}%`;
        setOwnStatus(`Recording: ${seconds.toFixed(1)} s. Press Stop after the sentence; it stops by itself at ${RECORD_MAX} s.`);
        if (seconds >= RECORD_MAX) endRecording();
        else rec.frame = requestAnimationFrame(frame);
    };
    frame();
}

function endRecording(keep = true) {
    if (!rec.on)
        return;
    rec.on = false;
    cancelAnimationFrame(rec.frame);
    if (!keep) rec.recorder.onstop = null;
    rec.recorder.stop();
    rec.stream.getTracks().forEach((t) => t.stop());
    rec.context.close();
    $("clMeter").style.width = "0";
    renderRecorder();
}

// The recording becomes a voice: the codec's encoder turns it into codes, on the GPU.
async function recorded(blob, seconds) {
    const l = ownLanguage.value;
    if (seconds < RECORD_MIN) {
        setOwnStatus(`That was ${seconds.toFixed(1)} s. Reverb needs at least ${RECORD_MIN} s of speech: record it again.`, true);
        publish({ rec: "error" });
        return;
    }
    rec.encoding = true;
    publish({ rec: "encoding" });
    renderRecorder();
    let maker = null;
    try {
        setOwnStatus("Loading the voice encoder…");
        const e = await boot();
        const samples = await e.lib.decodeAudio(await blob.arrayBuffer(), RECORD_RATE);
        // The copied voice is as loud as its recording, so a quiet microphone is turned up first.
        const peak = samples.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
        if (peak < RECORD_SILENT)
            throw new Error("the microphone gave only silence. Check that it is not muted.");
        const gain = Math.min(RECORD_GAIN, RECORD_PEAK / peak);
        for (let i = 0; i < samples.length; i++) samples[i] *= gain;
        maker = await e.lib.createVoiceMaker(e.model, {
            cache: e.cache,
            onProgress: (name, done, total) => { $("clMeter").style.width = `${total ? Math.round(100 * done / total) : 0}%`; },
        });
        setOwnStatus("Turning the recording into a voice…");
        const most = Math.floor(Math.min(RECORD_MAX, maker.maxSeconds) * RECORD_RATE);
        state.own = await maker.fromRecording(samples.subarray(0, most), { sampleRate: RECORD_RATE, transcript: READ[l], language: l });
        saveOwn();
        localStorage.setItem(`cloneVoice.${state.language}`, OWN);
        renderVoices();
        publish({ rec: "done" });
        setOwnStatus("");
        if (dlg.open) dlg.close();
    }
    catch (error) {
        setOwnStatus(`Could not make a voice from this recording: ${message(error)}`, true);
        publish({ rec: "error" });
    }
    finally {
        maker?.dispose(); // the encoder is needed only here: its GPU memory goes back
        rec.encoding = false;
        $("clMeter").style.width = "0";
        renderRecorder();
    }
}

function forget() {
    state.own = null;
    saveOwn();
    for (const l of Object.keys(LANGUAGES))
        if (localStorage.getItem(`cloneVoice.${l}`) === OWN) localStorage.removeItem(`cloneVoice.${l}`);
    renderVoices();
    renderRecorder();
    setOwnStatus("Your voice is removed from this browser.");
}

// ─── Listeners ───
language.onchange = () => {
    state.language = language.value;
    localStorage.setItem("cloneLang", state.language);
    renderLanguage();
};
text.oninput = () => { state.edited = true; renderModel(); };
text.onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && state.tts) speak(); };
voice.onchange = () => {
    localStorage.setItem(`cloneVoice.${state.language}`, voice.value);
    publish({ voice: voice.value });
    renderReference();
};
speakBtn.onclick = () => {
    if (!state.tts) load();
    else if (out.busy) stop();
    else speak();
};
playBtn.addEventListener("click", () => { state.autoplay = false; }); // the user took over: no start by itself
list.onclick = (e) => {
    const block = state.blocks.find((b) => b.el.contains(e.target));
    if (block && block.t0 !== null) { state.autoplay = false; out.play(block.t0); }
};
ownBtn.onclick = () => {
    ownLanguage.value = state.language;
    setOwnStatus("");
    publish({ rec: "idle" });
    renderRecorder();
    dlg.showModal();
};
ownLanguage.onchange = renderRecorder;
recordBtn.onclick = () => { if (rec.on) endRecording(); else record(); };
$("clForget").onclick = forget;
dlg.addEventListener("close", () => { // closed while recording: the recording is dropped
    if (!rec.on)
        return;
    endRecording(false);
    publish({ rec: "idle" });
});

// The model is loaded when the view is first shown, if it is already in this browser; a first download waits
// for the button. Leaving the view stops the sound.
const shown = () => {
    if (document.body.dataset.view === "clone") {
        if (localStorage.getItem("cloneModel")) load();
        renderReference();
        out.draw();
    }
    else {
        state.autoplay = false; // speech still being made must not start by itself in a view that is not shown
        if (out.playing) out.pause();
    }
};
new MutationObserver(shown).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });

// ─── Init ───
window.clone = { state, out }; // for probes and the console, like window.app of the Transcribe view
for (const [code, name] of Object.entries(LANGUAGES)) {
    language.add(new Option(name, code));
    ownLanguage.add(new Option(name, code));
}
state.own = readOwn();
renderLanguage();
out.renderTransport();
publish({ state: supported ? "idle" : "unsupported", rec: "idle", planned: 0 });
shown();
