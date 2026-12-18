// Modified for the edulab port (Talk Talk): see NOTICE.md for the list of changes. Original: Earshot by rjwittams, Apache 2.0.
// The demo page. meters.js must load first: it counts GPU and WebAssembly memory as they are created.
import { snapshot, trackModel, trackRuns } from "./meters.js";
import { Transcriber, LANGUAGES, storedModels, deleteStoredModel } from "./asr.js";
import { SAMPLE_RATE } from "./features.js";
import { LiveSession, wavBlob } from "./live.js";
import { runBenchmark, formatResults, deviceInfo } from "./benchmark.js";
import { Overview } from "./overview.js";
import { Picker } from "./picker.js";
import { TranscriptView } from "./transcript.js";
import { Loudness } from "./loudness.js";
import { VoiceModel } from "./speaker.js";
import { Speakers } from "./speakers.js";
import { labelled } from "./words.js";
// every id asked for is on the page, as the element type asked for
const $ = (id) => document.getElementById(id);
/** Whatever was thrown, read as an Error (its message and name), as the page always has. */
const asError = (e) => e;
const params = new URLSearchParams(location.search);
// A link can recreate a view (Copy link writes one): its settings override the remembered ones and are remembered.
// source mic|tab|media, media (an example's id), pace live|ahead, view script|timeline, wave 0|1, line 0|1,
// speakers 0|1, speed; and, read later: lang, style, run (transcribe the example on load), t (then play from), full.
const LINKED = [
    ["source", "source", (v) => ["mic", "tab", "media"].includes(v)],
    ["media", "media", (v) => ["reading", "kennedy", "britt"].includes(v)],
    ["pace", "pace", (v) => v === "live" || v === "ahead"],
    ["view", "view", (v) => v === "script" || v === "timeline"],
    ["wave", "wave", (v) => v === "0" || v === "1"],
    ["line", "tlFit", (v) => v === "0" || v === "1"],
    ["speakers", "speakers", (v) => v === "0" || v === "1"],
    ["speed", "speed", (v) => ["0.75", "1", "1.25", "1.5", "2", "3"].includes(v)],
];
for (const [param, key, ok] of LINKED) {
    const v = params.get(param);
    if (v != null && ok(v))
        localStorage.setItem(key, v);
}
const MODELS = [
    { id: "q4", name: "Nano", why: "Fast on phones and laptops alike." },
    { id: "large-q4", name: "Large", why: "Cohere Transcribe 2.0 at full size: about four times slower, slightly more accurate." },
];
const names = new Intl.DisplayNames(["en"], { type: "language" });
for (const l of LANGUAGES)
    $("lang").append(new Option(names.of(l), l));
if (LANGUAGES.includes(params.get("lang") || ""))
    $("lang").value = params.get("lang");
if (params.get("style") === "clean")
    $("mode").value = "clean";
let asr = null, audio = null, audioName = "audio", segments = [], busy = false, live = null, lastRun = null, lastLive = null;
window.app = { get asr() { return asr; }, get segments() { return segments; }, get view() { return tview; }, get speakers() { return speakers; }, snapshot }; // for the console and tests
const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);
const ms = (x) => `${Math.round(x)} ms`;
// ---- overview + player ------------------------------------------------------------------------------------
const loudness = new Loudness();
// a click or drag on the overview brings that part of the transcript into view, and moves playback there
const overview = new Overview($("tape"), { loudness, onSeek: (t, { dragging } = {}) => { scrollToTime(t, dragging); seek(t); } });
const player = $("player");
let doneRanges = null; // run ahead: the stretches transcribed so far (null: all)
let wantFrom = 0; // run ahead goes on from here: where playback was last put
function seek(t) {
    wantFrom = t;
    if (!player.src || live)
        return;
    player.currentTime = t;
    overview.setPlayhead(t);
    highlight();
}
$("play").onclick = () => (player.paused ? player.play() : player.pause());
// playback speed: the player's rate, and when media plays along, how fast it is fed to the model
let rate = [0.75, 1, 1.25, 1.5, 2, 3].includes(Number(localStorage.getItem("speed"))) ? Number(localStorage.getItem("speed")) : 1;
$("speed").value = String(rate);
player.preservesPitch = true;
player.playbackRate = rate;
$("speed").onchange = () => {
    rate = +$("speed").value;
    localStorage.setItem("speed", String(rate));
    player.playbackRate = rate;
    if (live?.media)
        live.setRate(rate);
};
player.addEventListener("loadedmetadata", () => (player.playbackRate = rate)); // a new source resets it
player.addEventListener("play", () => { $("play").textContent = "Pause"; pinned = false; $("latest").hidden = true; requestAnimationFrame(follow); });
player.addEventListener("pause", () => ($("play").textContent = "Play"));
player.addEventListener("ended", () => ($("play").textContent = "Play"));
const playFrom = (t) => { seek(t); player.play(); };
const tview = new TranscriptView($("tview"), { onSeek: playFrom, loudness });
// Two presets of one view: Script (words flow like text) and Timeline (words placed by time). The waveform is an
// option for Script (Timeline always has it); squeezing words onto one line is an option for Timeline.
let preset = localStorage.getItem("view") === "timeline" ? "timeline" : "script", shown = { done: [] };
$("wave").checked = localStorage.getItem("wave") != null ? localStorage.getItem("wave") === "1" : localStorage.getItem("view") === "score";
$("tlFit").checked = localStorage.getItem("tlFit") === "1";
function applyView() {
    for (const r of document.querySelectorAll("input[name=view]"))
        r.checked = r.value === preset;
    $("waveOpt").hidden = preset === "timeline";
    $("tlOpt").hidden = preset !== "timeline";
    tview.set({ pace: preset === "timeline" ? "time" : "text", wave: $("wave").checked, fit: $("tlFit").checked });
}
// the radios' values are the presets
for (const r of document.querySelectorAll("input[name=view]"))
    r.onchange = () => { preset = r.value; localStorage.setItem("view", preset); applyView(); };
