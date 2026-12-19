"use strict";
// Работает рядом со страницей монитора (изолированно от её скриптов).
// Видео эфира (#video) идёт в камеру «Glazok Program», видео телефонов с назначенной камерой
// (<video data-glazok-slot="N">) — в «Glazok Cam N».
const { contextBridge } = require("electron");
const { VCamWriter, FMT_BGRA, FMT_RGBA, MAX_W, MAX_H } = require("./vcam");
const { NdiSender, ndiStatus } = require("./ndi");
const { GradeGL, parseGrade } = require("./grade");

// Один WebGL на все выходы: коррекция картинки с пульта (data-glazok-grade на <video>)
let gradeGL = null, gradeBroken = false;
function gradeRenderer() {
  if (gradeGL || gradeBroken) return gradeGL;
  try { gradeGL = new GradeGL(); }
  catch (error) { gradeBroken = true; console.error("[Glazok Studio] коррекция для OBS/vMix/NDI недоступна:", error); }
  return gradeGL;
}

const SLOTS = 4;   // Cam 1..4; 0 — Program
const NDI = ndiStatus();
if (!NDI.available) console.warn("[Glazok Studio] " + NDI.error);
contextBridge.exposeInMainWorld("glazokStudio", {
  slots: SLOTS,
  version: require("./package.json").version,
  ndi: { available: NDI.available, error: NDI.error },
});

class Output {
  constructor(index) {
    this.index = index;
    this.name = index === 0 ? "Program" : "Cam " + index;
    this.selector = index === 0 ? "#video" : `video[data-glazok-slot="${index}"]`;
    this.pump = null;               // { id, track, reader, stopped }
    this.buffer = new Uint8Array(0);
    this.useCopyTo = true;
    this.canvas = null;
    this.ctx = null;
    this.frames = 0;
    this.lastFrames = 0;
    this.info = "";
    try { this.writer = new VCamWriter(index); }
    catch (error) { this.writer = null; console.error("[Glazok Studio] камера " + this.name + " недоступна:", error); }
    // NDI-источник «ИМЯ-ПК (Glazok Program)» / «(Glazok Cam N)»; кадры уходят, только когда кто-то подключён
    this.ndi = NDI.available ? new NdiSender("Glazok " + this.name) : null;
    if (this.ndi && !this.ndi.ok) this.ndi = null;
    this.ndiCanvas = null;
    this.ndiCtx = null;
  }

