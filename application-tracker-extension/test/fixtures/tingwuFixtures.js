import { deflateRawSync } from "node:zlib";

function crc32(input) {
  let crc = -1;
  for (const byte of input) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (~crc) >>> 0;
}

export function fixtureZip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const { name, text, compressed = true, advertisedSize } of entries) {
    const label = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = compressed ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const layout = Buffer.alloc(30), entry = Buffer.alloc(46);
    layout.writeUInt32LE(0x04034b50, 0);
    layout.writeUInt16LE(20, 4);
    layout.writeUInt16LE(compressed ? 8 : 0, 8);
    layout.writeUInt32LE(crc, 14);
    layout.writeUInt32LE(data.length, 18);
    layout.writeUInt32LE(advertisedSize ?? raw.length, 22);
    layout.writeUInt16LE(label.length, 26);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(compressed ? 8 : 0, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(advertisedSize ?? raw.length, 24);
    entry.writeUInt16LE(label.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(layout, label, data);
    central.push(entry, label);
    offset += layout.length + label.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const archive = Buffer.concat([...local, directory, end]);
  return archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength);
}

function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
export function tingwuFixtureDocx(paragraphs, { extraEntries = [], compressed = true } = {}) {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
    ...paragraphs.map(line => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`),
    "</w:body></w:document>"
  ].join("");
  return fixtureZip([{ name: "word/document.xml", text: xml, compressed }, ...extraEntries]);
}

export function tingwuOriginalDocx() {
  return tingwuFixtureDocx([
    "虚构面试原文", "2028年2月29日 14:05", "发言人1   00:15", "请介绍一个虚构的协作案例？", "",
    "发言人2   00:25", "我协调了示例团队两个工作组。", "发言人2   01:32", "最后把任务拆成两个模拟阶段。"
  ], { extraEntries: [{ name: "docProps/custom.xml", text: "<private>FIXTURE_METADATA_DO_NOT_READ</private>" }] });
}
export function tingwuGuideDocx() {
  return tingwuFixtureDocx([
    "虚构面试导读", "2028年2月29日 14:05", "关键词", "示例, 协作", "全文摘要", "讨论如何安排虚构的分组任务。",
    "章节速览", "00:15 协作案例", "提出场景与问题。", "发言总结", "发言人2", "举例说明分工。",
    "问答回顾", "发言人1 问：怎样衡量虚构任务的进度？", "发言人1、发言人2 答：按模拟节点设定。"
  ]);
}
