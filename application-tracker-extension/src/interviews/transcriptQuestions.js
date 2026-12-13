export function transcriptQuestionKey(text) {
  return text.normalize("NFKC").replace(/[\s?？。]+$/u, "").replace(/\s+/gu, " ").trim().toLocaleLowerCase();
}

export function countTranscriptCharacters(lines) {
  let count = 0;
  for (const line of lines) {
    if (typeof line?.text === "string") count += [...line.text].length;
  }
  return count;
}

export function getTranscriptCandidates(transcript) {
  const candidates = [];
  const seen = new Set();
  function append(id, text, lineRange, source) {
    const key = transcriptQuestionKey(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push({ id, text, lineRange, source });
  }
  for (const line of transcript.lines) {
    if (line.speaker === null || !Object.hasOwn(transcript.speakerMap, line.speaker) ||
      transcript.speakerMap[line.speaker] !== "interviewer") continue;
    for (const [index, match] of [...line.text.matchAll(/[^。！？!?\n]+[?？]/gu)].entries()) {
      append(`line:${line.n}:${index}`, match[0].trim(), [line.n, line.n], "text");
    }
  }
  for (const [index, entry] of (transcript.guide?.qaReview ?? []).entries()) {
    append(`guide:${index}`, entry.question.trim(), null, "guide");
  }
  return candidates;
}