$("wave").onchange = () => { localStorage.setItem("wave", $("wave").checked ? "1" : "0"); applyView(); };
$("tlFit").onchange = () => { localStorage.setItem("tlFit", $("tlFit").checked ? "1" : "0"); applyView(); };
// column widths chosen by dragging a divider, per preset
try {
    const c = JSON.parse(localStorage.getItem("colEm") || "null");
    if (c)
        tview.opts.colEm = { text: c.text ?? null, time: c.time ?? null };
}
catch { /* a bad value: the defaults */ }
tview.onColumns = (c) => localStorage.setItem("colEm", JSON.stringify(c));
applyView();
function rerender() {
    shown.live ? renderLive(shown.finals, shown.tentative, shown.session, shown.pending) : shown.done.length || shown.partial ? render(shown.done, shown.partial) : null;
}
// ---- speakers ---------------------------------------------------------------------------------------------
let speakers = null, voiceModel = null, labelling = Promise.resolve();
// the views ask for names and chips only while speakers are on
const spkUI = {
    active: () => !!speakers,
    name: (id) => speakers.nameOf(id),
    color: (el, id) => getComputedStyle(el).getPropertyValue(`--spk${id % 6}`).trim(),
    chip: (id) => chip(id),
    version: () => speakers?.version || 0,
};
tview.spk = spkUI;
function chip(id) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "spk";
    b.style.setProperty("--c", `var(--spk${id % 6})`);
    b.textContent = speakers.nameOf(id);
    b.title = speakers.named(id) ? "Rename" : "Name this speaker";
    b.onclick = (e) => { e.stopPropagation(); nameChip(b, id); };
    return b;
}
function nameChip(b, id) {
    const inp = document.createElement("input");
    inp.value = speakers.named(id) ? speakers.nameOf(id) : "";
    inp.placeholder = speakers.nameOf(id);
    inp.setAttribute("aria-label", `Name for ${speakers.nameOf(id)}`);
    // suggest the names already known: picking one says this is that person (merged, if they're in this recording)
    const known = new Set([...Speakers.saved().map((v) => v.name), ...speakers.clusters.map((c, i) => (i !== id && c.merged == null ? c.name : null))].filter((n) => !!n));
    $("voiceNames").replaceChildren(...[...known].map((n) => new Option(n)));
    inp.setAttribute("list", "voiceNames");
    b.onclick = null;
    b.textContent = "";
    b.append(inp);
    inp.focus();
    let done = false;
    const finish = (save) => {
        if (done)
            return;
        done = true;
        if (save && inp.value.trim()) {
            const to = speakers.rename(id, inp.value);
            if (to !== id)
                relabel(id, to);
        }
        tview.refresh();
        voicesReadout();
    };
    inp.onkeydown = (e) => { if (e.key === "Enter")
        finish(true);
    else if (e.key === "Escape")
        finish(false); };
    inp.onblur = () => finish(true);
}
/** Words said by speaker `from` are now `to` (two speakers named as one person). */
function relabel(from, to) {
    const arrays = [segments, shown.done, shown.finals, shown.partial ? [shown.partial] : null, shown.pending, live?.finals];
    for (const arr of arrays)
        for (const s of arr || [])
            for (const w of s?.words || [])
                if (w.speaker === from)
                    w.speaker = to;
}
function voicesReadout() {
    const saved = Speakers.saved();
    $("voicesBox").hidden = !speakers && !saved.length;
    const dlEl = $("voices");
    dlEl.textContent = "";
    if (!saved.length) {
        dlEl.innerHTML = '<dt>None named yet</dt><dd></dd>';
        return;
    }
    for (const v of saved) {
        const dt = document.createElement("dt"), dd = document.createElement("dd"), b = document.createElement("button");
        dt.textContent = v.name;
        if (v.prints.length > 1)
            dt.title = `${v.prints.length} voice prints, from recordings that sounded different`;
        if (v.prints.length > 1) {
            const n = document.createElement("small");
            n.textContent = ` ${v.prints.length} prints`;
            dt.append(n);
        }
        b.className = "btn";
        b.textContent = "Forget";
        b.onclick = () => { Speakers.forget(v.name); voicesReadout(); };
        dd.append(b);
        dlEl.append(dt, dd);
    }
}
// Early guesses for the sentence still being spoken, on a budget. A voice print costs ~15-45 ms on a laptop GPU,
// against hundreds for re-reading a long sentence, so the budget is the guesses' own share: at most GUESS_SHARE of
// the last 10 s, never while a committed sentence waits for the model (live mode is falling behind), and not when
// the models are nearly saturated. One voice print per update, so a loaded GPU simply gets fewer guesses.
const GUESS_SHARE = 0.1, GUESS_MAX_BUSY = 0.9;
let guessing = false;
const guessRuns = [];
function guessSpeakers(session, pending) {
    if (!speakers || guessing || !pending?.length || session.queue.length)
        return;
    const now = performance.now();
    while (guessRuns.length && guessRuns[0][0] < now - 10000)
        guessRuns.shift();
    const spent = guessRuns.reduce((a, [, ms]) => a + ms, 0);
    if (spent > GUESS_SHARE * 10000 || snapshot().modelBusy > GUESS_MAX_BUSY)
        return;
    guessing = true;
    const s = speakers;
    s.guess(pending, (a, b) => session.audioRange(a, b), session.total / SAMPLE_RATE)
        .then((changed) => {
        if (!changed)
            return;
        guessRuns.push([performance.now(), voiceModel.lastRunMs || 0]); // speakers on: the voice model is loaded
        if (s === speakers && live === session) {
            s.annotate(shown.pending || []);
            rerender();
        }
    })
        .catch((e) => console.error(e))
        .finally(() => { guessing = false; });
}
/** Label segments' words with speakers (queued, one batch at a time), then redraw. */
function labelSpeakers(segs, audioOf) {
    if (!speakers)
        return labelling;
    labelling = labelling.then(() => speakers?.label(segs, audioOf)).then(() => tview.refresh()).catch((e) => console.error(e));
    return labelling;
}
const audioOfClip = (a) => (t0, t1) => a.subarray(Math.floor(t0 * SAMPLE_RATE), Math.floor(t1 * SAMPLE_RATE));
$("spk").checked = localStorage.getItem("speakers") === "1";
$("spk").onchange = () => { optsSummary(); setSpeakers($("spk").checked); };
async function setSpeakers(on) {
    localStorage.setItem("speakers", on ? "1" : "0");
    if (!on) {
        speakers = null;
        tview.refresh();
        voicesReadout();
        return;
    }
    if (!voiceModel) {
        const was = $("status").textContent;
        $("status").textContent = "Loading the voice model (27 MB the first time)…";
        try {
            voiceModel = await VoiceModel.load(localModels ? undefined : VOICE_HUB, { device: choice.device });
            trackRuns(voiceModel.session, "run");
        }
        catch (e) {
            $("status").innerHTML = "";
            const err = document.createElement("span");
            err.className = "err";
            err.textContent = `The voice model could not be loaded (${asError(e).message}).`;
            $("status").append(err);
            $("spk").checked = false;
            return;
        }
        $("status").textContent = was;
    }
    speakers = new Speakers(voiceModel);
    if (demoMeta?.voices)
        speakers.seed(demoMeta.voices);
    voicesReadout();
    if (!live && audio && segments.length) {
        for (const s of segments)
            s.speakersDone = false;
        await labelSpeakers(segments, audioOfClip(audio));
    }
}
function follow() {
    overview.setPlayhead(player.currentTime);
    highlight();
    // keep the words being played in sight
    const y = tview.heightAt(player.currentTime);
    if (y < tbody.scrollTop || y > tbody.scrollTop + tbody.clientHeight - 60)
        tbody.scrollTo({ top: tview.scrollTarget(player.currentTime, tbody.clientHeight), behavior: "smooth" });
    if (!player.paused)
        requestAnimationFrame(follow);
}
function scrollToTime(t, instant) {
    pinned = !!live && t > loudness.duration - 2;
    tbody.scrollTo({ top: tview.scrollTarget(t, tbody.clientHeight), behavior: instant ? "instant" : "smooth" });
}
function syncOverview() {
    overview.setTranscript(tview.spans(), doneRanges);
    overview.setView($("tview").hidden ? null : tview.timeRange(tbody.scrollTop, tbody.scrollTop + tbody.clientHeight));
}
tview.onLayout = syncOverview;
const showTape = (on) => ($("tapeHint").hidden = on);
// ---- model loading ----------------------------------------------------------------------------------------
const oneOf = (v, options) => (options.includes(v) ? v : null);
const choice = {
    model: params.get("model") || "q4",
    device: params.get("device") === "wasm" ? "wasm" : "webgpu",
    decoder: oneOf(params.get("decoder"), ["custom", "webgpu", "wasm"]),
    encoder: oneOf(params.get("encoder"), ["fp16", "fp32"]),
};
// Model files come from Hugging Face; on this machine or the LAN (development) from app/models, a link to onnx/.
// ?models=hub or ?models=local overrides.
const HUB = {
    q4: "https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4/resolve/main/",
    "large-q4": "https://huggingface.co/rjwittams/cohere-transcribe-2-onnx-q4/resolve/main/",
};
const VOICE_HUB = "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx";
const devHost = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|.+\.local)$/.test(location.hostname);
const localModels = params.get("models") === "local"; // edulab port: the Hub by default, on a dev host too
const modelDir = (id) => (localModels || !HUB[id] ? `models/${id}/` : HUB[id]);
const modelName = (id) => MODELS.find((m) => m.id === id)?.name || id;
$("engineName").textContent = choice.device === "wasm" ? "CPU" : "GPU"; // edulab port: the model has its own switch beside it
const t0 = performance.now();
Transcriber.load({
    model: choice.model,
    dir: modelDir(choice.model),
    device: choice.device === "wasm" ? "wasm" : "auto",
    decoderDevice: choice.decoder,
    encoder: choice.encoder,
    onProgress: (got, total) => {
        $("modelStatus").textContent = `Downloading ${modelName(choice.model)}: ${Math.round(got / 1e6)}${total ? ` of ${Math.round(total / 1e6)}` : ""} MB. This happens once; afterwards it loads from this device.`;
        if (total)
            $("modelBar").style.width = `${(100 * got) / total}%`;
    },
}).then((t) => {
    asr = t;
    trackModel(asr);
    $("modelBar").style.width = "100%";
    $("modelBarWrap").classList.add("done");
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const where = t.device === "webgpu" ? "the GPU" : "the CPU";
    const sources = { opfs: "from this device", cache: "from the browser cache", network: "from the network" };
    const from = sources[t.source] || t.source;
    const notes = [];
    if (t.decoderError)
        notes.push(`the hand-written decoder failed (${t.decoderError}), so ONNX Runtime's is used`);
    if (t.encoderError)
        notes.push(`the fp16 encoder failed (${t.encoderError}), so fp32 is used`);
    if (!t.persisted)
        notes.push("the browser may clear the stored model if space runs low");
    $("modelStatus").textContent = `${modelName(choice.model)} is ready on ${where}, loaded ${from} in ${secs} s.` + (notes.length ? ` Note: ${notes.join("; ")}.` : "");
    $("engineName").textContent = t.device === "webgpu" ? "GPU" : "CPU";
    $("benchOrtLabel").hidden = !t.gpuDecoder;
    const ortSize = (t.manifest.files["decoder.onnx"]?.size || 0) + (t.manifest.files["decoder.onnx.data"]?.size || 0);
    if (ortSize)
        $("benchOrtSize").textContent = `~${Math.round(ortSize / 1e6)} MB`;
    updateButtons();
    readout();
    fromLink();
}).catch((e) => {
    console.error(e);
    $("modelStatus").innerHTML = "";
    const err = document.createElement("span");
    err.className = "err";
    err.textContent = `The model could not load: ${asError(e).message}. Try Change to pick the CPU or a smaller model.`;
    $("modelStatus").append(err);
});
function updateButtons() {
    const idle = asr && !busy && !live;
    for (const r of document.querySelectorAll("input[name=source], input[name=pace], input[name=modelPick]"))
        r.disabled = !!live || busy;
    mediaPicker.disabled = !!live || busy;
    micPicker.disabled = !!live || busy;
    const st = $("start");
    st.disabled = !asr || (busy && !live) || (source === "tab" && !canShareTab);
    st.classList.toggle("on", !!live);
    st.textContent = live ? "Stop" : source === "mic" ? "Start listening" : source === "tab" ? "Choose a tab…"
        : pace === "live" ? "Play and transcribe" : busy ? "Transcribing…" : "Transcribe";
    $("play").hidden = !player.src || !!live;
    $("speedOpt").hidden = live ? !live.media : !(player.src || (source === "media" && pace === "live"));
    for (const id of ["copy", "srt", "json"])
        $(id).disabled = !segments.length || busy;
    $("benchRun").disabled = !idle;
    $("lang").disabled = $("mode").disabled = !!live;
    if (!live && !busy)
        $("latest").hidden = true;
}
// ---- sources ----------------------------------------------------------------------------------------------
// Where the audio comes from: the microphone, another tab (or the screen), or media: an example, a file opened
// here, or an earlier recording. Media can be transcribed as it plays (the same path as live audio) or ahead of
// playback, as fast as the device allows.
let source = oneOf(localStorage.getItem("source"), ["mic", "tab", "media"]) ?? "media";
let pace = localStorage.getItem("pace") === "ahead" ? "ahead" : "live";
// tab audio needs getDisplayMedia with audio: desktop Chrome and Edge (not Safari, not phones)
const canShareTab = !!navigator.mediaDevices?.getDisplayMedia && !/iPhone|iPad|Android|Mobile/.test(navigator.userAgent) &&
    !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)) && !/^((?!chrome|android).)*safari/i.test(navigator.userAgent);
