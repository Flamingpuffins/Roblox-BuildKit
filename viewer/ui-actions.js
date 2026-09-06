const EVENTS = new Set(["click", "input"]);
const PROPERTIES = new Set(["text", "visible", "value"]);
const ACTION_TYPES = new Set(["set", "increment", "toggle"]);
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_NODES = 512;
const MAX_DEPTH = 32;
const MAX_STATE_ENTRIES = 256;
const MAX_STATE_KEY_LENGTH = 128;
const MAX_STATE_STRING_LENGTH = 4_096;
const MAX_INTERACTIONS = 512;
const MAX_BINDINGS = 512;
const MAX_ACTIONS = 2_048;
const MAX_ACTIONS_PER_INTERACTION = 32;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function fail(message) {
  throw new Error(`ui-actions: ${message}`);
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function record(value, field) {
  if (!isPlainRecord(value)) fail(`${field} must be an object`);
  if (Object.getOwnPropertySymbols(value).length > 0) fail(`${field} must not contain symbol keys`);
  return value;
}

function exactKeys(value, allowed, field) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${field} has unknown field: ${key}`);
}

function string(value, field, max = Infinity) {
  if (typeof value !== "string" || value.length === 0) fail(`${field} must be a non-empty string`);
  if (value.length > max) fail(`${field} exceeds ${max} characters`);
  return value;
}

function nodeId(value, field) {
  const result = string(value, field, 128);
  if (!NODE_ID_PATTERN.test(result)) fail(`${field} must be a safe identifier`);
  return result;
}

function stateKey(value, field) {
  const result = string(value, field, MAX_STATE_KEY_LENGTH);
  if (UNSAFE_KEYS.has(result)) fail(`${field} contains a prototype key: ${result}`);
  if (/[\u0000-\u001f\u007f]/.test(result)) fail(`${field} contains control characters`);
  return result;
}

function scalar(value, field) {
  if (typeof value === "string") {
    if (value.length > MAX_STATE_STRING_LENGTH) fail(`${field} exceeds ${MAX_STATE_STRING_LENGTH} characters`);
    return value;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  fail(`${field} must be a string, number, or boolean`);
}

function cloneDocument(value) {
  try {
    return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
  } catch (error) {
    fail(`document could not be cloned: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function collectNodes(documentValue) {
  const nodes = new Map();
  let count = 0;
  const visit = (value, path, depth) => {
    const node = record(value, path);
    if (depth > MAX_DEPTH) fail(`${path} exceeds depth ${MAX_DEPTH}`);
    const id = nodeId(node.id, `${path}.id`);
    if (nodes.has(id)) fail(`${path}.id duplicates node id '${id}'`);
    count += 1;
    if (count > MAX_NODES) fail(`document exceeds ${MAX_NODES} GUI nodes`);
    nodes.set(id, node);
    if (own(node, "children")) {
      if (!Array.isArray(node.children)) fail(`${path}.children must be an array`);
      node.children.forEach((child, index) => visit(child, `${path}.children[${index}]`, depth + 1));
    }
  };
  visit(documentValue.root, "document.root", 0);
  return nodes;
}

function validateState(initialState) {
  const state = record(initialState, "document.initialState");
  const keys = Object.keys(state);
  if (keys.length > MAX_STATE_ENTRIES) fail(`document.initialState exceeds ${MAX_STATE_ENTRIES} entries`);
  for (const key of keys) {
    stateKey(key, "document.initialState key");
    scalar(state[key], `document.initialState.${key}`);
  }
  return state;
}

function assertPropertyTarget(node, targetId, property) {
  if (!PROPERTIES.has(property)) fail(`property must be text, visible, or value: ${property}`);
  if (property === "text" && node.type !== "label" && node.type !== "button") {
    fail(`text binding target must be a label or button: ${targetId}`);
  }
  if (property === "value" && node.type !== "bar" && node.type !== "input") {
    fail(`value binding target must be a bar or input: ${targetId}`);
  }
}

function bindingConstraints(bindings, nodes) {
  const constraints = new Map();
  for (const binding of bindings) {
    const set = constraints.get(binding.key) ?? new Set();
    if (binding.property === "visible") set.add("visible");
    const nodeType = binding.nodeType ?? nodes.get(binding.nodeId)?.type;
    if (binding.property === "value" && nodeType === "bar") set.add("barValue");
    constraints.set(binding.key, set);
  }
  return constraints;
}

function validateBindings(documentValue, nodes, initialState) {
  if (!Array.isArray(documentValue.bindings)) fail("document.bindings must be an array");
  if (documentValue.bindings.length > MAX_BINDINGS) fail(`document.bindings exceeds ${MAX_BINDINGS}`);
  const seen = new Set();
  const bindings = [];
  for (let index = 0; index < documentValue.bindings.length; index += 1) {
    const binding = record(documentValue.bindings[index], `document.bindings[${index}]`);
    exactKeys(binding, new Set(["nodeId", "property", "key"]), `document.bindings[${index}]`);
    const targetId = nodeId(binding.nodeId, `document.bindings[${index}].nodeId`);
    const target = nodes.get(targetId);
    if (!target) fail(`document.bindings[${index}] targets unknown node '${targetId}'`);
    assertPropertyTarget(target, targetId, binding.property);
    const property = binding.property;
    const key = stateKey(binding.key, `document.bindings[${index}].key`);
    if (!own(initialState, key)) fail(`document.bindings[${index}] targets unknown state key '${key}'`);
    if (property === "visible" && typeof initialState[key] !== "boolean") {
      fail(`visible binding ${key} must use a boolean state`);
    }
    if (property === "value" && target.type === "bar" && typeof initialState[key] !== "number") {
      fail(`bar value binding ${key} must use a number state`);
    }
    const uniqueness = `${targetId}\u0000${property}`;
    if (seen.has(uniqueness)) fail(`duplicate binding for ${targetId}.${property}`);
    seen.add(uniqueness);
    bindings.push({ nodeId: targetId, property, key, nodeType: target.type });
  }
  return bindings;
}

function validateInteractions(documentValue, nodes, initialState) {
  if (!Array.isArray(documentValue.interactions)) fail("document.interactions must be an array");
  if (documentValue.interactions.length > MAX_INTERACTIONS) fail(`document.interactions exceeds ${MAX_INTERACTIONS}`);
  const seen = new Set();
  let actionCount = 0;
  for (let index = 0; index < documentValue.interactions.length; index += 1) {
    const interaction = record(documentValue.interactions[index], `document.interactions[${index}]`);
    exactKeys(interaction, new Set(["nodeId", "event", "actions"]), `document.interactions[${index}]`);
    const sourceId = nodeId(interaction.nodeId, `document.interactions[${index}].nodeId`);
    const source = nodes.get(sourceId);
    if (!source) fail(`document.interactions[${index}] targets unknown node '${sourceId}'`);
    if (!EVENTS.has(interaction.event)) fail(`document.interactions[${index}].event must be click or input`);
    if (interaction.event === "click" && source.type !== "button" && !(source.type === "icon" && source.button === true)) {
      fail(`click interaction target must be a button or button icon: ${sourceId}`);
    }
    if (interaction.event === "input" && source.type !== "input") fail(`input interaction target must be an input: ${sourceId}`);
    const uniqueness = `${sourceId}\u0000${interaction.event}`;
    if (seen.has(uniqueness)) fail(`duplicate interaction for ${sourceId}.${interaction.event}`);
    seen.add(uniqueness);
    if (!Array.isArray(interaction.actions)) fail(`document.interactions[${index}].actions must be an array`);
    if (interaction.actions.length > MAX_ACTIONS_PER_INTERACTION) fail(`document.interactions[${index}] exceeds action limit`);
    actionCount += interaction.actions.length;
    if (actionCount > MAX_ACTIONS) fail(`document.interactions exceed ${MAX_ACTIONS} actions`);
    interaction.actions.forEach((actionValue, actionIndex) => {
      const action = record(actionValue, `document.interactions[${index}].actions[${actionIndex}]`);
      exactKeys(action, new Set(["type", "key", "value"]), `document.interactions[${index}].actions[${actionIndex}]`);
      if (!ACTION_TYPES.has(action.type)) fail(`document.interactions[${index}].actions[${actionIndex}].type is invalid`);
      const key = stateKey(action.key, `document.interactions[${index}].actions[${actionIndex}].key`);
      if (!own(initialState, key)) fail(`document.interactions[${index}] targets unknown state key '${key}'`);
      if (own(action, "value")) scalar(action.value, `document.interactions[${index}].actions[${actionIndex}].value`);
    });
  }
}

function validateDocumentShape(documentValue) {
  const document = record(documentValue, "document");
  const nodes = collectNodes(document);
  const initialState = validateState(document.initialState);
  const bindings = validateBindings(document, nodes, initialState);
  validateInteractions(document, nodes, initialState);
  return { document, nodes, initialState, bindings };
}

function validateSource(sourceId, event, nodes) {
  const cleanSourceId = nodeId(sourceId, "sourceId");
  if (!EVENTS.has(event)) fail("event must be click or input");
  const source = nodes.get(cleanSourceId);
  if (!source) fail(`sourceId targets unknown node '${cleanSourceId}'`);
  if (event === "click" && source.type !== "button" && !(source.type === "icon" && source.button === true)) {
    fail(`click source must be a button or button icon: ${cleanSourceId}`);
  }
  if (event === "input" && source.type !== "input") fail(`input source must be an input: ${cleanSourceId}`);
  return cleanSourceId;
}

function actionIndex(value) {
  if (!Number.isInteger(value) || value < 0) fail("actionIndex must be a non-negative integer");
  return value;
}

function allocateStateKey(initialState, property) {
  let candidate = property;
  let suffix = 0;
  while (own(initialState, candidate) || UNSAFE_KEYS.has(candidate)) {
    suffix += 1;
    candidate = `${property}_${suffix}`;
    if (candidate.length > MAX_STATE_KEY_LENGTH) fail(`could not allocate a state key for ${property}`);
  }
  return candidate;
}

function bindingSeed(node, property, targetId) {
  assertPropertyTarget(node, targetId, property);
  if (property === "text") return node.text === undefined ? "" : scalar(node.text, `node ${targetId}.text`);
  if (property === "visible") {
    if (node.visible !== undefined && typeof node.visible !== "boolean") fail(`node ${targetId}.visible must be boolean`);
    return node.visible !== false;
  }
  if (node.type === "bar") {
    if (node.value !== undefined && (typeof node.value !== "number" || !Number.isFinite(node.value))) {
      fail(`bar node ${targetId}.value must be numeric`);
    }
    return node.value === undefined ? 0 : node.value;
  }
  return node.value === undefined ? "" : scalar(node.value, `node ${targetId}.value`);
}

function makeAction({ key, type, value, hasValue, event, state, constraints }) {
  if (!ACTION_TYPES.has(type)) fail("action type must be set, increment, or toggle");
  if (type === "set" && !hasValue) fail("set action requires value");
  if (type === "toggle" && hasValue) fail("toggle action does not accept value");
  if (hasValue) scalar(value, "action value");
  if (value === "$input" && (type !== "set" || event !== "input" || typeof state[key] !== "string")) {
    fail("action value '$input' requires a string set action on an input event");
  }
  if (constraints.has("visible")) {
    if (type === "increment") fail("visible state cannot be incremented");
    if (type === "set" && value !== "$input" && typeof value !== "boolean") fail("visible set action requires a boolean value");
  }
  if (constraints.has("barValue")) {
    if (type === "toggle") fail("bar value state cannot be toggled");
    if ((type === "set" || type === "increment") && value !== "$input" && hasValue && typeof value !== "number") {
      fail("bar value action requires a numeric value");
    }
  }
  if (type === "increment") {
    if (typeof state[key] !== "number") fail("increment action requires numeric state");
    if (hasValue && typeof value !== "number") fail("increment action requires a numeric value");
  }
  if (type === "toggle" && typeof state[key] !== "boolean") fail("toggle action requires boolean state");
  return { type, key, ...(hasValue ? { value } : {}) };
}

function findBinding(bindings, targetId, property) {
  return bindings.find((binding) => binding.nodeId === targetId && binding.property === property);
}

export function listElementActionLinks(documentValue) {
  const { document, bindings } = validateDocumentShape(documentValue);
  const links = [];
  for (const interaction of document.interactions) {
    interaction.actions.forEach((action, actionIndex) => {
      for (const binding of bindings) {
        if (binding.key !== action.key) continue;
        links.push({
          sourceId: interaction.nodeId,
          event: interaction.event,
          actionIndex,
          key: action.key,
          targetId: binding.nodeId,
          property: binding.property,
          type: action.type,
          ...(own(action, "value") ? { value: action.value } : {}),
        });
      }
    });
  }
  return links;
}

export function upsertElementAction(documentValue, options) {
  const { nodes } = validateDocumentShape(documentValue);
  const input = record(options, "action options");
  exactKeys(input, new Set(["sourceId", "event", "targetId", "property", "type", "value", "actionIndex"]), "action options");
  const sourceId = validateSource(input.sourceId, input.event, nodes);
  const targetId = nodeId(input.targetId, "targetId");
  const target = nodes.get(targetId);
  if (!target) fail(`targetId targets unknown node '${targetId}'`);
  assertPropertyTarget(target, targetId, input.property);
  const providedIndex = own(input, "actionIndex");
  if (providedIndex) actionIndex(input.actionIndex);

  const next = cloneDocument(documentValue);
  const nextBinding = findBinding(next.bindings, targetId, input.property);
  let key;
  if (nextBinding) {
    key = stateKey(nextBinding.key, `binding ${targetId}.${input.property} key`);
    if (!own(next.initialState, key)) fail(`binding ${targetId}.${input.property} targets unknown state key '${key}'`);
  } else {
    key = allocateStateKey(next.initialState, input.property);
    const seed = bindingSeed(target, input.property, targetId);
    next.initialState[key] = seed;
    next.bindings.push({ nodeId: targetId, property: input.property, key });
  }
  const constraints = bindingConstraints(next.bindings, nodes);
  const action = makeAction({
    key,
    type: input.type,
    value: input.value,
    hasValue: own(input, "value"),
    event: input.event,
    state: next.initialState,
    constraints: constraints.get(key) ?? new Set(),
  });
  const interaction = next.interactions.find((candidate) => candidate.nodeId === sourceId && candidate.event === input.event);
  if (!interaction) {
    if (providedIndex) fail("actionIndex can only replace an existing action");
    next.interactions.push({ nodeId: sourceId, event: input.event, actions: [action] });
  } else if (!providedIndex) {
    if (interaction.actions.length >= MAX_ACTIONS_PER_INTERACTION) fail(`interaction ${sourceId}.${input.event} exceeds action limit`);
    interaction.actions.push(action);
  } else {
    const index = input.actionIndex;
    if (index >= interaction.actions.length) fail(`actionIndex ${index} is outside ${sourceId}.${input.event}`);
    interaction.actions[index] = action;
  }
  return next;
}

export function removeElementAction(documentValue, options) {
  const { nodes } = validateDocumentShape(documentValue);
  const input = record(options, "remove action options");
  exactKeys(input, new Set(["sourceId", "event", "actionIndex"]), "remove action options");
  const sourceId = validateSource(input.sourceId, input.event, nodes);
  const index = actionIndex(input.actionIndex);
  const interactionIndex = documentValue.interactions.findIndex((candidate) => candidate.nodeId === sourceId && candidate.event === input.event);
  if (interactionIndex < 0) fail(`no ${input.event} interaction exists for ${sourceId}`);
  const interaction = documentValue.interactions[interactionIndex];
  if (index >= interaction.actions.length) fail(`actionIndex ${index} is outside ${sourceId}.${input.event}`);
  const next = cloneDocument(documentValue);
  const nextInteraction = next.interactions[interactionIndex];
  nextInteraction.actions.splice(index, 1);
  if (nextInteraction.actions.length === 0) next.interactions.splice(interactionIndex, 1);
  return next;
}
