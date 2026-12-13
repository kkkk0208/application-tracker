import { cleanCaptionText } from "./captions.js";

export const MAX_TINGWU_DOCX_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_XML_BYTES = 20 * 1024 * 1024;
const MAIN_DOCUMENT = "word/document.xml";
const clockPattern = "(?:[0-9]{1,3}:)?[0-9]{1,3}:[0-9]{2}";
const speakerPattern = "发言人\\s*[0-9]+";
const originalHeader = new RegExp(`^(${speakerPattern})\\s+(${clockPattern})(?:\\s+(.*))?$`);
const chapterHeader = new RegExp(`^(${clockPattern})\\s+(.+)$`);
const speakerHeader = new RegExp(`^(${speakerPattern})$`);
const qaHeader = new RegExp(`^(${speakerPattern}(?:\\s*[、，,]\\s*${speakerPattern})*)\\s*([问答])\\s*[:：]\\s*(.*)$`);
const guideHeader = /^(关键词|全文摘要|章节速览|发言总结|问答回顾)(?:\s*[:：]\s*(.*))?$/;

function clockMs(value) {
  const parts = value.split(":").map(Number);
  const seconds = parts.pop();
  const minutes = parts.pop();
  const hours = parts.pop();
  if (seconds > 59 || (hours !== undefined && minutes > 59)) return null;
  return ((hours ?? 0) * 3600 + minutes * 60 + seconds) * 1000;
}

function cleanedParagraphs(paragraphs) {
  return paragraphs.flatMap(paragraph => cleanCaptionText(paragraph).split("\n"))
    .map(line => line.trim()).filter(Boolean);
}

function documentDate(paragraphs) {
  for (const paragraph of paragraphs) {
    const match = /^(\d{4})(?:年(\d{1,2})月(\d{1,2})日|-(\d{2})-(\d{2}))(?:[ T\u3000]+(\d{1,2}):(\d{2}))?$/.exec(paragraph);
    if (!match) continue;
    const [, year, cnMonth, cnDay, isoMonth, isoDay, hour, minute] = match;
    const date = [year, (cnMonth ?? isoMonth).padStart(2, "0"), (cnDay ?? isoDay).padStart(2, "0")].join("-");
    const utc = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) continue;
    const time = hour && Number(hour) < 24 && Number(minute) < 60 ? hour.padStart(2, "0") + ":" + minute : null;
    return { date, time };
  }
  return { date: null, time: null };
}

export function parseTingwuOriginal(paragraphs) {
  const preamble = [], lines = [];
  let speaker, startMs, body;
  function finishSegment() {
    if (!body?.length) return;
    lines.push({ n: lines.length + 1, speaker, startMs, endMs: null, text: body.join("\n") });
  }
  for (const paragraph of cleanedParagraphs(paragraphs)) {
    const match = originalHeader.exec(paragraph);
    if (!match) {
      (body ?? preamble).push(paragraph);
      continue;
    }
    finishSegment();
    speaker = match[1];
    startMs = clockMs(match[2]);
    if (startMs === null) throw new Error("听悟原文包含无效的发言时间。");
    body = match[3] ? [match[3]] : [];
  }
  finishSegment();
  if (!lines.length) throw new Error("没有找到听悟原文段落，请选择包含发言人和时间的原文 DOCX。");
  return { lines, suggestions: { ...documentDate(preamble), durationMin: Math.round(lines.at(-1).startMs / 60000) } };
}

function blocks(paragraphs, heading) {
  const entries = [];
  for (const paragraph of paragraphs) {
    const parsed = heading.exec(paragraph);
    if (parsed) entries.push({ heading: parsed, body: [] });
    else entries.at(-1)?.body.push(paragraph);
  }
  return entries;
}

function speakers(labels) {
  return labels.split(/[、，,]/).map(label => label.trim());
}

export function parseTingwuGuide(paragraphs) {
  const preamble = [];
  const sections = new Map();
  let current = preamble;
  for (const paragraph of cleanedParagraphs(paragraphs)) {
    const heading = guideHeader.exec(paragraph);
    if (heading) {
      if (!sections.has(heading[1])) sections.set(heading[1], []);
      current = sections.get(heading[1]);
      if (heading[2]) current.push(heading[2]);
    } else current.push(paragraph);
  }
  if (!sections.size) throw new Error("没有找到听悟导读小节，请检查所选的导读 DOCX。");
  const content = section => sections.get(section) ?? [];
  const keywords = content("关键词").flatMap(line => line.split(/[、，,]/)).map(word => word.trim()).filter(Boolean);
  const chapters = blocks(content("章节速览"), chapterHeader).flatMap(({ heading, body }) => {
    const startMs = clockMs(heading[1]);
    return startMs === null ? [] : [{ startMs, title: heading[2], summary: body.join("\n") }];
  });
  const speakerSummaries = blocks(content("发言总结"), speakerHeader).map(({ heading, body }) => ({
    speaker: heading[1], summary: body.join("\n")
  }));
  const qaReview = [];
  let previousQuestion;
  for (const { heading, body } of blocks(content("问答回顾"), qaHeader)) {
    const [, labels, kind, firstLine] = heading;
    const message = [firstLine, ...body].filter(Boolean).join("\n");
    if (kind === "问") {
      previousQuestion = message ? { askSpeakers: speakers(labels), question: message, answerSpeakers: [], answer: "" } : undefined;
      if (previousQuestion) qaReview.push(previousQuestion);
    } else if (previousQuestion) {
      previousQuestion.answerSpeakers = speakers(labels);
      previousQuestion.answer = message;
      previousQuestion = undefined;
    }
  }
  return {
    guide: { keywords, fullSummary: content("全文摘要").join("\n"), chapters, speakerSummaries, qaReview },
    suggestions: { ...documentDate(preamble), durationMin: null }
  };
}