// The examples: the hearing clips are U.S. government works (Senate Banking Committee video) and come with voice
// prints of the people in them, so their speakers are named from the first sentence.
const MEDIA = [
    { id: "reading", label: "Reading, 25 s", url: "assets/bench.wav" },
    { id: "kennedy", label: "Senate hearing: Kennedy, 7.7 min", url: "assets/hearing/kennedy.m4a", meta: "assets/hearing/kennedy.json" },
    { id: "britt", label: "Senate hearing: Britt, 6.8 min", url: "assets/hearing/britt.m4a", meta: "assets/hearing/britt.json" },
];
let mediaCount = 0;
const mediaPicker = new Picker($("mediaBtn"), {
    label: "Media to transcribe",
    onPick: (id) => { if (!MEDIA.find((m) => m.id === id)?.kind)
        localStorage.setItem("media", id); },
    onAction: () => $("file").click(), // inside the click, so the browser allows the file dialog
});
function mediaOptions(select) {
    const kinds = [["Examples", "example"], ["Opened here", "file"], ["Recorded here", "recording"]];
    const groups = kinds.map(([label, kind]) => ({ label, items: MEDIA.filter((m) => (m.kind || "example") === kind) }));
    mediaPicker.set([...groups, { items: [{ id: "open", label: "Open a file…", action: true }] }], select);
}
mediaOptions(localStorage.getItem("media"));
async function loadMedia(m) {
    if (!m.loaded) {
        const blob = m.blob || (await fetch(m.url).then((r) => r.blob())); // an item without a blob has a url
        const [a, meta] = await Promise.all([decode(blob), m.meta ? fetch(m.meta).then((r) => r.json()) : null]);
        m.loaded = { blob, audio: a, meta };
    }
    return m.loaded;
}
const minutes = (s) => (s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);
function addMedia(item) {
    MEDIA.push(item);
    const recs = MEDIA.filter((m) => m.kind === "recording"); // keep the last three recordings
    if (recs.length > 3)
        MEDIA.splice(MEDIA.indexOf(recs[0]), 1);
    mediaOptions(item.id);
}
// Which microphone. Browsers hide their names until the page may use one, so until then they're numbered.
let mics = [];
const micPicker = new Picker($("micBtn"), {
    label: "Microphone",
    onPick: (id) => {
        localStorage.setItem("mic", id);
        localStorage.setItem("micLabel", mics.find((m) => m.deviceId === id)?.label || "");
    },
    onAction: async () => {
        try {
            (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
        }
        catch { /* declined */ }
        listMics();
    },
});
async function listMics() {
    let all = [];
    try {
        all = (await navigator.mediaDevices?.enumerateDevices?.()) || [];
    }
    catch { /* not allowed */ }
    mics = all.filter((d) => d.kind === "audioinput" && d.deviceId !== "communications");
    const named = mics.some((m) => m.label);
    const items = mics.map((m, i) => ({ id: m.deviceId || "default",
        label: m.deviceId === "default" || !m.deviceId ? `Default${m.label ? `: ${m.label.replace(/^Default - /, "")}` : " microphone"}` : m.label || `Microphone ${i + 1}` }));
    // the saved choice: by id, or by name if the browser has since given the device a new id
    const saved = localStorage.getItem("mic"), savedLabel = localStorage.getItem("micLabel");
    const pick = mics.find((m) => m.deviceId === saved) || (savedLabel ? mics.find((m) => m.label === savedLabel) : undefined);
    micPicker.set([{ items }, ...(named ? [] : [{ items: [{ id: "names", label: "Show their names…", note: "asks to use the microphone", action: true }] }])], pick?.deviceId || items[0]?.id);
    // before the microphone is allowed, browsers list one nameless input however many there are
    $("micOpts").hidden = source !== "mic" || !mics.length || (named && mics.length < 2);
}
const micId = () => (micPicker.value && micPicker.value !== "default" ? micPicker.value : null);
navigator.mediaDevices?.addEventListener?.("devicechange", listMics);
const SOURCE_NOTES = {
    mic: "Transcribes what this device's microphone hears, as you speak.",
    tab: canShareTab
        ? "Choose a tab that's playing something, such as a video, and turn on sharing its audio. Some systems can share a whole screen's sound; a single window's can't be shared."
        : "Sharing a tab's sound needs Chrome or Edge on a computer.",
    live: "Plays it and transcribes as it plays, the same way as live audio.",
    ahead: "Transcribes it as fast as this device can. Play it back afterwards.",
};
function setSource(v) {
    source = v;
    localStorage.setItem("source", v);
    for (const r of document.querySelectorAll("input[name=source]"))
        r.checked = r.value === v;
    for (const r of document.querySelectorAll("input[name=pace]"))
        r.checked = r.value === pace;
    $("mediaOpts").hidden = v !== "media";
    if (v === "mic")
        listMics();
    else
        $("micOpts").hidden = true;
    $("sourceNote").textContent = SOURCE_NOTES[v === "media" ? pace : v];
    updateButtons();
}
// the radios' values are the sources and paces
for (const r of document.querySelectorAll("input[name=source]"))
    r.onchange = () => setSource(r.value);
for (const r of document.querySelectorAll("input[name=pace]"))
    r.onchange = () => { pace = r.value; localStorage.setItem("pace", pace); setSource("media"); };
$("start").onclick = () => {
    if (live)
        return toggleLive();
    if (source === "mic")
        return toggleLive(); // starts the microphone synchronously inside the click (iOS)
    if (source === "tab")
        return toggleLive(null, { tab: true });
    wantFrom = 0; // a new run starts at the beginning
    startMedia();
};
async function startMedia() {
    const m = MEDIA.find((x) => x.id === mediaPicker.value);
    if (!m || busy)
        return;
    busy = true;
    updateButtons();
    $("status").textContent = `Loading ${m.label}…`;
    let got;
    try {
        got = await loadMedia(m);
    }
    catch (e) {
        busy = false;
        updateButtons();
        return fail(`That could not be read as audio (${asError(e).message}). Try a WAV, MP3, M4A or video file.`);
    }
    busy = false;
    audioName = (m.name || m.label).replace(/\.[^.]+$/, "") || "audio";
    if (pace === "live")
        return toggleLive(got.audio, { meta: got.meta });
    audio = got.audio;
    if (player.src)
        URL.revokeObjectURL(player.src);
    player.src = URL.createObjectURL(got.blob);
    loudness.fromAudio(audio, SAMPLE_RATE);
    overview.start();
    demoMeta = got.meta;
    tview.clear();
    showTape(true);
    return run();
}
function fail(message, where = $("status")) {
    where.innerHTML = "";
    const err = document.createElement("span");
    err.className = "err";
    err.textContent = message;
    where.append(err);
}
async function decode(blob) {
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    try {
        const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
        const out = new Float32Array(buf.length);
        for (let c = 0; c < buf.numberOfChannels; c++) {
            const ch = buf.getChannelData(c);
            for (let i = 0; i < out.length; i++)
                out[i] += ch[i] / buf.numberOfChannels;
        }
        return out;
    }
    finally {
        ctx.close();
    }
}
/** A file opened or dropped here joins the media list and starts at the chosen pace. */
function openFile(f) {
    if (live || busy)
        return;
    addMedia({ id: `file${++mediaCount}`, kind: "file", label: f.name, name: f.name, blob: f });
    setSource("media");
    wantFrom = 0;
    if (asr)
        startMedia();
}
$("file").onchange = (e) => {
    const inp = e.target; // the file input
    if (inp.files[0])
        openFile(inp.files[0]);
    inp.value = "";
};
let dragDepth = 0;
addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files") && !live) {
    dragDepth++;
    $("drop").hidden = false;
} });
addEventListener("dragleave", () => { if (--dragDepth <= 0) {
    dragDepth = 0;
    $("drop").hidden = true;
} });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    $("drop").hidden = true;
    const f = e.dataTransfer.files[0]; // a drop event carries its data
    if (f)
        openFile(f);
});
$("lang").onchange = $("mode").onchange = () => { optsSummary(); if (audio && asr && !busy && !live)
    run(); };
