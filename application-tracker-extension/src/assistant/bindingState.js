import { finalizePreview } from "./preview.js";

const kindOf = (entity = "") => /^(education|experience)\./.exec(entity)?.[1] || "";
const normalized = (value) => String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

function blocksOf(plan) {
  const blocks = new Map();
  for (const item of plan) {
    const kind = kindOf(item.baseEntityId || item.entityId);
    if (!kind || !item.bindingKey) continue;
    if (!blocks.has(item.bindingKey)) blocks.set(item.bindingKey, { key: item.bindingKey, groupId: item.groupId, kind, items: [] });
    blocks.get(item.bindingKey).items.push(item);
  }
  return [...blocks.values()];
}

// Group numbers are scan positions, not durable identities. Compare the raw
// questions and controls as well as identity values already shown by the page.
function identityOf(block) {
  return JSON.stringify(block.items.map((item) => [
    item.documentId || "", item.fieldId, normalized(item.domLabel ?? item.label),
    normalized(item.domSection ?? item.section), normalized(item.group), item.kind, item.type,
    ["university", "company", "degree"].includes(item.baseIntent) ? normalized(item.value) : ""
  ]).sort((left, right) => String(left[1]).localeCompare(String(right[1]))));
}

export function freezeEditedBindings(plan = [], bindings = {}) {
  const next = { ...bindings };
  for (const block of blocksOf(plan)) {
    if (!block.items.some((item) => item.edited)) continue;
    const entities = [...new Set(block.items.map((item) => item.entityId))];
    // A malformed mixed block has no safe single experience to infer.
    next[block.key] = entities.length === 1 && kindOf(entities[0]) === block.kind ? entities[0] : `${block.kind}.unknown`;
  }
  return next;
}

export function changeBinding(plan = [], bindings = {}, key, entity) {
  const next = freezeEditedBindings(plan, bindings);
  const block = blocksOf(plan).find((item) => item.key === key);
  if (!block || kindOf(entity) !== block.kind) return { bindings: next, blocked: true };
  // Do not silently reattribute a hand-written answer to a different employer
  // or school. Choosing a different block may duplicate this experience, but
  // must not evict the block whose answers the user already edited.
  if (block.items.some((item) => item.edited) && next[key] !== entity) return { bindings: next, blocked: true };
  next[key] = entity;
  return { bindings: next, blocked: false };
}

export function mergeBindingPlan(previous = [], next = [], changedKey) {
  const byId = new Map(previous.map((item) => [item.fieldId, item]));
  return next.map((item) => {
    const old = byId.get(item.fieldId);
    if (item.value || !item.supported) return finalizePreview([item])[0];
    if (old?.edited) return old;
    const moved = item.bindingKey === changedKey || item.groupId === changedKey
      || old && old.entityId !== item.entityId && (old.bindingAuto || item.bindingAuto);
    return moved || !old ? finalizePreview([item])[0] : old;
  });
}

export function duplicateBindingKeys(plan = []) {
  const byEntity = new Map();
  for (const block of blocksOf(plan)) {
    const entities = new Set(block.items.map((item) => item.entityId));
    for (const entity of entities) {
      if (!kindOf(entity) || entity.endsWith(".unknown")) continue;
      if (!byEntity.has(entity)) byEntity.set(entity, []);
      byEntity.get(entity).push(block.key);
    }
  }
  return new Set([...byEntity.values()].filter((keys) => keys.length > 1).flat());
}

export function refreshBindings(previous = [], next = [], bindings = {}, previousReviewKeys = []) {
  const oldBlocks = blocksOf(previous), newBlocks = blocksOf(next);
  const choices = freezeEditedBindings(previous, bindings);
  const retained = {}, resetOld = new Set(), review = new Set(previousReviewKeys.filter((key) => newBlocks.some((block) => block.key === key)));
  const reject = (old, current) => {
    resetOld.add(old.key);
    for (const block of current) {
      retained[block.key] = `${block.kind}.unknown`;
      review.add(block.key);
    }
  };
  for (const [key, entity] of Object.entries(choices)) {
    // Expand old group-only session choices into the current kind-specific key.
    const oldMatches = oldBlocks.filter((block) => block.key === key || block.groupId === key && block.kind === kindOf(entity));
    if (!oldMatches.length) {
      // A legacy or incomplete session cannot prove which controls its stored
      // choice belonged to. Keep matching current blocks pending confirmation.
      for (const block of newBlocks.filter((item) => item.kind === kindOf(entity) && (item.key === key || item.groupId === key))) {
        retained[block.key] = `${block.kind}.unknown`;
        review.add(block.key);
      }
    }
    for (const old of oldMatches) {
      const current = newBlocks.find((block) => block.key === old.key);
      if (current && identityOf(old) === identityOf(current) && kindOf(entity) === current.kind) {
        if (!review.has(current.key)) retained[current.key] = entity;
        else retained[current.key] = `${current.kind}.unknown`;
        continue;
      }
      const oldIds = new Set(old.items.map((item) => item.fieldId));
      const overlaps = newBlocks.filter((block) => block.kind === old.kind && block.items.some((item) => oldIds.has(item.fieldId)));
      reject(old, overlaps.length ? overlaps : newBlocks.filter((block) => block.groupId === old.groupId && block.kind === old.kind));
    }
  }
  // A rejected identity also invalidates page-order inference for its list.
  // Otherwise an inserted block can inherit the discarded choice's old slot.
  // Stable explicit/edited choices remain usable; every other block of that
  // kind waits for confirmation, including new blocks on later refreshes.
  const reviewKinds = new Set(newBlocks.filter((block) => review.has(block.key)).map((block) => block.kind));
  for (const block of newBlocks) {
    if (!reviewKinds.has(block.kind) || Object.hasOwn(retained, block.key)) continue;
    retained[block.key] = `${block.kind}.unknown`;
    review.add(block.key);
  }
  return { bindings: retained, reviewKeys: [...review], previousPlan: previous.filter((item) => !resetOld.has(item.bindingKey)) };
}
