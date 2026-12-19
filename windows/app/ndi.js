"use strict";
// Вывод по NDI (только видео). Библиотеку NDI не везём с собой — берём установленную:
// NDI Runtime / NDI Tools (переменная NDI_RUNTIME_DIR_V6/V5) или копию, которую ставит vMix.
const fs = require("fs");
const path = require("path");
const koffi = require("koffi");

const FOURCC_BGRA = 0x41524742;   // 'B','G','R','A'
const FOURCC_RGBA = 0x41424752;   // 'R','G','B','A'
const FORMAT_PROGRESSIVE = 1;
const TIMECODE_SYNTHESIZE = 9223372036854775807n;

function candidates() {
  const list = [];
  for (const v of ["NDI_RUNTIME_DIR_V6", "NDI_RUNTIME_DIR_V5", "NDI_RUNTIME_DIR_V4"]) {
    if (process.env[v]) list.push(path.join(process.env[v], "Processing.NDI.Lib.x64.dll"));
  }
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  list.push(
    path.join(pf, "NDI", "NDI 6 Runtime", "v6", "Processing.NDI.Lib.x64.dll"),
    path.join(pf, "NDI", "NDI 6 Tools", "Runtime", "Processing.NDI.Lib.x64.dll"),
    path.join(pf, "NDI", "NDI 5 Runtime", "v5", "Processing.NDI.Lib.x64.dll"),
    path.join(pf86, "vMix", "ndi", "x64", "Processing.NDI.Lib.dll"),
    path.join(pf, "vMix", "ndi", "x64", "Processing.NDI.Lib.dll"),
  );
  return list;
}

let api = null;
let loadError = "";

function load() {
  if (api || loadError) return api;
  const file = candidates().find(f => { try { return fs.existsSync(f); } catch { return false; } });
  if (!file) { loadError = "NDI не найден — установите NDI Tools (ndi.video/tools) или vMix"; return null; }
  try {
    const lib = koffi.load(file);
    const SendCreate = koffi.struct("NDIlib_send_create_t", {
      p_ndi_name: "const char *", p_groups: "const char *", clock_video: "bool", clock_audio: "bool",
    });
    const VideoFrame = koffi.struct("NDIlib_video_frame_v2_t", {
      xres: "int", yres: "int", FourCC: "uint32_t", frame_rate_N: "int", frame_rate_D: "int",
      picture_aspect_ratio: "float", frame_format_type: "int", timecode: "int64_t",
      p_data: "void *", line_stride_in_bytes: "int", p_metadata: "const char *", timestamp: "int64_t",
    });
    api = {
      file,
      version: lib.func("const char *NDIlib_version()"),
      initialize: lib.func("bool NDIlib_initialize()"),
      create: lib.func("void *NDIlib_send_create(const NDIlib_send_create_t *p)"),
      destroy: lib.func("void NDIlib_send_destroy(void *inst)"),
      connections: lib.func("int NDIlib_send_get_no_connections(void *inst, uint32_t timeout_ms)"),
      sendVideo: lib.func("void NDIlib_send_send_video_v2(void *inst, const NDIlib_video_frame_v2_t *frame)"),
      SendCreate, VideoFrame,
    };
    if (!api.initialize()) { loadError = "NDI не запустился (процессор без SSE4.2?)"; api = null; }
  } catch (error) {
    loadError = "NDI не загрузился: " + error.message;
    api = null;
  }
  return api;
}

class NdiSender {
  constructor(name) {
    this.name = name;
    this.inst = null;
    this.receivers = 0;
    this.busy = false;
    this.lastCheck = 0;
    const a = load();
    if (!a) return;
    this.inst = a.create({ p_ndi_name: name, p_groups: null, clock_video: false, clock_audio: false });
    if (!this.inst) loadError = "NDI: не удалось создать источник " + name;
  }

  get ok() { return !!this.inst; }

  /** Есть ли кому отдавать кадры (без получателей NDI не нужен — не тратим процессор). */
  hasReceivers() {
    if (!this.inst) return false;
    const now = Date.now();
    if (now - this.lastCheck > 1000) {
      this.lastCheck = now;
      try { this.receivers = api.connections(this.inst, 0); } catch { this.receivers = 0; }
    }
    return this.receivers > 0;
  }

  /**
   * Отправка кадра. Сжатие NDI идёт в рабочем потоке koffi, а не в окне пульта.
   * pixels нельзя трогать, пока промис не завершится.
   */
  send(pixels, width, height, rgba = false, fps = 30) {
    if (!this.inst || this.busy) return Promise.resolve(false);
    this.busy = true;
    const frame = {
      xres: width, yres: height, FourCC: rgba ? FOURCC_RGBA : FOURCC_BGRA,
      frame_rate_N: Math.max(1, Math.round(fps * 1000)), frame_rate_D: 1000,
      picture_aspect_ratio: width / height, frame_format_type: FORMAT_PROGRESSIVE,
      timecode: TIMECODE_SYNTHESIZE, p_data: pixels, line_stride_in_bytes: width * 4,
      p_metadata: null, timestamp: 0n,
    };
    this.hold = pixels;   // держим буфер живым, пока NDI его читает
    return new Promise(resolve => {
      api.sendVideo.async(this.inst, frame, error => {
        this.busy = false;
        this.hold = null;
        if (error) console.warn("[Glazok Studio] NDI " + this.name + ":", error);
        resolve(!error);
      });
    });
  }

  close() {
    const inst = this.inst;
    this.inst = null;
    if (!inst) return;
    const destroy = () => { try { api.destroy(inst); } catch {} };
    if (!this.busy) { destroy(); return; }
    const wait = setInterval(() => { if (!this.busy) { clearInterval(wait); destroy(); } }, 20);   // кадр ещё сжимается
  }
}

module.exports = {
  NdiSender,
  ndiStatus: () => ({ available: !!load(), error: loadError, file: api ? api.file : "", version: api ? api.version() : "" }),
};