// ---- options and measurements -----------------------------------------------------------------------------
function optsSummary() {
    const l = $("lang").value ? names.of($("lang").value) : "any language";
    $("optsSum").textContent = `${l}${$("mode").value === "clean" ? ", clean" : ""}${$("spk").checked ? ", speakers" : ""}`;
}
const opts = () => $("opts");
addEventListener("pointerdown", (e) => { if (opts().open && !opts().contains(e.target))
    opts().open = false; }); // a pointer event's target is a node
addEventListener("keydown", (e) => { if (e.key === "Escape" && opts().open) {
    opts().open = false;
    opts().querySelector("summary").focus();
} });
// edulab port: the measurements are a view of their own, switched in the top bar (#measurements in the address)
// and so are Speak (#speak, js/speak.js) and Clone (#clone, js/clone.js)
const viewOfHash = () => ({ "#measurements": "measurements", "#speak": "speak", "#clone": "clone" })[location.hash] ?? "transcribe";
function setAppView(v) {
    document.body.dataset.view = v;
    for (const b of document.querySelectorAll(".edu-nav-track [data-view]"))
        b.setAttribute("aria-selected", String(b.dataset.view === v));
    if (viewOfHash() !== v)
        history.replaceState(null, "", `${location.pathname}${location.search}${v === "transcribe" ? "" : `#${v}`}`);
}
for (const b of document.querySelectorAll(".edu-nav-track [data-view]"))
    b.onclick = () => setAppView(b.dataset.view); // the buttons' data-view values are the views
addEventListener("hashchange", () => setAppView(viewOfHash()));
setAppView(viewOfHash());
// ---- full screen: the transcript alone, in the browser's full screen where there is one --------------------
const transcriptBox = () => $("full").closest(".transcript"); // the button is inside the transcript box
function setFull(on) {
    transcriptBox().classList.toggle("full", on);
    $("full").setAttribute("aria-pressed", String(on));
    $("full").title = $("full").ariaLabel = on ? "Leave full screen" : "Full screen";
}
$("full").onclick = async () => {
    const t = transcriptBox(), on = !t.classList.contains("full");
    if (on) {
        setFull(true);
        await t.requestFullscreen?.().catch(() => { });
    }
    else {
        setFull(false);
        if (document.fullscreenElement)
            document.exitFullscreen();
    }
};
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement)
    setFull(false); });
