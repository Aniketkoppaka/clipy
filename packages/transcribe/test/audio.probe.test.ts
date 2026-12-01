import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { countAudioTracks, probeMedia } from "../src/audio.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

function mockFfmpegStderr(chunks: string[], code = 1): void {
  const proc = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    stderr: new PassThrough(),
  });
  vi.mocked(spawn).mockReturnValueOnce(proc as unknown as ChildProcess);
  queueMicrotask(() => {
    for (const chunk of chunks) proc.stderr.write(chunk);
    proc.stderr.end();
    proc.emit("close", code, null);
  });
}

function longLyricsMetadata(lines = 3000): string {
  const body = Array.from({ length: lines }, (_, i) => `                    : Transcript line ${i}: listen to this recording.\n`).join("");
  return `    Metadata:\n      LYRICS          : line 0\n${body}`;
}

describe("probeHeader streaming over long metadata", () => {
  it("counts all audio tracks and keeps duration when >150 KiB of metadata follows the streams", async () => {
    const header = [
      "Input #0, matroska,webm, from 'file:/tmp/test.mka':\n",
      "  Duration: 00:00:02.50, start: 0.000000, bitrate: 1536 kb/s\n",
      "  Stream #0:0: Audio: pcm_s16le, 44100 Hz, mono, s16, 705 kb/s\n",
      "  Stream #0:1: Audio: pcm_s16le, 44100 Hz, mono, s16, 705 kb/s\n",
      longLyricsMetadata(3200),
      "At least one output file must be specified\n",
    ].join("");
    expect(header.length).toBeGreaterThan(150 * 1024);

    mockFfmpegStderr([header]);
    expect(await countAudioTracks("test.mka")).toBe(2);

    mockFfmpegStderr([header]);
    expect(await probeMedia("test.mka")).toEqual({ durationSec: 2.5, hasAudio: true });
  });

  it("counts audio tracks separated by >150 KiB of stream metadata", async () => {
    const header = [
      "Input #0, matroska,webm, from 'file:/tmp/test.mka':\n",
      "  Duration: 00:00:01.00, start: 0.000000, bitrate: 1536 kb/s\n",
      "  Stream #0:0: Audio: pcm_s16le, 44100 Hz, mono, s16, 705 kb/s\n",
      longLyricsMetadata(3200),
      "  Stream #0:1: Audio: pcm_s16le, 44100 Hz, mono, s16, 705 kb/s\n",
    ].join("");

    mockFfmpegStderr([header]);
    expect(await countAudioTracks("test.mka")).toBe(2);
  });

  it("handles CRLF endings and header lines split across chunks", async () => {
    const full = [
      "Input #0, mp4, from 'file:/tmp/win.mp4':",
      "  Duration: 00:01:05.25, start: 0.000000",
      "  Stream #0:0(und): Video: h264",
      "  Stream #0:1(eng): Audio: aac (LC), 48000 Hz, stereo",
    ].join("\r\n");
    // Split into small 7-byte chunks so CRLF and tokens cross boundaries.
    const chunks: string[] = [];
    for (let i = 0; i < full.length; i += 7) chunks.push(full.slice(i, i + 7));

    mockFfmpegStderr(chunks);
    expect(await probeMedia("win.mp4")).toEqual({ durationSec: 65.25, hasAudio: true });
  });

  it("does not match spoofed stream or duration lines inside a single >128 KiB metadata line or after U+2028", async () => {
    const hugeSingleLine = `      title           : ${"a".repeat(80 * 1024)}  Stream #0:9: Audio: aac\u2028  Duration: 00:42:00.00\n`;
    const header = [
      "Input #0, matroska,webm, from 'file:/tmp/silent.mkv':\n",
      "  Metadata:\n",
      hugeSingleLine,
      "  Duration: 00:00:03.00, start: 0.000000\n",
      "  Stream #0:0: Video: h264\n",
    ].join("");

    mockFfmpegStderr([header]);
    expect(await countAudioTracks("silent.mkv")).toBe(0);

    mockFfmpegStderr([header]);
    expect(await probeMedia("silent.mkv")).toEqual({ durationSec: 3, hasAudio: false });
  });

  it("does not mistake open-failure phrases in long metadata for an unreadable input", async () => {
    const header = [
      "Input #0, matroska,webm, from 'file:/tmp/silent.mkv':\n",
      "  Duration: 00:00:01.00, start: 0.000000\n",
      "  Stream #0:0: Video: h264\n",
      longLyricsMetadata(3200),
      "      comment         : Permission denied when opening foo\n",
    ].join("");

    mockFfmpegStderr([header]);
    expect(await countAudioTracks("silent.mkv")).toBe(0);
  });

  it("still throws when ffmpeg fails to open the input", async () => {
    mockFfmpegStderr(["file:/tmp/missing.mkv: No such file or directory\n"]);
    await expect(countAudioTracks("missing.mkv")).rejects.toThrow(/missing\.mkv/);
  });

  it("counts an MPEG-TS stream listed under multiple programs once", async () => {
    const header = [
      "Input #0, mpegts, from 'file:/tmp/shared.ts':\n",
      "  Duration: 00:00:01.00, start: 0.000000\n",
      "  Program 1\n",
      "    Stream #0:0[0x100](eng): Audio: mp2\n",
      "  Program 2\n",
      "    Stream #0:0[0x100](eng): Audio: mp2\n",
    ].join("");

    mockFfmpegStderr([header]);
    expect(await countAudioTracks("shared.ts")).toBe(1);
  });
});
