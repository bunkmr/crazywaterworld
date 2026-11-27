import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { channelGroupId, channelType } from '../src/chat-wire.mjs';
import { exactAutomationId } from '../src/automation-policy.mjs';
import { createGameChat } from '../src/chat.mjs';

const GROUP_ID = '9007199254741001';
const OTHER_GROUP = '9007199254741002';
const friend = { playerId: '9007199254740993', nickname: '南风' };
const own = { playerId: '9007199254740992', nickname: '船长' };
const changed = [];
const requests = [];
const client = new EventEmitter();
client.protocol = {};
client.request = async (name, body, reply) => {
  requests.push([name, body, reply]);
  if (name === 'BlackListRequest') return { list: [] };
  if (name === 'GroupChatListRequest') return { chat: [
    { id: wireId(GROUP_ID), name: '港口小队', memberCount: 5, hasUnread: true, status: 1, pinned: true,
      preview: { content: { text: '今晚集合' }, timestamp: 1730000000 } },
    { id: wireId(OTHER_GROUP), name: '远航队', memberCount: 3, status: 2, muted: true },
  ] };
  if (name === 'ChatRecordRequest') {
    assert.deepEqual(body.channel, { type: 3, id: wireId(GROUP_ID) });
    return { message: [
      { sender: friend, timestamp: 1730000000, content: { type: 1, text: '群里见' } },
      { sender: own, timestamp: 1730000001, content: { type: 1, text: '好的' } },
    ] };
  }
  if (name === 'SendChatRequest') {
    assert.equal(reply, 'OkResponse');
    client.emit('message', { name: 'SCChatReceive', body: {
      channel: body.channel,
      message: { sender: own, timestamp: 1730000010, content: body.content },
    } });
    return {};
  }
  throw Error('unexpected request ' + name);
};
function wireId(value) {
  const number = BigInt(value);
  return { low: Number(BigInt.asIntN(32, number)), high: Number(number >> 32n), unsigned: false };
}
const chat = createGameChat(client, { player: { ...own, scenarioId: 1 }, config: {}, changed: keys => changed.push(...keys) });
const schedule = work => work();
const current = () => {};

// 1. wire 层群 ID 提取
assert.equal(channelType({ type: 3, id: wireId(GROUP_ID) }), 3);
assert.equal(channelType({ type: 3 }), 3);
assert.equal(channelGroupId({ type: 3, id: wireId(GROUP_ID) }, exactAutomationId), GROUP_ID);
assert.equal(channelGroupId({ type: 2, id: wireId(GROUP_ID) }, exactAutomationId), null);
assert.equal(channelGroupId({ type: 3 }, exactAutomationId), null);

// 2. 群列表
const list = await chat.groups(schedule, current);
assert.equal(list.rows.length, 2);
assert.equal(list.rows[0].id, GROUP_ID);
assert.equal(list.rows[0].name, '港口小队');
assert.equal(list.rows[0].unread, true);
assert.equal(list.rows[0].pinned, true);
assert.deepEqual(list.rows[0].preview, { text: '今晚集合', time: 1730000000 });
assert.equal(list.rows[1].id, OTHER_GROUP);
assert.equal(requests.at(-1)[0], 'GroupChatListRequest');

// 3. 群历史：type=3 且 id 正确编码
const read = await chat.read('group', null, schedule, current, GROUP_ID);
assert.equal(read.rows.length, 2);
assert.equal(read.rows[0].text, '群里见');
assert.equal(read.rows[1].own, true);
assert.equal(requests.at(-1)[0], 'ChatRecordRequest');
assert.deepEqual(requests.at(-1)[1], { channel: { type: 3, id: wireId(GROUP_ID) } });
await assert.rejects(chat.read('group', null, schedule, current, null), /群聊/);
await assert.rejects(chat.read('group', null, schedule, current, 'abc'), /群聊/);

// 4. 群实时推送按 channel.id 分流
const sent = await chat.send({ channel: 'group', group: GROUP_ID, text: '我到了' }, schedule, current);
assert.deepEqual(sent, { status: 'sent' });
const sendBody = requests.at(-1)[1];
assert.deepEqual(sendBody.channel, { type: 3, id: wireId(GROUP_ID) });
assert.deepEqual(sendBody.content, { type: 1, text: '我到了', attachment: {} });
const echoed = await chat.read('group', null, schedule, current, GROUP_ID);
assert(echoed.rows.some(row => row.text === '我到了' && row.own));
await assert.rejects(chat.send({ channel: 'group', group: GROUP_ID, peer: friend.playerId, text: '混入私聊对象' }, schedule, current), /频道不匹配/);
await assert.rejects(chat.send({ channel: 'group', group: null, text: '空群' }, schedule, current), /群聊对象/);
await assert.rejects(chat.send({ channel: 'world', group: GROUP_ID, text: '混入群聊对象' }, schedule, current), /群聊对象/);

// 5. 批量群推送 + 系统频道不受影响
client.emit('message', { name: 'SCBatchChatReceive', body: { messages: [
  { channel: { type: 3, id: wireId(GROUP_ID) }, message: { sender: friend, timestamp: 1730000020, content: { type: 1, text: '批量群消息' } } },
  { channel: { type: 1 }, message: { sender: friend, timestamp: 1730000021, content: { type: 1, text: '世界消息' } } },
] } });
const merged = await chat.read('group', null, schedule, current, GROUP_ID);
assert(merged.rows.some(row => row.text === '批量群消息'));
assert(!merged.rows.some(row => row.text === '世界消息'));
assert(changed.includes('group'));

console.log('群聊查看与发言自检通过');