if (params.get("full") === "1")
    setFull(true); // the window, not the screen: that needs a click
// ---- links: Copy link writes the page's state as a URL that recreates it --------------------------------------
/** The example being shown, if the media is one (a file or a recording can't go in a link). */
const exampleShown = () => (source === "media" ? MEDIA.find((m) => m.id === mediaPicker.value && !m.kind) : undefined);
function stateLink() {
    const p = new URLSearchParams();
    for (const k of ["model", "device", "decoder", "encoder", "models"]) {
        const v = params.get(k);
        if (v)
            p.set(k, v);
    } // the engine
    p.set("source", source);
    const ex = exampleShown();
    if (source === "media") {
        if (ex)
            p.set("media", ex.id);
        p.set("pace", pace);
    }
    p.set("view", preset);
    if (preset === "script")
        p.set("wave", $("wave").checked ? "1" : "0");
    else
        p.set("line", $("tlFit").checked ? "1" : "0");
    p.set("speakers", $("spk").checked ? "1" : "0");
    if ($("lang").value)
        p.set("lang", $("lang").value);
    if ($("mode").value === "clean")
        p.set("style", "clean");
    if (rate !== 1)
        p.set("speed", String(rate));
    if (ex && pace === "ahead" && audio) {
        p.set("run", "1");
        if (player.currentTime > 0)
            p.set("t", player.currentTime.toFixed(1));
    }
    if (transcriptBox().classList.contains("full"))
        p.set("full", "1");
    return `${location.origin}${location.pathname}?${p}`;
}
$("link").onclick = async () => {
    const url = stateLink(), file = source === "media" && !exampleShown();
    history.replaceState(null, "", url); // the address bar shows it too
    const copied = await navigator.clipboard.writeText(url).then(() => true, () => false);
    $("link").textContent = copied ? (file ? "Copied, without your file" : "Link copied") : "Link is in the address bar";
    setTimeout(() => ($("link").textContent = "Copy link"), 2000);
};
/** Once the model is ready: a link with run=1 transcribes its example (run ahead) and plays from t. */
async function fromLink() {
    if (params.get("run") !== "1" || !exampleShown() || pace !== "ahead" || busy || live)
        return;
    const t = Number(params.get("t")) || 0;
    wantFrom = t; // transcribed from here first, earlier audio after
    if (t > 0)
        player.addEventListener("loadedmetadata", () => seek(t), { once: true });
    await startMedia();
}
addEventListener("keydown", (e) => { if (e.key === "Escape" && transcriptBox().classList.contains("full") && !document.fullscreenElement)
    setFull(false); });
// ---- the transcript box: follows the newest words while they arrive, unless you scroll up -----------------
let pinned = true;
const tbody = $("tbody");
// while media plays, the words being played keep the view (follow); the newest words wait until it pauses
const playing = () => !live && !player.paused;
const keepLatest = () => { if (pinned && (live || busy) && !playing())
    tbody.scrollTop = tbody.scrollHeight; };