  /* NDI ждёт уже повёрнутый кадр. Без поворота — копия буфера BGRA, с поворотом — рисуем через canvas.
     Не ждём сжатия: пока NDI занят предыдущим кадром, этот пропускаем — виртуальная камера не тормозит. */
  sendNdi(frame, pixels, w, h, rotation, rgba) {
    if (!this.ndi || !this.ndi.hasReceivers() || this.ndi.busy) return;
    const fps = this.pump && this.pump.fps || 30;
    if (!rotation) {
      const len = w * h * 4;
      if (!this.ndiBuf || this.ndiBuf.byteLength < len) this.ndiBuf = new Uint8Array(len);
      this.ndiBuf.set(pixels.subarray(0, len));
      this.ndi.send(this.ndiBuf, w, h, rgba, fps);
      return;
    }
    const dw = frame.displayWidth, dh = frame.displayHeight;
    if (!this.ndiCanvas || this.ndiCanvas.width !== dw || this.ndiCanvas.height !== dh) {
      this.ndiCanvas = new OffscreenCanvas(dw, dh);
      this.ndiCtx = this.ndiCanvas.getContext("2d", { willReadFrequently: true });
    }
    this.ndiCtx.drawImage(frame, 0, 0, dw, dh);
    const data = this.ndiCtx.getImageData(0, 0, dw, dh).data;
    this.ndi.send(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), dw, dh, true, fps);
  }

  /* Коррекция для этого выхода: пульт пишет её в data-glazok-grade своего <video>. */
  grade() {
    const text = this.video ? this.video.dataset.glazokGrade || "" : "";
    if (text !== this.gradeText) { this.gradeText = text; this.gradeValue = parseGrade(text); }
    return this.gradeValue;
  }

  /* Кадр с коррекцией: на видеокарте, результат уже повёрнут (поворот делает canvas). */
  sendGraded(frame, g) {
    const gl = gradeRenderer();
    if (!gl) return false;
    const rotation = Number(frame.rotation) || 0;
    const w = frame.displayWidth, h = frame.displayHeight;
    if (!w || !h || w > MAX_W || h > MAX_H) return true;
    let source = frame;
    if (rotation) {
      if (!this.rotCanvas || this.rotCanvas.width !== w || this.rotCanvas.height !== h) {
        this.rotCanvas = new OffscreenCanvas(w, h);
        this.rotCtx = this.rotCanvas.getContext("2d");
      }
      this.rotCtx.drawImage(frame, 0, 0, w, h);
      source = this.rotCanvas;
    }
    if (this.buffer.byteLength < w * h * 4) this.buffer = new Uint8Array(w * h * 4);
    const out = this.buffer.subarray(0, w * h * 4);
    gl.render(source, w, h, g, out);
    if (this.writer) this.writer.write(out, w, h, FMT_RGBA, 0);
    this.sendNdi(frame, out, w, h, 0, true);
    this.info = w + "×" + h + " · коррекция";
    return true;
  }

  async send(frame) {
    const rect = frame.visibleRect || { width: frame.displayWidth, height: frame.displayHeight };
    const w = rect.width, h = rect.height;
    if (!w || !h || w > MAX_W || h > MAX_H) return;
    const g = this.grade();
    if (g && this.sendGraded(frame, g)) return;
    const rotation = Number(frame.rotation) || 0;
    if (this.useCopyTo) {
      try {
        if (this.buffer.byteLength < w * h * 4) this.buffer = new Uint8Array(w * h * 4);
        await frame.copyTo(this.buffer, { format: "BGRA" });
        if (this.writer) this.writer.write(this.buffer, w, h, FMT_BGRA, rotation);
        this.sendNdi(frame, this.buffer, w, h, rotation, false);
        this.info = rotation === 90 || rotation === 270 ? h + "×" + w : w + "×" + h;
        return;
      } catch (error) {
        console.warn("[Glazok Studio] copyTo BGRA недоступен, перехожу на canvas:", error);
        this.useCopyTo = false;
      }
    }
    // запасной путь: canvas (поворот применяет сам)
    const dw = frame.displayWidth, dh = frame.displayHeight;
    if (!this.canvas || this.canvas.width !== dw || this.canvas.height !== dh) {
      this.canvas = new OffscreenCanvas(dw, dh);
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    }
    this.ctx.drawImage(frame, 0, 0, dw, dh);
    const data = this.ctx.getImageData(0, 0, dw, dh).data;
    const px = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (this.writer) this.writer.write(px, dw, dh, FMT_RGBA, 0);
    if (this.ndi && this.ndi.hasReceivers() && !this.ndi.busy) this.ndi.send(px.slice(), dw, dh, true, this.pump && this.pump.fps || 30);
    this.info = dw + "×" + dh;
  }

  stop() {
    if (!this.pump) return;
    const p = this.pump;
    this.pump = null;
    p.stopped = true;
    try { p.reader.cancel(); } catch {}
    try { p.track.stop(); } catch {}
  }

  async start(sourceTrack) {
    const track = sourceTrack.clone();
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    let fps = 30;
    try { fps = Number(sourceTrack.getSettings().frameRate) || 30; } catch {}
    const p = { id: sourceTrack.id, track, reader, stopped: false, fps };
    this.pump = p;
    while (!p.stopped) {
      let result;
      try { result = await reader.read(); } catch { break; }
      if (result.done) break;
      const frame = result.value;
      try {
        if (!p.stopped) { await this.send(frame); this.frames++; }
      } catch (error) {
        console.error("[Glazok Studio] кадр " + this.name + " не передан:", error);
      } finally {
        frame.close();
      }
    }
    if (this.pump === p) this.pump = null;
  }

  watch() {
    if (!this.writer && !this.ndi) return;
    const video = document.querySelector(this.selector);
    this.video = video;
    const stream = video && video.srcObject;
    const track = stream && typeof stream.getVideoTracks === "function" ? stream.getVideoTracks()[0] : null;
    const liveId = track && track.readyState === "live" ? track.id : null;
    if (liveId && this.pump && this.pump.id === liveId) return;
    if (!liveId && !this.pump) return;
    this.stop();
    if (liveId) this.start(track);
  }

  fps() {
    const fps = (this.frames - this.lastFrames) / 2;
    this.lastFrames = this.frames;
    return this.pump ? fps : 0;
  }

  close() {
    this.stop();
    if (this.writer) this.writer.close();
    if (this.ndi) this.ndi.close();
  }
}

const outputs = Array.from({ length: SLOTS + 1 }, (_, i) => new Output(i));

// плашка в углу: что сейчас уходит в OBS/vMix
let badge = null;
function updateBadge() {
  if (!document.body) return;
  if (!badge) {
    badge = document.createElement("div");
    badge.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:99999;padding:6px 10px;border-radius:8px;" +
      "background:rgba(0,0,0,.72);color:#e8ecf4;font:12px/1.45 'Segoe UI',sans-serif;pointer-events:none;white-space:pre";
    document.body.appendChild(badge);
  }
  const lines = [];
  outputs.forEach(o => {
    const fps = o.fps();
    if (!o.writer && !o.ndi) { if (o.index === 0) lines.push("Камера Glazok Program недоступна"); return; }
    const ndi = o.ndi && o.ndi.receivers > 0 ? " · NDI: " + o.ndi.receivers : "";
    if (fps > 0) lines.push("● Glazok " + o.name + ": " + o.info + ", " + Math.round(fps) + " к/с" + ndi);
    else if (o.index === 0) lines.push("○ Glazok Program: нет эфира");
  });
  if (!NDI.available) lines.push("NDI выкл: " + NDI.error);
  badge.textContent = lines.join("\n");
  badge.style.color = lines.some(l => l.startsWith("●")) ? "#7ee2a0" : "#e8ecf4";
}

setInterval(() => outputs.forEach(o => o.watch()), 300);
setInterval(updateBadge, 2000);
window.addEventListener("beforeunload", () => outputs.forEach(o => o.close()));
