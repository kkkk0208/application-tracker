const invisibleCharacters = /[\u200B\u200C\u200D\u2060\uFEFF]/g;
const speakerPrefix = /^(面试官(?:\s*\d+)?|我|应聘者|候选人|(?:发言人|说话人)\s*\d+|speaker\s+\d+|interviewer|candidate|me)[ \t]*[:：][ \t]*(\S.*)$/iu;
const subtitleTiming = /^(\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3})[ \t]+-->[ \t]+(\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3})$/;
const sentences = new Intl.Segmenter("zh", { granularity: "sentence" });

export function cleanCaptionText(text) {
  return text.replace(invisibleCharacters, "").replace(/\r\n?/g, "\n");
}

function captionLine(text, startMs = null, endMs = null) {
  const [first, ...rest] = text.split("\n");
  const speaker = first.match(speakerPrefix);
  if (speaker && !rest.some(line => speakerPrefix.test(line.trimStart()))) {
    return { speaker: speaker[1], startMs, endMs, text: [speaker[2], ...rest].join("\n") };
  }
  return { speaker: null, startMs, endMs, text };
}

function textLines(text) {
  return text.split("\n").map(line => line.trim()).filter(Boolean).map(line => captionLine(line));
}

function subtitleMilliseconds(timestamp) {
  const [hours, minutes, seconds, millis] = timestamp.split(/[:,.]/).map(Number);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function subtitleLines(text) {
  return text.split(/\n[ \t]*\n(?:[ \t]*\n)*/).map((cue, index) => {
    const rows = cue.trim().split("\n");
    const header = /^\d+$/.test(rows[0].trim()) ? 1 : 0;
    const timing = rows[header]?.trim().match(subtitleTiming);
    if (!timing) throw new Error(`第 ${index + 1} 段 SRT 时间格式无效。`);
    const startMs = subtitleMilliseconds(timing[1]);
    const endMs = subtitleMilliseconds(timing[2]);
    if (!Number.isSafeInteger(endMs) || !Number.isSafeInteger(startMs) || endMs < startMs) {
      throw new Error(`第 ${index + 1} 段 SRT 的起止时间无效。`);
    }
    const content = rows.slice(header + 1).map(row => row.trim());
    if (!content.length || content.some(row => /^\d+:\d{2}:\d{2}.*-->/.test(row))) {
      throw new Error(`第 ${index + 1} 段 SRT 缺少正文或分段空行。`);
    }
    return captionLine(content.join("\n"), startMs, endMs);
  });
}

function tokenLines(text) {
  let raw;
  try { raw = JSON.parse(text); }
  catch { throw new Error("无法读取 JSON，请选择 CapsWriter 导出的文件。"); }
  const { tokens, timestamps } = raw ?? {};
  if (!Array.isArray(tokens) || !Array.isArray(timestamps) || tokens.length !== timestamps.length || !tokens.length) {
    throw new Error("CapsWriter JSON 需包含等长且非空的 tokens 与 timestamps。");
  }

  // CapsWriter exports each token's start in seconds and uses @@ for token joins.
  // https://github.com/HaujetZhao/CapsWriter-Offline/blob/84912d5218ee5e51e216c54dc15a1cb0f466eb76/core/client/transcribe/result_handler.py#L71-L105
  const fragments = [];
  let offset = 0, latest = 0;
  for (const [index, token] of tokens.entries()) {
    const seconds = timestamps[index];
    if (typeof seconds !== "number" || seconds < 0 || !Number.isSafeInteger(Math.round(seconds * 1000))) {
      throw new Error(`CapsWriter JSON 第 ${index + 1} 个时间戳无效。`);
    }
    const startMs = Math.round(seconds * 1000);
    if (typeof token !== "string") throw new Error(`CapsWriter JSON 第 ${index + 1} 个词元应为文本。`);
    const value = cleanCaptionText(token).replaceAll("@@", "");
    if (!value) continue;
    fragments.push({ value, offset, startMs });
    offset += value.length;
    if (value.trim()) latest = Math.max(latest, startMs);
  }

  const original = fragments.map(fragment => fragment.value).join("");
  const lines = [];
  let position = 0;
  // Keep the source sentence boundaries, including an unpunctuated block.
  // An end time cannot be inferred from the start time of another word.
  for (const { segment, index } of sentences.segment(original)) {
    const content = segment.trim();
    if (!content) continue;
    const start = index + segment.length - segment.trimStart().length;
    while (position + 1 < fragments.length && fragments[position + 1].offset <= start) position++;
    lines.push(captionLine(content, fragments[position].startMs));
  }
  return { lines, latest };
}

export function parseCaptionText(source, format, text) {
  const paste = source === "paste" && format === "paste";
  if (!paste && !(source === "capswriter" && ["srt", "txt", "json"].includes(format))) {
    throw new Error("请选择粘贴转写或 CapsWriter 的 TXT、SRT、JSON 文件。");
  }
  if (typeof text !== "string") throw new Error("转写内容应为文本。");
  const cleaned = cleanCaptionText(text).trim();
  if (!cleaned) throw new Error("转写中没有可导入的正文。");
  let lines, latest = 0;
  if (format === "json") {
    ({ lines, latest } = tokenLines(cleaned));
  } else if (format === "srt") {
    lines = subtitleLines(cleaned);
    latest = lines.reduce((max, row) => Math.max(max, row.endMs), 0);
  } else {
    lines = textLines(cleaned);
  }
  if (!lines.length) throw new Error("转写中没有可导入的正文。");
  return {
    lines: lines.map((row, index) => ({ n: index + 1, ...row })),
    guide: null,
    suggestions: latest > 0 ? { durationMin: Math.max(1, Math.round(latest / 60000)) } : {}
  };
}