let readAt = null, setTop = -1; // what render() holds in place: [time, offset]
tbody.addEventListener("scroll", () => {
    if (Math.abs(tbody.scrollTop - Math.max(0, Math.min(setTop, tbody.scrollHeight - tbody.clientHeight))) > 1)
        readAt = null; // moved by you (or follow), not by render()
    pinned = tbody.scrollHeight - tbody.scrollTop - tbody.clientHeight < 48;
    $("latest").hidden = pinned || !(live || busy) || playing();
    syncOverview();
});
$("latest").onclick = () => { pinned = true; $("latest").hidden = true; tbody.scrollTop = tbody.scrollHeight; };
const grow = new ResizeObserver(keepLatest);
grow.observe($("tview"));
async function run() {
    // only called with a clip and a loaded model
    const clip = audio, model = asr;
    busy = true;
    segments = [];
    updateButtons();
    const dur = clip.length / SAMPLE_RATE;
    const start = performance.now();
    credit(demoMeta);
    doneRanges = [];
    // speakers are labelled as each chunk is transcribed (their voice prints take turns with the transcription on
    // the GPU), so labels arrive with the words instead of after the whole clip
    const spk = speakers;
    if (spk) {
        spk.reset();
        if (demoMeta?.voices)
            spk.seed(demoMeta.voices);
    }
    try {
        const result = await model.transcribe(clip, {
            language: $("lang").value || null,
            mode: $("mode").value,
            onToken: (done, partial) => render(done, partial),
            // the next chunk is the one being played (or where playback was put), then on from there; earlier audio is
            // filled in after
            priority: () => (player.src && !player.paused ? player.currentTime : wantFrom),
            onSegment: (seg, done) => {
                doneRanges?.push([seg.start, seg.end]);
                render(done);
                const covered = doneRanges ? doneRanges.reduce((a, [x, y]) => a + y - x, 0) : dur;
                $("status").textContent = `Transcribing… ${Math.min(100, (100 * covered) / dur).toFixed(0)}%`;
                if (done.length === 1 && wantFrom > 0)
                    scrollToTime(wantFrom, true);
                if (spk && speakers === spk)
                    return labelSpeakers(done, audioOfClip(clip));
            },
        });
        segments = result;
        render(segments);
        if (speakers) { // the last chunks' labels (or all of them, if speakers were turned on part way)
            if (speakers !== spk) {
                speakers.reset();
                if (demoMeta?.voices)
                    speakers.seed(demoMeta.voices);
                for (const s of segments)
                    s.speakersDone = false;
            }
            $("status").textContent = "Telling the voices apart…";
            await labelSpeakers(segments, audioOfClip(clip));
        }
        doneRanges = null;
        syncOverview();
        const secs = (performance.now() - start) / 1000;
        const sum = (k) => result.reduce((a, s) => a + (s.timing[k] || 0), 0);
        lastRun = { audioS: dur, totalS: secs, features: sum("features"), encoder: sum("encoder"), decoder: sum("decoder"), align: sum("align"), tokens: sum("tokens") };
        $("status").textContent = `Done. ${dur.toFixed(1)} s of audio`;
        readout();
    }
    catch (e) {
        console.error(e);
        $("status").innerHTML = "";
        const err = document.createElement("span");
        err.className = "err";
        err.textContent = `Transcription failed: ${asError(e).message}`;
        $("status").append(err);
    }
    busy = false;
    updateButtons();
}
// ---- transcript -------------------------------------------------------------------------------------------
const ts = (s, sep = ".") => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const msec = Math.round((sec % 1) * 1000);
    return `${h ? String(h).padStart(2, "0") + ":" : ""}${String(m).padStart(2, "0")}:${String(Math.floor(sec)).padStart(2, "0")}${sep}${String(msec).padStart(3, "0")}`;
};
function render(done, partial) {
    shown = { done, partial };
    setEmpty(!done.length && !partial);
    // text arriving above what you're reading (backfill, speaker turns) mustn't push it away: the first word in
    // sight stays where it was, until you scroll
    if (pinned || playing())
        readAt = null;
    else if (!readAt) {
        const t = tview.firstWord(tbody.scrollTop, tbody.scrollTop + tbody.clientHeight);
        if (t != null)
            readAt = [t, tview.heightAt(t) - tbody.scrollTop];
    }
    tview.update(done, partial ? [partial] : [], readAt && !tview.pageH ? readAt[0] : undefined);
    if (readAt) {
        const [t, off] = readAt;
        tbody.scrollTop = setTop = tview.pageH ? tview.scrollTarget(t, tbody.clientHeight) : tview.heightAt(t) - off;
    }
}
function renderLive(finals, tentative, session, pending) {
    shown = { live: true, finals, tentative, session, pending };
    const p = pending?.length ? pending : tentative ? [{ text: tentative, ...pendingSpan(session, finals) }] : [];
    setEmpty(!finals.length && !p.length);
    tview.update(finals, p);
}
function setEmpty(on, message) {
    if (message)
        $("empty").textContent = message;
    $("empty").hidden = !on;
    $("tview").hidden = on;
}
function highlight() { tview.setPlayhead(player.src ? player.currentTime : null); }
/** The audio the tentative text covers: from the first utterance not yet committed up to now. */
function pendingSpan(s, finals) {
    const starts = [...s.queue.map((q) => q.start), ...(s.seg ? [s.seg.start] : [])].map((x) => x / SAMPLE_RATE);
    const end = s.total / SAMPLE_RATE;
    return { start: starts.length ? Math.min(...starts) : finals.at(-1)?.end ?? 0, end };
}
// ---- live -------------------------------------------------------------------------------------------------
let demoMeta = null; // the playing demo clip's title, source and voices
/** The source line under the transcript for a demo clip that needs one. */
function credit(meta) {
    $("stats").textContent = "";
    if (!meta?.source)
        return;
    const p = document.createElement("p"), a = document.createElement("a");
    p.className = "credit";
    a.href = meta.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "hearing page";
    p.append(`Source: ${meta.source} `, a, ".");
    $("stats").append(p);
}
async function toggleLive(demoClip, { tab = false, meta = null } = {}) {
    if (live) {
        const session = live;
        $("start").disabled = true;
        $("status").textContent = "Finishing the last sentence…";
        const { finals, audio: rec } = await live.stop();
        live = null;
        segments = finals;
        audio = rec;
        if (!session.media)
            audioName = "recording";
        player.src = URL.createObjectURL(wavBlob(rec));
        loudness.fromAudio(rec, SAMPLE_RATE);
        overview.start();
        if (speakers)
            await labelSpeakers(segments, audioOfClip(rec));
        tview.live(false);
        tview.clear();
        render(segments);
        const wasMedia = session.media;
        if (!wasMedia) {
            const n = MEDIA.filter((m) => m.kind === "recording").length + 1;
            addMedia({ id: `rec${++mediaCount}`, kind: "recording", label: `${session.tab ? "Tab recording" : "Recording"} ${n}, ${minutes(rec.length / SAMPLE_RATE)}`,
                name: "recording", loaded: { blob: wavBlob(rec), audio: rec, meta: null } });
        }
        $("status").textContent = wasMedia
            ? `Done, ${minutes(rec.length / SAMPLE_RATE)}. Play it back, or choose Run ahead to transcribe it again in one pass.`
            : `Recorded ${minutes(rec.length / SAMPLE_RATE)}. Play it back; it's also under Media, to transcribe again in one pass.`;
        busy = false;
        updateButtons();
        return;
    }
    busy = true;
    segments = [];
    audio = null;
    player.removeAttribute("src");
    const session = new LiveSession(asr, {
        language: $("lang").value || null,
        mode: $("mode").value,
        onFrame: (t, rms) => loudness.frame(t, rms),
        onUpdate: ({ finals, tentative, pending, latencyMs, error }) => {
            speakers?.annotate(pending || []);
            renderLive(finals, tentative, session, pending);
            if (speakers && finals.some((f) => !f.speakersDone))
                labelSpeakers(finals, (a, b) => session.audioRange(a, b));
            else
                guessSpeakers(session, pending);
            if (live === session && latencyMs)
                lastLive = { latencyMs };
            if (error)
                $("status").innerHTML = `<span class="err">${asError(error).message}</span>`;
        },
    });
    live = session;
    live.media = !!demoClip;
    const ended = () => live === session && toggleLive();
    const starting = demoClip
        ? live.startFromAudio(demoClip, { onEnded: ended, rate })
        : live.start({ tab, onEnded: ended, deviceId: tab ? null : micId() }); // creates the AudioContext synchronously inside the click (iOS)
    live.tab = tab;
    demoMeta = meta;
    showTape(true);
    lastLive = null;
    $("stats").textContent = "";
    loudness.startLive();
    doneRanges = null;
    overview.start({ live: true });
    speakers?.reset();
    if (speakers && meta?.voices)
        speakers.seed(meta.voices);
    tview.clear();
    tview.live(true);
    shown = { done: [] };
    credit(meta);
    setEmpty(true, demoClip ? "Playing…" : tab ? "Listening to the tab…" : "Listening… start speaking.");
    pinned = true;
    updateButtons();
    const tick = setInterval(() => {
        if (live !== session)
            return clearInterval(tick);
        const d = session.debug();
        $("status").textContent = `${meta ? meta.title : demoClip ? "Playing" : tab ? "Listening to the tab" : "Listening"}, ${d.heard.toFixed(0)} s heard, ${d.finals} sentence${d.finals === 1 ? "" : "s"} committed` +
            `${d.inSpeech ? ", hearing speech" : ""}${d.queued ? `, ${d.queued} waiting for the model` : ""}` +
            `${session.media && d.partialGapS && d.partialGapS > 0.45 ? `, tentative text every ${d.partialGapS.toFixed(1)} s` : ""}.`;
    }, 250);
    try {
        await starting;
        if (!tab && !demoClip && !mics.some((m) => m.label))
            listMics(); // allowed now, so the names are there
    }
    catch (e) {
        live = null;
        busy = false;
        overview.clear();
        showTape(false);
        tview.live(false);
        fail(tab
            ? (asError(e).name === "NotAllowedError" ? "Sharing was cancelled." : `The sound could not be shared (${asError(e).message}).`)
            : `The microphone is unavailable (${asError(e).message}). Allow microphone access for this page, or choose Media to try an example.`);
        updateButtons();
    }
}
// ---- export -----------------------------------------------------------------------------------------------
const save = (name, text, type) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
};
/** The transcript as text; with speakers, one paragraph per turn, each starting with the speaker's name. */
function plain() {
    const sp = speakers;
    if (!sp || !segments.some((s) => s.words?.some((w) => w.speaker != null)))
        return segments.map((s) => s.text).join(" ");
    const turns = [];
    for (const s of segments)
        for (const w of labelled(s)) {
            if (!turns.length || turns.at(-1).id !== w.speaker)
                turns.push({ id: w.speaker, words: [] });
            turns.at(-1).words.push(w.label);
        }
    // (a word not yet labelled is named as before: nameOf(undefined))
    return turns.map((t) => `${sp.nameOf(t.id)}: ${t.words.join(" ")}`).join("\n\n");
}
$("copy").onclick = async () => {
    await navigator.clipboard.writeText(plain());
    $("copy").textContent = "Copied";
    setTimeout(() => ($("copy").textContent = "Copy text"), 1200);
};
/** Subtitle cues: words grouped up to ~6 s / 84 characters, breaking after sentence ends and long pauses. */
function cues() {
    const out = [];
    for (const s of segments) {
        const sw = s.words;
        if (!sw?.length) {
            out.push({ start: s.start, end: s.end, text: s.text });
            continue;
        }
        const noSpace = /[぀-ヿ㐀-鿿]/.test(s.text) && !/ /.test(s.text.trim());
        const join = (ws) => ws.map((w) => w.text).join(noSpace ? "" : " ");
        let cur = [];
        const flush = () => { if (cur.length)
            out.push({ start: cur[0].start, end: cur.at(-1).end, text: join(cur) }); cur = []; };
        const text = s.text.normalize("NFKC");
        let at = 0;
        const words = sw.map((w, i) => {
            const k = text.indexOf(w.text, at);
            const next = i + 1 < sw.length ? text.indexOf(sw[i + 1].text, k + w.text.length) : text.length;
            at = k + w.text.length;
            return { ...w, text: k < 0 ? w.text : text.slice(k, next < 0 ? at : next).trim() };
        });
        for (const w of words) {
            const prev = cur.at(-1);
            if (prev && (w.end - cur[0].start > 6 || join([...cur, w]).length > 84 || w.start - prev.end > 1))
                flush();
            cur.push(w);
            if (/[.!?。！？]["'”’)]*$/.test(w.text) && w.end - cur[0].start > 1.5)
                flush();
        }
        flush();
    }
    return out;
}
const srtTime = (t) => ts(t, ",").padStart(12, "00:");
$("srt").onclick = () => save(`${audioName}.srt`, cues().map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n"), "application/x-subrip");
$("json").onclick = () => {
    const sp = speakers;
    save(`${audioName}.json`, JSON.stringify({ text: plain(), segments: segments.map(({ start, end, text, words }) => ({ start, end, text, words })),
        ...(sp ? { speakers: Object.fromEntries(sp.clusters.flatMap((c, i) => (c.merged == null ? [[i, sp.nameOf(i)]] : []))) } : {}) }, null, 2), "application/json");
};
// ---- readout ----------------------------------------------------------------------------------------------
// edulab port: four named stages, one tone each (grape, blue, yellow, green), named beside the bar
const STAGES = [["features", "Sound features", "var(--grape-soft)"], ["encoder", "Encoder", "var(--blue-soft)"],
    ["decoder", "Decoder", "var(--yellow)"], ["align", "Word timings", "var(--green-soft)"]];
function dl(el, rows) {
    el.replaceChildren(...rows.flatMap(([k, v, key]) => {
        const dt = document.createElement("dt"), dd = document.createElement("dd");
        if (key) {
            const i = document.createElement("i");
            i.className = "key";
            i.style.background = key;
            dt.append(i);
        }
        dt.append(k);
        dd.textContent = v;
        return [dt, dd];
    }));
}
let gpuInfo = null;
navigator.gpu?.requestAdapter?.().then((a) => (gpuInfo = a && { name: [a.info?.vendor, a.info?.architecture].filter(Boolean).join(" ") || "unknown", f16: a.features.has("shader-f16") })).catch(() => { });
function readout() {
    const m = snapshot();
    if (live && lastLive) {
        $("speedBig").innerHTML = `${(lastLive.latencyMs / 1000).toFixed(2)} s<small>per update</small>`;
        const gap = live.debug().partialGapS;
        $("speedNote").textContent = `Live mode re-reads the sentence in progress every 0.3 s of new audio, or less often when that would take over 60% of the model's time${gap ? ` (now every ${gap.toFixed(2)} s)` : ""}. The model was busy ${Math.round(m.modelBusy * 100)}% of the last 10 s.`;
    }
    else if (lastRun) {
        const lr = lastRun;
        const x = lr.audioS / lr.totalS;
        $("speedBig").innerHTML = `${x >= 10 ? Math.round(x) : x.toFixed(1)}×<small>real time</small>`;
        $("speedNote").textContent = `${lr.audioS.toFixed(1)} s of audio in ${lr.totalS.toFixed(2)} s, ${lr.tokens} tokens at ${(lr.decoder / Math.max(1, lr.tokens)).toFixed(1)} ms each.`;
        const total = STAGES.reduce((a, [k]) => a + lr[k], 0) || 1;
        $("stageBar").hidden = false;
        $("stageBar").replaceChildren(...STAGES.map(([k, , c]) => { const i = document.createElement("i"); i.style.width = `${(100 * lr[k]) / total}%`; i.style.background = c; return i; }));
        dl($("stages"), STAGES.map(([k, label, c]) => [label, ms(lr[k]), c]));
    }
    const page = m.pageBytes != null ? mb(m.pageBytes) : m.jsHeapBytes != null ? `${mb(m.jsHeapBytes + (m.wasmBytes || 0))}` : null;
    // the peak and the quota are reported along with the bytes and the usage
    dl($("memory"), [
        ["Model on the GPU", m.gpuBytes != null ? `${mb(m.gpuBytes)} (peak ${mb(m.gpuPeakBytes)})` : "no WebGPU"],
        ["Page memory", page ?? (m.wasmBytes != null ? `WebAssembly ${mb(m.wasmBytes)}, JS not reported` : "not reported")],
        ["Stored models", m.storageUsed != null ? `${mb(m.storageUsed)} of ${mb(m.storageQuota)}` : "not reported"],
        ...(m.deviceMemoryGB ? [["Device memory", `${m.deviceMemoryGB} GB or more`]] : []),
    ]);
    dl($("proc"), [
        ["Main thread (5 s)", `${Math.round(m.mainThreadBusy * 100)}%`],
        ["Model busy (10 s)", `${Math.round(m.modelBusy * 100)}%`],
        ...(m.cpuPressure ? [["CPU pressure", m.cpuPressure]] : []),
        ...(m.cores ? [["CPU threads", String(m.cores)]] : []),
        ["GPU", gpuInfo ? `${gpuInfo.name}${gpuInfo.f16 ? ", 16-bit shaders" : ""}` : "no WebGPU"],
    ]);
}
setInterval(readout, 1000);
readout();
// ---- model switch (edulab port): Nano or Large, in the top bar ---------------------------------------------
/** What a model's first load downloads: the fp16 encoder, the hand-written decoder's weights and the aligner. */
const downloadSize = (man) => ["encoder-fp16.onnx", "encoder-fp16.onnx.data", "decoder.bin", "decoder.json", "align.onnx", "align.onnx.data"]
    .reduce((a, k) => a + (man.files[k]?.size || 0), 0);
const showModelPick = () => { for (const r of document.querySelectorAll("input[name=modelPick]"))
    r.checked = r.value === choice.model; };
/** Reload with that model; where it runs (device, decoder, encoder) stays as it is. */
function loadModel(id) {
    const p = new URLSearchParams();
    for (const k of ["device", "decoder", "encoder", "models"]) {
        const v = params.get(k);
        if (v)
            p.set(k, v);
    }
    if (id !== "q4")
        p.set("model", id);
    location.search = p.toString();
}
// the radios' values are model ids; a model not yet on this device says how big its download is first
for (const r of document.querySelectorAll("input[name=modelPick]"))
    r.onchange = async () => {
        const id = r.value;
        if (id === choice.model)
            return;
        const stored = await storedModels({ [id]: modelDir(id) }).catch(() => ({}));
        if (stored[id])
            return loadModel(id);
        const man = await fetch(`${modelDir(id)}manifest.json`, { cache: "no-store" }).then((res) => (res.ok ? res.json() : null)).catch(() => null);
        const dlg = $("modelDlg");
        if (dlg.open || document.querySelector("input[name=modelPick]:checked")?.value !== id)
            return; // picked again, or back, while the size was being fetched
        dlg.dataset.model = id;
        $("modelDlgTitle").textContent = `Download ${modelName(id)}?`;
        $("modelDlgText").textContent = `${man ? `${mb(downloadSize(man))} to download, once` : "A large download, once"}; afterwards it loads from this device. ${MODELS.find((m) => m.id === id)?.why || ""}`;
        dlg.showModal();
    };
$("modelDlg").addEventListener("close", () => {
    const dlg = $("modelDlg");
    if (dlg.returnValue === "download" && dlg.dataset.model)
        loadModel(dlg.dataset.model);
    else
        showModelPick(); // cancelled: the switch goes back to the model in use
});
showModelPick();
// ---- engine dialog ----------------------------------------------------------------------------------------
// edulab port: the dialog opens after its sizes have been fetched, so a second click while that is under way is
// ignored (each one used to add the model rows again), and the button shows that it is busy
let engineOpening = false;
$("engineBtn").onclick = async () => {
    if (engineOpening || $("engine").open)
        return;
    engineOpening = true;
    $("engineBtn").setAttribute("aria-busy", "true");
    try {
        await openEngine();
    }
    finally {
        engineOpening = false;
        $("engineBtn").removeAttribute("aria-busy");
    }
};
async function openEngine() {
    const dlg = $("engine"), fs = $("fsModel");
    const [stored, manifests] = await Promise.all([
        storedModels(Object.fromEntries(MODELS.map((m) => [m.id, modelDir(m.id)]))),
        Promise.all(MODELS.map((m) => fetch(`${modelDir(m.id)}manifest.json`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null))),
    ]);
    fs.querySelectorAll(".opt").forEach((o) => o.remove()); // after the wait: the rows are built from here on
    MODELS.forEach((m, i) => {
        const man = manifests[i];
        if (!man)
            return; // not published here
        const size = downloadSize(man);
        const opt = document.createElement("label");
        opt.className = "opt";
        opt.innerHTML = `<input type="radio" name="model" value="${m.id}"><b>${m.name}</b><span class="stored"></span><span class="why"></span>`;
        // (both spans are in the markup just set)
        opt.querySelector(".why").textContent = `${mb(size)} download. ${m.why}`;
        if (stored[m.id]) {
            const s = opt.querySelector(".stored");
            s.textContent = `${mb(stored[m.id])} stored `;
            if (m.id !== choice.model) {
                const rm = document.createElement("button");
                rm.type = "button";
                rm.className = "remove";
                rm.textContent = "Remove";
                rm.onclick = async (e) => { e.preventDefault(); await deleteStoredModel(modelDir(m.id)); s.textContent = "removed"; };
                s.append(rm);
            }
        }
        fs.append(opt);
    });
    const set = (name, v) => { const r = dlg.querySelector(`input[name=${name}][value="${v}"]`); if (r)
        r.checked = true; };
    set("model", choice.model);
    set("device", asr?.device === "wasm" || choice.device === "wasm" ? "wasm" : "webgpu");
    set("decoder", asr ? (asr.gpuDecoder ? "custom" : "webgpu") : choice.decoder || "custom");
    set("encoder", asr ? (asr.encoderFile === "encoder-fp16.onnx" ? "fp16" : "fp32") : choice.encoder || "fp16");
    const sync = () => {
        const gpu = dlg.querySelector("input[name=device]:checked")?.value !== "wasm";
        $("fsDecoder").disabled = !gpu;
        $("fsEncoder").disabled = !gpu || !gpuInfo?.f16;
    };
    dlg.querySelectorAll("input[name=device]").forEach((r) => (r.onchange = sync));
    sync();
    if (!navigator.gpu)
        dlg.querySelector("input[name=device][value=webgpu]").disabled = true; // the dialog has a WebGPU option
    dlg.showModal();
}
$("engine").addEventListener("close", () => {
    const dlg = $("engine");
    if (dlg.returnValue !== "apply")
        return;
    const v = (n) => dlg.querySelector(`input[name=${n}]:checked`)?.value;
    const p = new URLSearchParams();
    const model = v("model");
    if (model && model !== "q4")
        p.set("model", model);
    if (v("device") === "wasm")
        p.set("device", "wasm");
    else {
        if (v("decoder") === "webgpu")
            p.set("decoder", "webgpu");
        if (v("encoder") === "fp32")
            p.set("encoder", "fp32");
    }
    location.search = p.toString();
});
// ---- benchmark --------------------------------------------------------------------------------------------
let benchText = "";
$("benchRun").onclick = async () => {
    const model = asr; // the button is enabled once the model has loaded
    busy = true;
    updateButtons();
    $("benchCopy").hidden = true;
    $("benchTable").hidden = true;
    const status = (t) => ($("benchStatus").textContent = t);
    try {
        status("Decoding the benchmark clip…");
        const clip = await decode(await (await fetch("assets/bench.wav")).blob());
        const results = await runBenchmark(model, clip, { compareOrt: $("benchOrt").checked, onStatus: status });
        const info = await deviceInfo(model);
        $("benchTable").innerHTML = "<tr><th>Decoder</th><th>× real time</th><th>Total</th><th>ms per token</th></tr>" +
            results.map((r) => `<tr><td>${r.name.replace(/ decoder.*$/, "").replace("hand-written WebGPU", "Hand-written")}</td><td>${r.realtime.toFixed(1)}</td><td>${ms(r.total)}</td><td>${r.msPerToken.toFixed(1)}</td></tr>`).join("");
        $("benchTable").hidden = false;
        $("benchInfo").textContent = `${(clip.length / SAMPLE_RATE).toFixed(1)} s clip, ${results[0].tokens} tokens. ${info}`;
        benchText = formatResults(results, info, clip.length / SAMPLE_RATE);
        const r = results[0];
        lastRun = { audioS: clip.length / SAMPLE_RATE, totalS: r.total / 1000, features: r.features, encoder: r.encoder, decoder: r.decoder, align: r.align, tokens: r.tokens };
        $("benchCopy").hidden = false;
        status("Done.");
        readout();
    }
    catch (e) {
        console.error(e);
        status(`The benchmark failed: ${asError(e).message}`);
    }
    finally {
        busy = false;
        updateButtons();
    }
};
$("benchCopy").onclick = async () => {
    await navigator.clipboard.writeText(benchText);
    $("benchCopy").textContent = "Copied";
    setTimeout(() => ($("benchCopy").textContent = "Copy results"), 1500);
};
voicesReadout();
setSource(source);
optsSummary();
if ($("spk").checked)
    setSpeakers(true);
