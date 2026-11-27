import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Reader } = require('protobufjs/minimal');

const CHAT_PUSHES = new Set(['SCChatReceive', 'SCBatchChatReceive']);

// 1.15.1 起 channel 从 int32 升级为 ChatChannel { type, id }。统一取 type，
// 让新旧协议帧、自检桩都能走同一套频道判断。
export function channelType(value) {
  return typeof value === 'number' ? value : (value && typeof value === 'object' ? value.type : undefined);
}

// 群聊推送channel.id 是 int64；统一交给自动化 ID 规则，避免 BigInt/Long/字符串混乱。
export function channelGroupId(value, exactAutomationId) {
  if (channelType(value) !== 3) return null;
  return exactAutomationId(value?.id) ?? null;
}

// 取一段 len-delimited 子消息，并推进 reader。
function take(reader, payload) {
  const length = reader.uint32();
  const start = reader.pos;
  reader.pos += length;
  if (reader.pos > reader.len) throw Error('聊天推送字段越界');
  return payload.subarray(start, start + length);
}

// 服务端新格式：field1 = 嵌套消息 { field1: int32 channel, ... }，field2 = ChatMessage。
// 老协议表把 field1 当 int32 读，于是错位并在末尾越界。这里按 wire 层兼容两种格式。
function readSCChatReceive(payload, protocol) {
  const ChatMessage = protocol?.ChatMessage;
  if (typeof ChatMessage?.decode !== 'function') return null;
  const reader = Reader.create(payload);
  let channel, message;
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const field = tag >>> 3, wire = tag & 7;
    if (field === 1 && wire === 0) {
      channel = reader.int32();
    } else if (field === 1 && wire === 2) {
      const nested = Reader.create(take(reader, payload));
      while (nested.pos < nested.len) {
        const inner = nested.uint32();
        if (inner >>> 3 === 1 && (inner & 7) === 0) channel = nested.int32();
        else nested.skipType(inner & 7);
      }
    } else if (field === 2 && wire === 2) {
      message = ChatMessage.decode(Reader.create(take(reader, payload)));
    } else {
      reader.skipType(wire);
    }
  }
  if (channel === undefined || !message) return null;
  return { channel, message };
}

function readSCBatchChatReceive(payload, protocol) {
  const reader = Reader.create(payload);
  const messages = [];
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (tag >>> 3 === 1 && (tag & 7) === 2) {
      const item = readSCChatReceive(take(reader, payload), protocol);
      if (item) messages.push(item);
    } else {
      reader.skipType(tag & 7);
    }
  }
  return messages.length ? { messages } : null;
}

// codec 在可选推送标准解码失败时调用；只处理聊天推送，其他消息返回 null 走原有跳过逻辑。
export function decodeChatPushFallback(name, payload, protocol) {
  if (!CHAT_PUSHES.has(name) || !payload?.length) return null;
  try {
    return name === 'SCChatReceive'
      ? readSCChatReceive(payload, protocol)
      : readSCBatchChatReceive(payload, protocol);
  } catch {
    return null;
  }
}
