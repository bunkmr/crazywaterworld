import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Reader, Writer } = require('protobufjs/minimal');
const { loadProtocol } = await import('../src/proto.mjs');
const { createCodec } = await import('../src/codec.mjs');
const { channelType, decodeChatPushFallback } = await import('../src/chat-wire.mjs');

const protocol = loadProtocol(path.resolve(import.meta.dirname, '../protocol/game.js'));

// 服务端新格式的 SCChatReceive 载荷（取自真实诊断快照）：
// field1 = 嵌套 {field1: channel=2, field2: 序号}，field2 = ChatMessage（"有人打万吨嘛"）。
const REAL_PAYLOAD_HEX = '0a09080210fa8588af9e3a12470a2508c7f190b795a32b120543437269731a05081b10ed0720023205454c49544538da0f40b817121608011212e69c89e4babae68993e4b887e590a8e5989b18b5899ed8062032';
const payload = Buffer.from(REAL_PAYLOAD_HEX, 'hex');

// 1) 兼容层从真实新格式载荷恢复出 channel 与聊天内容。
const recovered = decodeChatPushFallback('SCChatReceive', payload, protocol);
assert.equal(recovered.channel, 2);
assert.equal(recovered.message.content.text, '有人打万吨嘛');
assert.equal(recovered.message.sender.nickname, 'CCris');
assert.equal(recovered.message.timestamp, 1795654837);

// 2) 批量推送：把同一载荷包成 SCBatchChatReceive 的 field1（tag=0x0a + 长度 varint）。
const lengthVarint = value => {
  const bytes = [];
  do { let b = value & 0x7f; value >>>= 7; if (value) b |= 0x80; bytes.push(b); } while (value);
  return Buffer.from(bytes);
};
const batch = Buffer.concat([Buffer.from([0x0a]), lengthVarint(payload.length), payload]);
const batchRecovered = decodeChatPushFallback('SCBatchChatReceive', batch, protocol);
assert.equal(batchRecovered.messages.length, 1);
assert.equal(batchRecovered.messages[0].message.content.text, '有人打万吨嘛');

// 3) 非聊天消息不处理。
assert.equal(decodeChatPushFallback('SCTierTaskUpdate', Buffer.from([1, 2, 3]), protocol), null);

// 4) codec 层：标准解码抛错，带兼容层则恢复，不再 skipped。
const encodeRawFrame = bytes => {
  const name = 'SCChatReceive';
  const header = Buffer.alloc(10 + name.length + 1);
  header.writeInt32BE(header.length - 4 + bytes.length, 0);
  header.writeInt8(2, 4);
  header.writeInt32BE(0, 5);
  header.writeInt8(name.length, 9);
  header.write(name, 10, 'ascii');
  return Buffer.concat([header, bytes]);
};
const raw = encodeRawFrame(payload);
const plain = createCodec(protocol);
assert.throws(() => plain.decode(raw), /index out of range|invalid wire|ProtocolError/);
const withFallback = createCodec(protocol, { optionalPush: ['SCChatReceive', 'SCBatchChatReceive'], fallback: decodeChatPushFallback });
const decoded = withFallback.decode(raw);
assert.equal(decoded.skipped, undefined);
assert.equal(decoded.recovered, true);
assert.equal(decoded.body.message.content.text, '有人打万吨嘛');

// 5) 本机所有真实快照（若存在）都能在 codec 层恢复。
const errorDir = path.join(process.env.LOCALAPPDATA || '', 'CrazyWaterWorldDesktop', 'app', 'data', 'protocol-errors');
const snapshots = fs.existsSync(errorDir)
  ? fs.readdirSync(errorDir).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(fs.readFileSync(path.join(errorDir, name), 'utf8')))
      .filter(item => item.header?.name === 'SCChatReceive' && item.frameHex)
  : [];
for (const snapshot of snapshots) {
  const frame = Buffer.from(snapshot.frameHex, 'hex');
  assert.throws(() => plain.decode(frame), /index out of range|invalid wire|ProtocolError/);
  const result = withFallback.decode(frame);
  assert.equal(result.recovered, true, `快照应恢复：${snapshot.createdAt}`);
  assert.equal(result.body.channel, 2);
  assert.ok(result.body.message?.content);
}

// 6) 1.15.1 抖音协议表把 channel 升级为 ChatChannel 消息：同一真实帧现在能被标准解码
//    直接还原，历史请求也按 { type } 编码，不再发出服务端判为 Invalid request 的 int32。
const douyin = loadProtocol(path.resolve(import.meta.dirname, '../protocol/douyin-game.js'));
const standard = douyin.SCChatReceive.decode(Reader.create(payload));
assert.equal(channelType(standard.channel), 2);
assert.equal(standard.message.content.text, '有人打万吨嘛');
assert.equal(Buffer.from(douyin.ChatRecordRequest.encode({ channel: { type: 1 } }).finish()).toString('hex'), '0a020801');
assert.equal(douyin.ChatChannelType.CHAT_WORLD, 1);
assert.equal(douyin.ChatChannelType.CHAT_GUILD, 2);

console.log(`聊天推送兼容解码自检通过（真实快照 ${snapshots.length} 帧，1.15.1 协议表标准解码与请求编码已核对）`);
