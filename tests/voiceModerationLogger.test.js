import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VoiceModerationLogger, VOICE_MODERATION_LOG_CHANNELS, voiceAuditTypes,
  voiceObservations, matchVoiceAction, buildVoiceModerationEmbed,
} from '../src/services/moderation/voiceModerationLogger.js';

const user = '111111111111111111';
const member2 = '222222222222222222';
const moderator = '333333333333333333';
const bot = '444444444444444444';
const vc = { id: '555555555555555555', name: 'General VC' };
const vc2 = { id: '666666666666666666', name: 'Gaming' };
const at = Date.now();
let idCounter = 0n;
function audit(action, overrides = {}) {
  return {
    id: (((BigInt(at) - 1420070400000n) << 22n) + ++idCounter).toString(),
    action, createdTimestamp: at, executorId: moderator, targetId: user, ...overrides,
  };
}
function voice(guild, channel, extras = {}) {
  return { guild, id: user, channelId: channel?.id ?? null, channel, serverMute: false, serverDeaf: false, ...extras };
}
function field(embed, name) { return embed.fields.find(f => f.name === name)?.value; }
function mock() {
  let now = at;
  const scheduled = [];
  const sent = [];
  const channels = new Map(Object.values(VOICE_MODERATION_LOG_CHANNELS).map(id => [id, {
    guildId: 'guild', isTextBased: () => true,
    async send(payload) { sent.push({ id, payload }); },
  }]));
  let page = [];
  const guild = {
    id: 'guild',
    channels: { cache: channels, fetch: async id => channels.get(id) },
    client: { user: { id: bot } },
    async fetchAuditLogs({ type }) {
      return { entries: new Map(page.filter(e => e.action === type).map(e => [e.id, e])) };
    },
  };
  const logger = new VoiceModerationLogger({
    logger: { error() {}, warn() {} },
    now: () => now, startedAt: at - 10_000,
    schedule: (fn, ms) => scheduled.push({ fn, at: now + ms }),
  });
  async function run(ms = 20_000) {
    const until = now + ms;
    while (scheduled.length) {
      scheduled.sort((a, b) => a.at - b.at);
      if (scheduled[0].at > until) break;
      const task = scheduled.shift();
      now = task.at;
      await task.fn();
      // Flush scheduled asynchronous send work before advancing the clock.
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    now = until;
  }
  return { guild, logger, sent, run, setEntries: value => { page = value; } };
}

test('only applied server mute/deafen and member disconnect audit actions classify', () => {
  assert.deepEqual(voiceAuditTypes(audit(24, { changes: [{ key: 'mute', new: true }, { key: 'deaf', new: true }] })), ['mute', 'deafen']);
  assert.deepEqual(voiceAuditTypes(audit(24, { changes: [{ key: 'mute', old: true, new: false }, { key: 'deaf', old: true, new: false }] })), []);
  assert.deepEqual(voiceAuditTypes(audit(26)), []);
  assert.deepEqual(voiceAuditTypes(audit(20)), []);
  assert.deepEqual(voiceAuditTypes(audit(27)), ['disconnect']);
});

test('self mute / self deaf / moving VC are not voice moderation observations', () => {
  assert.deepEqual(voiceObservations(voice(null, vc), voice(null, vc, { selfMute: true, selfDeaf: true }), at), []);
  assert.deepEqual(voiceObservations(voice(null, vc), voice(null, vc2), at), []);
});

test('combined mute and deafen log separately, even with audit before voice state; deduplicated across gateway and polling', async () => {
  const m = mock();
  const entry = audit(24, { changes: [{ key: 'mute', new: true }, { key: 'deaf', new: true }] });
  m.logger.handleEntry(entry, m.guild);
  m.logger.observe(voice(m.guild, vc), voice(m.guild, vc, { serverMute: true, serverDeaf: true }));
  m.setEntries([entry]);
  m.logger.handleEntry(entry, m.guild);
  await m.run();
  assert.deepEqual(m.sent.map(s => s.id), [VOICE_MODERATION_LOG_CHANNELS.mute, VOICE_MODERATION_LOG_CHANNELS.deafen]);
  for (const { payload } of m.sent) {
    const embed = payload.embeds[0];
    assert.match(field(embed, 'User'), new RegExp(user));
    assert.match(field(embed, 'Moderator / executor'), new RegExp(moderator));
    assert.match(field(embed, 'Voice channel'), /General VC/);
    assert.match(field(embed, 'Action time'), /<t:/);
    assert.deepEqual(payload.allowedMentions, { parse: [] });
  }
});

test('targetless disconnect can only infer member / source call from a single departure; voluntary leave alone stays silent', async () => {
  const m = mock();
  m.logger.observe(voice(m.guild, vc), voice(m.guild, null));
  await m.run();
  assert.equal(m.sent.length, 0);
  const n = mock();
  n.logger.observe(voice(n.guild, vc), voice(n.guild, null));
  n.logger.handleEntry(audit(27, { targetId: null, extra: { count: 1 } }), n.guild);
  await n.run();
  assert.equal(n.sent.length, 1);
  assert.equal(n.sent[0].id, VOICE_MODERATION_LOG_CHANNELS.disconnect);
  const embed = n.sent[0].payload.embeds[0];
  assert.match(field(embed, 'Likely member(s)'), new RegExp(user));
  assert.match(field(embed, 'Likely disconnected from'), /General VC/);
  assert.match(field(embed, 'Moderator / executor'), new RegExp(moderator));
  assert.equal(field(embed, 'Attribution'), undefined);
});

test('two simultaneous departures for one audit are ambiguous; do not blame the wrong member', async () => {
  const m = mock();
  m.logger.observe(voice(m.guild, vc), voice(m.guild, null));
  m.logger.observe(voice(m.guild, vc2, { id: member2 }), voice(m.guild, null, { id: member2 }));
  m.logger.handleEntry(audit(27, { targetId: null, extra: { count: 1 } }), m.guild);
  await m.run();
  const embed = m.sent[0].payload.embeds[0];
  assert.match(field(embed, 'User'), /Unknown/);
  assert.match(field(embed, 'Disconnected from'), /Unknown/);
  assert.match(field(embed, 'Moderator / executor'), new RegExp(moderator));
});

test('poll catches a missed gateway event but ignores historical logs and other guilds', async () => {
  const m = mock();
  const live = audit(24, { changes: [{ key: 'mute', new: true }] });
  const old = audit(24, { createdTimestamp: at - 360_000, changes: [{ key: 'mute', new: true }] });
  m.setEntries([live, old]);
  m.logger.observe(voice(m.guild, vc), voice(m.guild, vc, { serverMute: true }));
  await m.run();
  assert.equal(m.sent.length, 1);
  const foreign = mock();
  foreign.guild.channels.cache.clear();
  foreign.logger.handleEntry(live, foreign.guild);
  await foreign.run();
  assert.equal(foreign.sent.length, 0);
});

test('a disconnect audit with explicit target matches that user even with other departures', () => {
  const entry = audit(27);
  const action = { entry, type: 'disconnect', at, count: 1 };
  const observations = [
    ...voiceObservations(voice(null, vc), voice(null, null), at),
    ...voiceObservations(voice(null, vc2, { id: member2 }), voice(null, null, { id: member2 }), at),
  ];
  const result = matchVoiceAction(action, observations, [action]);
  assert.equal(result.inferred, false);
  assert.equal(result.matches[0].channelId, vc.id);
  const embed = buildVoiceModerationEmbed(action, result, { client: { user: { id: bot } } });
  assert.match(field(embed, 'User'), new RegExp(user));
  assert.match(field(embed, 'Disconnected from'), /General VC/);
});

test('competing targetless audits are not assigned the same member', () => {
  const actions = [1, 2].map(() => ({ type: 'disconnect', entry: audit(27, { targetId: null }), at, count: 1 }));
  const observations = voiceObservations(voice(null, vc), voice(null, null), at);
  assert.deepEqual(matchVoiceAction(actions[0], observations, actions).matches, []);
});

test('grouped disconnect audit count increases produce an additional log without replaying the first member', async () => {
  const m = mock();
  const entry = audit(27, { targetId: null, extra: { count: 1 } });
  m.setEntries([entry]);
  m.logger.observe(voice(m.guild, vc), voice(m.guild, null));
  m.logger.handleEntry(entry, m.guild);
  await m.run(7000);
  assert.equal(m.sent.length, 1);
  const updated = { ...entry, extra: { count: 2 } };
  m.setEntries([updated]);
  m.logger.observe(voice(m.guild, vc2, { id: member2 }), voice(m.guild, null, { id: member2 }));
  await m.run();
  assert.equal(m.sent.length, 2);
  const embed = m.sent[1].payload.embeds[0];
  assert.match(field(embed, 'Likely member(s)'), new RegExp(member2));
  assert.match(field(embed, 'Likely disconnected from'), /Gaming/);
  assert.equal(field(embed, 'Members disconnected'), '1');
  assert.match(field(embed, 'Action time (approx.)'), /<t:/);
});

test('rapid grouped disconnects before delivery are combined and associated with their respective calls', async () => {
  const m = mock();
  const entry = audit(27, { targetId: null, extra: { count: 1 } });
  m.logger.observe(voice(m.guild, vc), voice(m.guild, null));
  m.logger.handleEntry(entry, m.guild);
  m.logger.observe(voice(m.guild, vc2, { id: member2 }), voice(m.guild, null, { id: member2 }));
  m.setEntries([{ ...entry, extra: { count: 2 } }]);
  await m.run();
  assert.equal(m.sent.length, 1);
  const embed = m.sent[0].payload.embeds[0];
  assert.equal(field(embed, 'Members disconnected'), '2');
  assert.match(field(embed, 'Likely disconnected from'), new RegExp(user + '.*General VC'));
  assert.match(field(embed, 'Likely disconnected from'), new RegExp(member2 + '.*Gaming'));
});

test('voice log embeds are compact; mute and deafen never include reason, disconnect only shows an actual reason', () => {
  const guild = { client: { user: { id: bot } } };
  const match = { matches: [{ channelId: vc.id, channelName: vc.name }], inferred: false };
  for (const type of ['mute', 'deafen']) {
    const entry = audit(24, { reason: 'Example' });
    const embed = buildVoiceModerationEmbed({ type, entry, at, count: 1 }, match, guild);
    assert.equal(field(embed, 'Reason'), undefined);
    assert.equal(field(embed, 'Attribution'), undefined);
    assert.equal(embed.fields.length, 4);
  }
  const entry = audit(27, { targetId: null });
  const unknown = buildVoiceModerationEmbed({ type: 'disconnect', entry, at, count: 1 }, { matches: [], inferred: false }, guild);
  assert.equal(field(unknown, 'User'), 'Unknown');
  assert.equal(field(unknown, 'Disconnected from'), 'Unknown');
  assert.equal(field(unknown, 'Reason'), undefined);
  assert.equal(field(unknown, 'Attribution'), undefined);
  const reason = buildVoiceModerationEmbed({ type: 'disconnect', entry: { ...entry, reason: 'Disruptive behavior' }, at, count: 1 }, { matches: [], inferred: false }, guild);
  assert.equal(field(reason, 'Reason'), 'Disruptive behavior');
});