function invalidArchive() {
  return new Error("无法读取 DOCX 文件，请重新导出后再试。");
}

function findCentralDirectory(view) {
  const first = Math.max(0, view.byteLength - 22 - 65535);
  for (let offset = view.byteLength - 22; offset >= first; offset--) {
    if (view.getUint32(offset, true) !== 0x06054b50 || offset + 22 + view.getUint16(offset + 20, true) !== view.byteLength) continue;
    const entries = view.getUint16(offset + 10, true);
    const start = view.getUint32(offset + 16, true);
    const end = start + view.getUint32(offset + 12, true);
    if (view.getUint16(offset + 4, true) || view.getUint16(offset + 6, true) ||
      view.getUint16(offset + 8, true) !== entries || entries === 65535 || end !== offset) throw invalidArchive();
    return { start, end, entries };
  }
  throw invalidArchive();
}

function findDocumentEntry(buffer) {
  const view = new DataView(buffer);
  const { start, end, entries } = findCentralDirectory(view);
  const decoder = new TextDecoder();
  let documentEntry, offset = start;
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw invalidArchive();
    const nameLength = view.getUint16(offset + 28, true);
    const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (next > end) throw invalidArchive();
    if (nameLength === MAIN_DOCUMENT.length && decoder.decode(new Uint8Array(buffer, offset + 46, nameLength)) === MAIN_DOCUMENT) {
      if (documentEntry || view.getUint16(offset + 34, true)) throw invalidArchive();
      documentEntry = {
        flags: view.getUint16(offset + 8, true), method: view.getUint16(offset + 10, true),
        crc: view.getUint32(offset + 16, true), packedSize: view.getUint32(offset + 20, true),
        size: view.getUint32(offset + 24, true), local: view.getUint32(offset + 42, true)
      };
    }
    offset = next;
  }
  if (offset !== end) throw invalidArchive();
  if (!documentEntry) throw new Error("DOCX 中没有找到主文档正文。");
  const { local, flags, method, size, packedSize, crc } = documentEntry;
  if (size > MAX_DOCUMENT_XML_BYTES) throw new Error("DOCX 正文过大，请选择较小的转写文件。");
  if (flags & 0x2041 || ![0, 8].includes(method) || local + 30 > start || view.getUint32(local, true) !== 0x04034b50 ||
    view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method) throw invalidArchive();
  const nameLength = view.getUint16(local + 26, true);
  const dataStart = local + 30 + nameLength + view.getUint16(local + 28, true);
  if (nameLength !== MAIN_DOCUMENT.length || dataStart + packedSize > start ||
    decoder.decode(new Uint8Array(buffer, local + 30, nameLength)) !== MAIN_DOCUMENT) throw invalidArchive();
  return { compressed: method === 8, crc, size, data: new Uint8Array(buffer, dataStart, packedSize) };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  for (let i = 0; i < 8; i++) index = index & 1 ? (index >>> 1) ^ 0xedb88320 : index >>> 1;
  return index;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

async function inflateDocument(data, expectedSize) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const bytes = new Uint8Array(expectedSize);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > expectedSize) throw invalidArchive();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw invalidArchive();
  } finally {
    reader.releaseLock();
  }
  if (offset !== expectedSize) throw invalidArchive();
  return bytes;
}

export async function readDocumentXml(buffer) {
  if (!(buffer instanceof ArrayBuffer)) throw invalidArchive();
  if (buffer.byteLength > MAX_TINGWU_DOCX_BYTES) throw new Error("DOCX 文件超过 10 MB，请选择较小的转写文件。");
  const { compressed, crc, size, data } = findDocumentEntry(buffer);
  const bytes = compressed ? await inflateDocument(data, size) : data;
  if (bytes.byteLength !== size || crc32(bytes) !== crc) throw invalidArchive();
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error("DOCX 正文文本编码无法读取。");
  }
}

function readParagraphs(xml) {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error("DOCX 正文包含不支持的 XML 声明。");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const root = document.documentElement;
  const namespace = root?.namespaceURI;
  const wordNamespaces = ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"];
  const body = root?.localName === "document" && wordNamespaces.includes(namespace) && root.getElementsByTagNameNS(namespace, "body")[0];
  if (!body || document.getElementsByTagName("parsererror").length) throw new Error("无法识别 DOCX 的正文 XML。");
  return Array.from(body.getElementsByTagNameNS(namespace, "p"), paragraph => {
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT, node => (
      node.namespaceURI === namespace && ["p", "del", "moveFrom"].includes(node.localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    ));
    const tokens = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.namespaceURI !== namespace) continue;
      if (node.localName === "t") tokens.push(node.textContent);
      else if (node.localName === "tab") tokens.push("\t");
      else if (node.localName === "br" || node.localName === "cr") tokens.push("\n");
    }
    return tokens.join("");
  });
}

export async function parseTingwuDocx(originalBuffer, guideBuffer = null) {
  const original = parseTingwuOriginal(readParagraphs(await readDocumentXml(originalBuffer)));
  if (!guideBuffer) return { ...original, guide: null };
  const { guide, suggestions } = parseTingwuGuide(readParagraphs(await readDocumentXml(guideBuffer)));
  if (!original.suggestions.date) {
    original.suggestions.date = suggestions.date;
    original.suggestions.time = suggestions.time;
  } else if (original.suggestions.date === suggestions.date && original.suggestions.time === null) {
    original.suggestions.time = suggestions.time;
  }
  return { ...original, guide };
}
